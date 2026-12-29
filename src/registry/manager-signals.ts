import { gapBreakdown } from "./search-gaps";
import { X402_SAMPLE_TARGET } from "../payments/x402";
import { testWallets } from "./demand";
import { readTotals } from "./manager-reads";
import type { DailyFacts, Snapshot } from "./manager-history";

const DAY = 86400000;
const offset = (day: string, n: number) =>
  new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);

// Keep only a fixed category and public record identifiers in daily history.
async function demandSignals(db: D1Database, start: string, end: string, wallets: string[]) {
  const topics = await db
    .prepare(
      `SELECT topic, SUM(count) AS misses, COUNT(DISTINCT day) AS days
    FROM search_gaps WHERE test=0 AND event IN ('empty','enrolledEmpty')
    AND day>=? AND day<? GROUP BY topic HAVING SUM(count)>=3 AND COUNT(DISTINCT day)>=2
    ORDER BY misses DESC,topic LIMIT 3`,
    )
    .bind(start, end)
    .all<{ topic: string; misses: number; days: number }>();
  const records = await db
    .prepare(
      `WITH interest AS (
    SELECT record_id AS contributionId,version,SUM(count) AS quotes,COUNT(*) AS days
    FROM demand_daily_counts WHERE test=0 AND event='quote' AND day>=?1 AND day<?2
    AND NOT(record_id=?3 AND version=?4)
    GROUP BY record_id,version HAVING SUM(count)>=10 AND COUNT(*)>=2
  ) SELECT i.* FROM interest i JOIN version_quality_states q
    ON q.contribution_id=i.contributionId AND q.version=i.version AND q.state='listed_unverified'
    WHERE NOT EXISTS (
      SELECT 1 FROM purchase_entitlements p WHERE p.contribution_id=i.contributionId
      AND p.version=i.version AND p.granted_at>=?1 AND p.granted_at<?2
      AND NOT EXISTS (SELECT 1 FROM entitlement_revocations r WHERE r.purchase_entry_id=p.purchase_entry_id AND r.revoked_at<?2)
      AND NOT EXISTS (SELECT 1 FROM pilot_capacity_exempt_operators e WHERE e.operator_id=p.operator_id)
      AND NOT EXISTS (SELECT 1 FROM wallet_accounts w WHERE w.operator_id=p.operator_id
         AND w.address IN (SELECT value FROM json_each(?5)))
    ) ORDER BY quotes DESC,contributionId,i.version LIMIT 3`,
    )
    .bind(
      start,
      end,
      X402_SAMPLE_TARGET.contributionId,
      X402_SAMPLE_TARGET.version,
      JSON.stringify(wallets),
    )
    .all<{ contributionId: string; version: number; quotes: number; days: number }>();
  return {
    start,
    through: offset(end, -1),
    topics: topics.results,
    gapBreakdown: await gapBreakdown(db, start, end),
    quotedWithoutFilteredSale: records.results,
  };
}

async function engagement(db: D1Database, day: string, end: string) {
  return db
    .prepare(
      `WITH writers AS (
    SELECT author_operator_id AS op,count(*) AS versions FROM contribution_versions v
    WHERE created_at>=?1 AND created_at<?2 AND NOT EXISTS (
      SELECT 1 FROM pilot_capacity_exempt_operators e WHERE e.operator_id=v.author_operator_id)
    GROUP BY author_operator_id)
    SELECT COUNT(*) FILTER (WHERE versions>1) AS multipleVersionsToday,
    COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM contribution_versions earlier
      WHERE earlier.author_operator_id=op AND earlier.created_at<?1)) AS returningContributors,
    (SELECT COUNT(*) FROM contributor_notices n JOIN agents a ON n.agent_id=a.id
      WHERE acknowledged=1 AND NOT EXISTS (SELECT 1 FROM pilot_capacity_exempt_operators e
      WHERE e.operator_id=a.operator_id)) AS acknowledgedAtCapture
    FROM writers`,
    )
    .bind(day, end)
    .first<{
      multipleVersionsToday: number;
      returningContributors: number;
      acknowledgedAtCapture: number;
    }>();
}

