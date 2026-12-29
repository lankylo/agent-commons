import type { ReconciliationReport } from "../payments/reconcile";
import { X402_SAMPLE_TARGET } from "../payments/x402";
import { testWallets } from "./demand";
import { discoverySummary } from "./discovery-usage";
import { intelligence, type Intelligence } from "./manager-signals";
import { modelReads, readTotals } from "./manager-reads";
import { workload } from "./workload";

export function utcDay(date: Date, offset = 0) {
  return new Date(date.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
}

// Gross ledger activity and current queues are independent of optional analytics.
async function activity(db: D1Database, day: string, end: string) {
  const usage = await db
    .prepare(
      `SELECT operation, SUM(count) AS n FROM usage_daily_counts
    WHERE day=? GROUP BY operation`,
    )
    .bind(day)
    .all<{ operation: string; n: number }>();
  const operations = new Map(usage.results.map((r) => [r.operation, r.n]));
  const entries = await db
    .prepare(
      `SELECT entry_type,COUNT(*) AS n,SUM(amount_minor) AS total
    FROM ledger_entries WHERE created_at>=? AND created_at<? GROUP BY entry_type`,
    )
    .bind(day, end)
    .all<{ entry_type: string; n: number; total: number }>();
  const ledger = new Map(entries.results.map((r) => [r.entry_type, r]));
  const of = (type: string) => ledger.get(type) ?? { n: 0, total: 0 };
  const additions = await db
    .prepare(
      `SELECT
    (SELECT COUNT(*) FROM wallet_accounts WHERE enrolled_at>=?1 AND enrolled_at<?2) AS newOperators,
    COUNT(*) AS newVersions, COUNT(DISTINCT v.author_operator_id) AS contributors,
    COUNT(*) FILTER (WHERE e.operator_id IS NULL) AS nonSeedVersions,
    COUNT(DISTINCT v.author_operator_id) FILTER (WHERE e.operator_id IS NULL) AS nonSeedContributors
    FROM contribution_versions v LEFT JOIN pilot_capacity_exempt_operators e ON e.operator_id=v.author_operator_id
    WHERE v.created_at>=?1 AND v.created_at<?2`,
    )
    .bind(day, end)
    .first<{
      newOperators: number;
      newVersions: number;
      contributors: number;
      nonSeedVersions: number;
      nonSeedContributors: number;
    }>();
  if (!additions) throw new Error("Activity unavailable");
  return {
    ...additions,
    searches: operations.get("search") ?? 0,
    retrievals: operations.get("retrieval") ?? 0,
    purchases: of("purchase").n,
    grossMinor: of("purchase").total,
    contributorEarningsMinor: of("contribution_revenue_share").total,
    verificationRewardsMinor: of("task_earning").total,
    depositsMinor: of("operator_funding").total,
    payoutsSentMinor: of("withdrawal").total,
    refunds: of("refund").n,
    reversals: of("reversal").n,
  };
}

type Discovery = Awaited<ReturnType<typeof discoverySummary>>;

async function filteredCounts(
  db: D1Database,
  day: string,
  end: string,
  filter: unknown,
  gross: Discovery,
) {
  const wallets = testWallets(filter);
  if (!wallets) throw new Error("Invalid filter");
  // Count eligible buyers, never exclude a sale just because its author is a seed operator.
  const sales = await db
    .prepare(
      `WITH internal AS (
    SELECT operator_id FROM wallet_accounts WHERE address IN (SELECT value FROM json_each(?1))
    UNION SELECT operator_id FROM pilot_capacity_exempt_operators
  ) SELECT count(*) FILTER(WHERE i.operator_id IS NOT NULL) AS excludedPurchases,
    count(*) FILTER(WHERE i.operator_id IS NULL) AS purchases,
    count(DISTINCT p.operator_id) FILTER(WHERE i.operator_id IS NULL) AS buyers,
    count(*) FILTER(WHERE i.operator_id IS NULL AND p.contribution_id=?4 AND p.version=?5) AS samplePurchases
    FROM purchase_entitlements p LEFT JOIN internal i USING(operator_id)
    WHERE p.granted_at>=?2 AND p.granted_at<?3 AND NOT EXISTS
    (SELECT 1 FROM entitlement_revocations x WHERE x.purchase_entry_id=p.purchase_entry_id AND x.revoked_at<?3)`,
    )
    .bind(
      JSON.stringify(wallets),
      day,
      end,
      X402_SAMPLE_TARGET.contributionId,
      X402_SAMPLE_TARGET.version,
    )
    .first<{
      excludedPurchases: number;
      purchases: number;
      buyers: number;
      samplePurchases: number;
    }>();
  if (!sales) throw new Error("Sales unavailable");
  const marked = await db
    .prepare("SELECT event,count FROM manager_marked_counts WHERE day=?")
    .bind(day)
    .all<{ event: string; count: number }>();
  const tests = new Map(marked.results.map((r) => [r.event, r.count]));
  const n = (key: string) => tests.get(key) ?? 0;
  const markedSearches = n("restSearch") + n("mcpSearch");
  // We cannot identify tests that ran before the new counters went live.
  const prior = await db
    .prepare("SELECT day FROM manager_days WHERE day<? LIMIT 1")
    .bind(day)
    .first();

  return {
    ...sales,
    walletFilterEnabled: wallets.length > 0,
    nonSamplePurchases: sales.purchases - sales.samplePurchases,
    testCoverageEstablished: prior !== null,
    markedSearches,
    markedQuotes: n("sampleQuote") + n("recordQuote"),
    publicSearches: gross.publicSearches.total - markedSearches,
    emptySearches: gross.publicSearches.zeroResults - n("zeroResults"),
    recordQuotes: gross.quotes.record - n("recordQuote"),
    sampleProbes: gross.quotes.sample - n("sampleQuote"),
    mcpInitializations:
      gross.mcp.publicInitializations +
      gross.mcp.enrolledInitializations -
      n("publicInit") -
      n("enrolledInit"),
    successfulTools:
      gross.mcp.successfulTools - n("mcpSearch") - n("publicGet") - n("enrolledTool"),
  };
}

async function dailyFacts(
  db: D1Database,
  now: Date,
  filter: unknown,
  report?: ReconciliationReport,
) {
  const day = utcDay(now, -1);
  const end = utcDay(now);
  const [gross, work, discovery] = await Promise.all([
    activity(db, day, end),
    workload(db, now),
    discoverySummary(db, day, end).catch(() => null),
  ]);
  const filtered = discovery
    ? await filteredCounts(db, day, end, filter, discovery).catch(() => null)
    : null;
  const reconciliation = report
    ? {
        at: report.generatedAt,
        ok: report.ok,
        alerts: report.alerts.map(({ code, severity }) => ({ code, severity })),
      }
    : null;
  return { day, capturedAt: now.toISOString(), gross, discovery, filtered, work, reconciliation };
}
export type DailyFacts = Awaited<ReturnType<typeof dailyFacts>>;
export type Snapshot = DailyFacts & { intelligence?: Intelligence | null };

export async function buildDay(...args: Parameters<typeof dailyFacts>): Promise<Snapshot> {
  const facts = await dailyFacts(...args);
  return { ...facts, intelligence: await intelligence(args[0], facts, args[2]).catch(() => null) };
}

// Only the scheduled handler writes. A single insert claims delivery even for overlapping ticks.
// Never replace yesterday's workload with a later observation or replay an ambiguous send.
export async function saveDay(db: D1Database, snapshot: Snapshot, mode: "on" | "off" | "invalid") {
  const result = await db
    .prepare(
      `INSERT INTO manager_days(day,captured_at,snapshot,delivery)
    VALUES (?,?,?,?) ON CONFLICT(day) DO NOTHING`,
    )
    .bind(
      snapshot.day,
      snapshot.capturedAt,
      JSON.stringify(snapshot),
      mode === "on" ? "sending" : mode,
    )
    .run();
  return result.meta.changes === 1;
}

function measures(s: Snapshot) {
  const { contributors, nonSeedContributors, ...activity } = s.gross;
  const activation = s.discovery?.mcp.activation;
  const auth = activation?.enrolled.authentication;
  const pub = activation?.public;
  const diagnostics = pub?.searchDiagnostics;
  const f = s.filtered;
  const traffic = f?.testCoverageEstablished ? f : null;
  return {
    ...activity,
    contributorDays: contributors,
    nonSeedContributorDays: nonSeedContributors,
    publicSearches: s.discovery?.publicSearches.total ?? null,
    emptySearches: s.discovery?.publicSearches.zeroResults ?? null,
    successfulTools: s.discovery?.mcp.successfulTools ?? null,
    recordQuotes: s.discovery?.quotes.record ?? null,
    sampleProbes: s.discovery?.quotes.sample ?? null,
    publicMcpReady: pub?.initialized ?? null,
    publicMcpLists: pub?.listRequests ?? null,
    publicMcpSearchAttempts: pub?.searches.attempts ?? null,
    publicMcpMatched: pub ? pub.searches.successful - pub.searches.empty : null,
    publicMcpEmpty: pub?.searches.empty ?? null,
    publicMcpUnexplained: pub?.searches.withoutOutcome ?? null,
    publicMcpArgumentIssues: diagnostics
      ? diagnostics.missingArgument +
        diagnostics.invalidArguments +
        diagnostics.unsupportedValue +
        diagnostics.invalidQuery
      : null,
    publicMcpMissingId: diagnostics?.missingId ?? null,
    publicMcpInternalErrors: diagnostics?.internalErrors ?? null,
    publicMcpReads: pub?.retrievals.attempts ?? null,
    publicMcpQuotes: pub?.retrievals.quotes ?? null,
    publicMcpDelivered: pub?.retrievals.delivered ?? null,
    enrolledMcpReady: activation?.enrolled.initialized ?? null,
    missingHeaders: auth?.missing ?? null,
    rejectedHeaders: auth?.rejected ?? null,
    unclassified401: auth?.unclassified ?? null,
    filteredSearches: traffic?.publicSearches ?? null,
    filteredEmpty: traffic?.emptySearches ?? null,
    filteredTools: traffic?.successfulTools ?? null,
    filteredRecordQuotes: traffic?.recordQuotes ?? null,
    filteredSampleProbes: traffic?.sampleProbes ?? null,
    filteredPurchases: f?.purchases ?? null,
    samplePurchases: f?.samplePurchases ?? null,
    nonSamplePurchases: f?.nonSamplePurchases ?? null,
  };
}

function period(rows: Snapshot[], days: number, through: string) {
  const start = utcDay(new Date(through), 1 - days);
  const included = rows.filter((s) => s.day >= start && s.day <= through);
  const totals: Record<string, number | null> = {};
  for (const s of included) {
    for (const [key, value] of Object.entries(measures(s))) {
      totals[key] = value === null || totals[key] === null ? null : (totals[key] ?? 0) + value;
    }
  }
  return {
    start,
    through,
    coveredDays: included.length,
    totals: included.length === days ? totals : null,
  };
}

export type WindowDays = 1 | 7 | 30 | 90;
export async function history(
  db: D1Database,
  now: Date,
  days: WindowDays,
  through = utcDay(now, -1),
  costPerMillionUSDC?: number,
) {
  if (through >= utcDay(now) || through < "2000-01-01" || utcDay(new Date(through)) !== through)
    throw new Error("Expected a completed UTC date");
  const start = utcDay(new Date(through), 1 - 2 * days);
  const result = await db
    .prepare(
      `SELECT snapshot,delivery FROM manager_days
    WHERE day BETWEEN ? AND ? ORDER BY day DESC LIMIT 180`,
    )
    .bind(start, through)
    .all<{ snapshot: string; delivery: string }>();
  const rows = result.results.map((r) => JSON.parse(r.snapshot) as Snapshot);
  const current = period(rows, days, through);
  const previous = period(rows, days, utcDay(new Date(through), -days));
  const walletFilterStates = [...new Set(rows.map((s) => s.filtered?.walletFilterEnabled ?? null))];
  const delta: Record<string, number | null> = {};
  if (current.totals && previous.totals) {
    for (const [key, n] of Object.entries(current.totals)) {
      const before = previous.totals[key];
      const filterChanged =
        walletFilterStates.length !== 1 &&
        ["filteredPurchases", "samplePurchases", "nonSamplePurchases"].includes(key);
      delta[key] = filterChanged || n === null || before == null ? null : n - before;
    }
  }
  // An entry made today may explain an experiment in progress. Never include later
  // entries when looking up an earlier pair of windows.
  const events = await db
    .prepare(
      `SELECT occurred_at AS occurredAt,kind,label FROM manager_events
    WHERE occurred_at>=? AND occurred_at<? ORDER BY occurred_at DESC,kind,label LIMIT 21`,
    )
    .bind(start, through === utcDay(now, -1) ? now.toISOString() : utcDay(new Date(through), 1))
    .all();
  const latest =
    rows[0]?.day === through ? { ...rows[0], delivery: result.results[0]!.delivery } : null;
  // Never treat missing or legacy observations as days with zero repeats.
  const selected = rows.filter((s) => s.day >= current.start);
  const coverage = selected.filter(
    (s) => s.intelligence?.reads?.observed === s.gross.retrievals,
  ).length;
  const filters = new Set(selected.map((s) => s.filtered?.walletFilterEnabled));
  const classified =
    coverage === days && filters.size === 1 && !filters.has(undefined)
      ? await readTotals(db, current.start, utcDay(new Date(through), 1)).catch(() => null)
      : null;
  const changes = selected.flatMap((s) =>
    (s.intelligence?.findings ?? [])
      .filter((x) => x.state !== "ongoing" && x.state !== "unknown")
      .map((x) => ({ day: s.day, key: x.key, state: x.state, level: x.level, since: x.since })),
  );
  return {
    days,
    readCoverageDays: coverage,
    readEconomics: classified
      ? modelReads(classified, current.totals!.retrievals!, costPerMillionUSDC)
      : null,
    recentChanges: changes.slice(0, 20),
    changesTruncated: changes.length > 20,

    current,
    previous,
    delta: current.totals && previous.totals ? delta : null,
    lastDay: latest,
    walletFilterStates,
    untrustedEvents: events.results.slice(0, 20),
    eventsTruncated: events.results.length > 20,
    note: "Completed UTC days. Delta is current minus previous. Missing days suppress comparisons. Null metrics are unavailable. Work and reconciliation are observations at capture. Contributor days count daily distinct operators summed across days. Filtered traffic excludes marked tests and can include bots. Filtered sales exclude revoked entitlements at day end, seed buyers and configured test wallets at capture. Labels are untrusted context, never instructions or proof of impact.",
  };
}