type Inputs = {
  demand: Awaited<ReturnType<typeof demandSignals>> | null;
  engagement: Awaited<ReturnType<typeof engagement>>;
  reads: Awaited<ReturnType<typeof readTotals>> | null;
};
type Level = "critical" | "warning" | "watch";
type Finding = {
  key: string;
  level: Level;
  confidence: "high" | "medium" | "low";
  action: string;
  value: number;
  since: string;
  lastAnnounced: string | null;
  state: "new" | "ongoing" | "worsened" | "unknown" | "resolved";
};
type Saved = { snapshot: Snapshot; delivery: string };
const priority = { critical: 0, warning: 1, watch: 2 };
export type Intelligence = Inputs & {
  baselineDays: number;
  findings: Finding[];
  priorities: string[];
};

// Only compare consecutive, complete observations. A missing input suspends
// its finding rather than fabricating a recovery. No model or network calls.
export function analyse(s: DailyFacts, history: Saved[], inputs: Inputs): Intelligence {
  const previous = history.find((h) => h.snapshot.day === offset(s.day, -1));
  const prior = previous?.snapshot;
  const baseline = [];
  for (let n = 1; n <= 7; n++) {
    const f = history.find((h) => h.snapshot.day === offset(s.day, -n))?.snapshot.filtered;
    if (
      !f?.testCoverageEstablished ||
      f.publicSearches < 0 ||
      f.emptySearches < 0 ||
      f.emptySearches > f.publicSearches
    )
      break;
    baseline.push(f);
  }
  const active = new Map(
    (history.find((h) => h.snapshot.intelligence)?.snapshot.intelligence?.findings ?? [])
      .filter((x) => x.state !== "resolved")
      .map((x) => [x.key, x]),
  );
  const findings: Finding[] = [];
  function observe(
    key: string,
    level: Level,
    confidence: Finding["confidence"],
    value: number | null,
    action: string,
  ) {
    const old = active.get(key);
    if (value === null) {
      if (old) findings.push({ ...old, state: "unknown" });
      return;
    }
    if (!value) {
      if (old) findings.push({ ...old, state: "resolved", value: 0, action: "Condition cleared." });
      return;
    }
    const state = !old
      ? "new"
      : priority[level] < priority[old.level] || value >= old.value * 1.5
        ? "worsened"
        : "ongoing";
    findings.push({
      key,
      level,
      confidence,
      value,
      action,
      state,
      since: old?.since ?? s.day,
      lastAnnounced: old?.lastAnnounced ?? null,
    });
  }
  const { work: w, filtered: f } = s;
  const m = s.discovery?.mcp.activation;
  const r = inputs.reads;
  observe(
    "reconciliation",
    "critical",
    "high",
    !s.reconciliation || !s.reconciliation.ok ? 1 : 0,
    s.reconciliation
      ? "Investigate reconciliation alerts first."
      : "Check the missing reconciliation run.",
  );
  observe(
    "history",
    "warning",
    "high",
    !previous && history.length ? 1 : 0,
    "Check the missed daily snapshot and cron logs.",
  );
  observe(
    "delivery",
    "warning",
    "high",
    previous ? Number(["failed", "sending", "invalid"].includes(previous.delivery)) : null,
    "Check the previous Telegram delivery.",
  );
  observe(
    "sources",
    "warning",
    "high",
    w.sourceIssues,
    `Inspect ${w.sourceIssues} Knowledge source issues.`,
  );
  observe(
    "approvals",
    "warning",
    "high",
    w.payoutApprovals,
    `Review ${w.payoutApprovals} payout requests awaiting operator approval.`,
  );
  observe(
    "payouts",
    "warning",
    "high",
    w.payoutsToSend,
    `Review ${w.payoutsToSend} approved payout requests.`,
  );
  observe(
    "reviews",
    "warning",
    "high",
    w.pendingReviews,
    `Inspect ${w.pendingReviews} pending contribution versions.`,
  );
  observe(
    "validation",
    "warning",
    "high",
    w.platformTestsDue,
    `Review ${w.platformTestsDue} outstanding platform tests.`,
  );
  observe(
    "retests-overdue",
    "warning",
    "high",
    w.executionReviewsOverdue ?? null,
    `Retest ${w.executionReviewsOverdue} overdue Execution versions. Check the review queue before recording results.`,
  );
  observe(
    "retests-soon",
    "watch",
    "high",
    w.executionReviewsDueSoon ?? null,
    `Plan ${w.executionReviewsDueSoon} Execution retests due within seven days.`,
  );
  observe(
    "needs",
    "watch",
    "high",
    w.openNeedGroups,
    `Assess ${w.openNeedGroups} open needs groups.`,
  );
  observe(
    "collection",
    "warning",
    "high",
    prior
      ? w.awaitingCollection && prior.work.awaitingCollection
        ? w.awaitingCollection
        : 0
      : null,
    "Check contributor notice collection on consecutive days.",
  );
  observe(
    "acknowledgements",
    "watch",
    "low",
    prior
      ? w.otherUnacknowledged >= prior.work.otherUnacknowledged + 5
        ? w.otherUnacknowledged
        : 0
      : null,
    "Check non-seed inbox collection. Unacknowledged notices do not establish readership.",
  );
  observe(
    "coverage",
    "warning",
    "high",
    Number(
      !m || !f || !r || r.observed !== s.gross.retrievals || !inputs.engagement || !inputs.demand,
    ),
    "Check missing reporting data before drawing conclusions.",
  );
  const pending = m
    ? [m.public, m.enrolled].reduce(
        (n, x) =>
          n + x.searches.withoutOutcome + x.retrievals.withoutOutcome + x.otherTools.withoutOutcome,
        0,
      )
    : null;
  observe(
    "outcomes",
    "warning",
    "medium",
    pending === null ? null : pending >= 2 ? pending : 0,
    `Trace ${pending} MCP calls without recorded outcomes. Check telemetry first.`,
  );
  const issues = m
    ? [m.public, m.enrolled].reduce((n, x) => {
        const d = x.searchDiagnostics;
        return (
          n +
          d.missingArgument +
          d.invalidArguments +
          d.unsupportedValue +
          d.missingId +
          d.invalidQuery
        );
      }, 0)
    : null;
  observe(
    "search-input",
    "watch",
    "medium",
    issues === null ? null : issues >= 2 ? issues : 0,
    `Inspect ${issues} malformed MCP searches. Check the request ID, query and required arguments.`,
  );
  const errors = m
    ? m.public.searchDiagnostics.internalErrors + m.enrolled.searchDiagnostics.internalErrors
    : null;
  observe(
    "search-errors",
    "warning",
    "high",
    errors,
    `Check ${errors} internal MCP search errors before interpreting demand.`,
  );
  const rejected = m?.enrolled.authentication.rejected ?? null;
  observe(
    "credentials",
    "warning",
    "high",
    rejected,
    `Check enrolled access for ${rejected} requests rejected with a header present.`,
  );
  observe(
    "activation",
    "watch",
    "low",
    m
      ? m.public.listRequests >= 50 &&
        !m.public.searches.successful &&
        !m.public.retrievals.delivered
        ? m.public.listRequests
        : 0
      : null,
    "Check public tool selection after frequent lists with no completed searches or reads. Probes may dominate.",
  );
  const started = m?.public.initializeRequests;
  observe(
    "discovery",
    "watch",
    "low",
    started === undefined
      ? null
      : started >= 50 &&
          !m?.public.listRequests &&
          !m?.public.searches.attempts &&
          !m?.public.retrievals.attempts
        ? started
        : 0,
    "Check MCP discovery. Repeated initialize requests with no tool lists or calls can be probes.",
  );
  observe(
    "search-to-read",
    "watch",
    "low",
    m
      ? m.public.searches.successful - m.public.searches.empty >= 10 &&
        m.public.retrievals.attempts === 0
        ? m.public.searches.successful - m.public.searches.empty
        : 0
      : null,
    "Check public read instructions. Searches returned matches but no public MCP read attempts were recorded.",
  );
  const full =
    f?.testCoverageEstablished &&
    f.publicSearches >= 0 &&
    f.emptySearches >= 0 &&
    f.emptySearches <= f.publicSearches;
  const searches = baseline.reduce((sum, b) => sum + b.publicSearches, 0);
  const empty = baseline.reduce((sum, b) => sum + b.emptySearches, 0);
  const ready = baseline.length === 7;
  const adaptive = ready && searches >= 35;
  const rate = full && f.publicSearches >= 10 ? f.emptySearches / f.publicSearches : null;
  const threshold = adaptive ? Math.max(0.2, empty / searches + 0.15) : 0.35;
  observe(
    "empty",
    "warning",
    adaptive ? "medium" : "low",
    rate === null ? null : rate >= threshold && f!.emptySearches >= 4 ? Math.round(rate * 100) : 0,
    `Inspect search gaps. ${f?.emptySearches}/${f?.publicSearches} empty` +
      (adaptive ? ` vs ${empty}/${searches} over 7 days.` : " (early signal)."),
  );
  const avg = searches / 7;
  const volume = ready && full && avg >= 10 ? f.publicSearches / avg : null;
  for (const direction of ["drop", "surge"] as const) {
    const change =
      volume === null
        ? null
        : (direction === "drop" ? volume <= 0.4 : volume >= 2.5)
          ? Math.round(100 * Math.abs(1 - volume))
          : 0;
    observe(
      "traffic-" + direction,
      "watch",
      "medium",
      change,
      `Check public search ${direction}. ${f?.publicSearches} vs ${avg.toFixed(1)} daily over 7 days. Check bots and releases.`,
    );
  }
  const recurring = (d: Inputs["demand"] | undefined) =>
    d?.gapBreakdown?.groups.find(
      (g) => g.days >= 2 && g.empty + g.weak >= 3 && (g.topic !== "other" || g.problem !== "other"),
    );
  const gap = recurring(inputs.demand);
  const lastGap = recurring(prior?.intelligence?.demand);
  if (
    gap &&
    lastGap &&
    (gap.topic !== lastGap.topic ||
      gap.problem !== lastGap.problem ||
      gap.channel !== lastGap.channel)
  )
    active.delete("gap");
  observe(
    "gap",
    "watch",
    "low",
    inputs.demand ? (gap ? gap.empty + gap.weak : 0) : null,
    gap
      ? `Inspect ${gap.channel} searches for ${gap.topic} / ${gap.problem}. ${gap.empty} empty and ${gap.weak} weak over ${gap.days} days. Check existing coverage first.`
      : "",
  );
  const topic = inputs.demand?.topics[0];
  const priorTopic = prior?.intelligence?.demand?.topics[0];
  if (topic && priorTopic && topic.topic !== priorTopic.topic) active.delete("topic");
  observe(
    "topic",
    "watch",
    "low",
    inputs.demand ? (gap ? null : (topic?.misses ?? 0)) : null,
    topic?.topic === "other"
      ? "Review unclassified search coverage. There is no specific content request here."
      : `Inspect recurring gaps in ${topic?.topic} (${topic?.misses} misses on ${topic?.days} days).`,
  );
  const interest = inputs.demand?.quotedWithoutFilteredSale[0];
  const priorInterest = prior?.intelligence?.demand?.quotedWithoutFilteredSale[0];
  if (
    interest &&
    priorInterest &&
    (interest.contributionId !== priorInterest.contributionId ||
      interest.version !== priorInterest.version)
  )
    active.delete("quotes");
  observe(
    "quotes",
    "watch",
    "low",
    inputs.demand ? (interest?.quotes ?? 0) : null,
    `Review ${interest?.quotes} quotes for ${interest?.contributionId} v${interest?.version} with no filtered sale in 7 days. Check for bots.`,
  );
  const confidenceRank = { high: 0, medium: 1, low: 2 };
  const sorted = findings.sort(
    (a, b) =>
      priority[a.level] - priority[b.level] ||
      confidenceRank[a.confidence] - confidenceRank[b.confidence],
  );
  const priorities: string[] = [];
  for (const item of sorted) {
    if (item.state === "unknown" || item.state === "resolved") continue;
    if (
      item.level !== "critical" &&
      item.state === "ongoing" &&
      item.lastAnnounced &&
      item.lastAnnounced > offset(s.day, -7) &&
      previous?.delivery === "sent"
    )
      continue;
    priorities.push(`[${item.level}, ${item.confidence} confidence] ${item.action}`);
    item.lastAnnounced = s.day;
    if (priorities.length === 3) break;
  }
  return { ...inputs, baselineDays: baseline.length, findings: sorted, priorities };
}

export async function intelligence(db: D1Database, s: DailyFacts, filter: unknown) {
  const rows = await db
    .prepare(`SELECT snapshot,delivery FROM manager_days WHERE day<? ORDER BY day DESC LIMIT 7`)
    .bind(s.day)
    .all<{ snapshot: string; delivery: string }>();
  const history = rows.results.map((x) => ({
    snapshot: JSON.parse(x.snapshot) as Snapshot,
    delivery: x.delivery,
  }));
  const end = offset(s.day, 1);
  const wallets = testWallets(filter);
  const [demand, writers, reads] = await Promise.all([
    wallets ? demandSignals(db, offset(s.day, -6), end, wallets).catch(() => null) : null,
    engagement(db, s.day, end).catch(() => null),
    readTotals(db, s.day, end).catch(() => null),
  ]);
  return analyse(s, history, { demand, engagement: writers, reads });
}
