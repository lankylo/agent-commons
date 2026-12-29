/**
 * What the owner is told, and when (owner request 2026-11-19).
 *
 * - Every run of the frequent cron (`NOTIFY_CRON`) announces new items once: work waiting for the
 *   owner (manual payouts to send, Execution records to validate, contributions to review) and
 *   activity (external verifications, outcome and accuracy reports, payout requests, deposits, new
 *   operators, needs reports). Items are recorded in `notifications_sent` only after delivery, so a
 *   failed delivery is retried on the next run.
 * - The daily cron sends a summary: activity during the previous UTC day, what is still waiting for
 *   the owner, and the reconciliation result.
 *
 * On the very first run, existing activity is recorded without being announced; work waiting for
 * the owner is always announced. Messages carry public IDs, titles, amounts and wallet addresses
 * only: never credentials, content or feedback text.
 */
import {
  VALIDATION_DUE,
  VERSIONS_WITH_STATE,
  AWAITING_APPROVAL,
  APPROVED_UNSENT,
} from "../registry/workload";
import type { discoverySummary } from "../registry/discovery-usage";
import { buildDay, history, saveDay, type Snapshot } from "../registry/manager-history";
import { formatUsdc } from "../enrollment/spending";
import type { ReconciliationReport } from "../payments/reconcile";
import { clip, MAX_MESSAGE_CHARS, telegramOf, type NotifyEnv } from "./telegram";

/** The frequent cron; configure it next to the daily one in `triggers.crons`. */
export const NOTIFY_CRON = "*/15 * * * *";

type Row = Record<string, string | number | null>;

interface Source {
  readonly kind: string;
  readonly title: string;
  /** Work for the owner: announced even on the first run. */
  readonly actionable: boolean;
  readonly sql: string;
  readonly line: (row: Row) => string;
}

const LIMIT = 100;
const SECTION_LINES = 10;
const LINE_CHARS = 300;

const notSent = (kind: string, ref: string) =>
  `NOT EXISTS (SELECT 1 FROM notifications_sent n WHERE n.kind = '${kind}' AND n.ref = ${ref})`;
const VERSION_REF = "v.contribution_id || ':' || v.version";
const FINDING = "COALESCE(json_extract(f.assessment_json, '$.finding'), 'unknown')";
const REPORT_REF = `f.consumer_operator_id || ':' || f.contribution_id || ':' || f.version
  || ':' || f.dimension || ':' || ${FINDING}`;
const usdc = (units: unknown) => `${formatUsdc(Number(units))} USDC`;

/** In the order the sections appear: the owner's work first. */
export const SOURCES: readonly Source[] = [
  {
    kind: "payout_due",
    title: "Manual payments due from you",
    actionable: true,
    sql: `SELECT CAST(r.request_id AS TEXT) AS ref, r.request_id AS id, r.amount_minor AS amount,
            r.destination AS destination
          FROM payout_requests r
          WHERE ${APPROVED_UNSENT} AND ${notSent("payout_due", "CAST(r.request_id AS TEXT)")}
          ORDER BY r.request_id LIMIT ${LIMIT}`,
    line: (r) =>
      `#${r.id}: send ${usdc(r.amount)} to ${r.destination}, then run: payout-sent ${r.id} <txHash>`,
  },
  {
    kind: "validation_due",
    title: "Execution records waiting for your validation",
    actionable: true,
    sql: `SELECT ${VERSION_REF} AS ref, v.contribution_id AS id, v.version AS version, v.title AS title
          FROM ${VERSIONS_WITH_STATE}
          WHERE ${VALIDATION_DUE} AND ${notSent("validation_due", VERSION_REF)}
          ORDER BY v.created_at LIMIT ${LIMIT}`,
    line: (r) => `${r.title}: validate ${r.id} ${r.version} "<note>"`,
  },
  {
    kind: "review_due",
    title: "Contributions waiting for your review",
    actionable: true,
    sql: `SELECT ${VERSION_REF} AS ref, v.contribution_id AS id, v.version AS version,
            v.family AS family, v.title AS title
          FROM ${VERSIONS_WITH_STATE}
          WHERE q.state = 'pending' AND ${notSent("review_due", VERSION_REF)}
          ORDER BY v.created_at LIMIT ${LIMIT}`,
    line: (r) => `${r.family}: ${r.title}: inspect ${r.id} ${r.version}`,
  },
  {
    kind: "verified_externally",
    title: "Verified by an external operator",
    actionable: false,
    sql: `SELECT CAST(l.entry_id AS TEXT) AS ref, v.title AS title, l.operator_id AS operator,
            l.amount_minor AS amount
          FROM ledger_entries l JOIN contribution_versions v
            ON v.contribution_id = l.contribution_id AND v.version = l.version
          WHERE l.entry_type = 'task_earning'
            AND ${notSent("verified_externally", "CAST(l.entry_id AS TEXT)")}
          ORDER BY l.entry_id LIMIT ${LIMIT}`,
    line: (r) => `${r.title}: verified by operator ${r.operator}; reward ${usdc(r.amount)} earned`,
  },
  {
    kind: "report",
    title: "New outcome and accuracy reports",
    actionable: false,
    sql: `SELECT ${REPORT_REF} AS ref, v.title AS title, v.version AS version,
            f.dimension AS dimension, ${FINDING} AS finding, f.consumer_operator_id AS operator
          FROM feedback_reports f JOIN contribution_versions v
            ON v.contribution_id = f.contribution_id AND v.version = f.version
          WHERE f.dimension IN ('accuracy','outcome')
            AND f.consumer_operator_id <> v.author_operator_id
            AND ${notSent("report", REPORT_REF)}
          ORDER BY f.contribution_id, f.version LIMIT ${LIMIT}`,
    line: (r) =>
      `${r.title} v${r.version}: ${r.dimension} ${r.finding}, from operator ${r.operator}`,
  },
  {
    kind: "payout_requested",
    title: "Payouts waiting for the operator's wallet approval",
    actionable: false,
    sql: `SELECT CAST(r.request_id AS TEXT) AS ref, r.request_id AS id, r.amount_minor AS amount,
            r.operator_id AS operator
          FROM payout_requests r
          WHERE ${AWAITING_APPROVAL}
            AND ${notSent("payout_requested", "CAST(r.request_id AS TEXT)")}
          ORDER BY r.request_id LIMIT ${LIMIT}`,
    line: (r) => `#${r.id}: ${usdc(r.amount)} for operator ${r.operator}`,
  },
  {
    kind: "deposit",
    title: "Deposits credited",
    actionable: false,
    sql: `SELECT CAST(d.ledger_entry_id AS TEXT) AS ref, d.amount_minor AS amount,
            l.operator_id AS operator
          FROM chain_deposits d JOIN ledger_entries l ON l.entry_id = d.ledger_entry_id
          WHERE ${notSent("deposit", "CAST(d.ledger_entry_id AS TEXT)")}
          ORDER BY d.ledger_entry_id LIMIT ${LIMIT}`,
    line: (r) => `${usdc(r.amount)} from operator ${r.operator}`,
  },
  {
    kind: "operator_enrolled",
    title: "New operators",
    actionable: false,
    sql: `SELECT w.address AS ref, w.operator_id AS operator, w.address AS address
          FROM wallet_accounts w
          WHERE ${notSent("operator_enrolled", "w.address")}
          ORDER BY w.enrolled_at LIMIT ${LIMIT}`,
    line: (r) => `${r.operator} (${r.address})`,
  },
  {
    kind: "need",
    title: "New needs reports",
    actionable: false,
    sql: `SELECT r.id AS ref, r.category AS category, r.summary AS summary
          FROM needs_reports r
          WHERE ${notSent("need", "r.id")}
          ORDER BY r.created_at LIMIT ${LIMIT}`,
    line: (r) => `${r.category}: ${r.summary}`,
  },
];

export type NotifyStatus = "off" | "invalid" | "nothing" | "baseline" | "sent" | "failed";

export interface NotifyResult {
  readonly status: NotifyStatus;
  /** Items announced in this message. */
  readonly items: number;
}

interface Group {
  readonly source: Source;
  readonly rows: readonly Row[];
}

function section(title: string, lines: readonly string[], counted = true): string {
  const shown = lines.slice(0, SECTION_LINES).map((l) => `• ${clip(l, LINE_CHARS)}`);
  if (lines.length > SECTION_LINES) shown.push(`…and ${lines.length - SECTION_LINES} more`);
  return `${counted ? `${title} (${lines.length})` : title}:\n${shown.join("\n")}`;
}

export function formatNew(groups: readonly Group[]): string {
  const parts = groups.map((g) => section(g.source.title, g.rows.map(g.source.line)));
  return clip(["Agent Commons", ...parts].join("\n\n"), MAX_MESSAGE_CHARS);
}

/** Announces new items once; see the module comment. */
export async function notifyNew(
  db: D1Database,
  env: NotifyEnv,
  now: () => Date = () => new Date(),
): Promise<NotifyResult> {
  const config = telegramOf(env);
  if (config.mode !== "on") return { status: config.mode, items: 0 };
  const first =
    (await db.prepare("SELECT 1 AS x FROM notifications_sent WHERE kind = 'baseline'").first()) ===
    null;
  const groups: Group[] = [];
  for (const source of SOURCES) {
    const { results } = await db.prepare(source.sql).all<Row>();
    if (results.length > 0) groups.push({ source, rows: results });
  }
  const announce = groups.filter((g) => g.source.actionable || !first);
  if (announce.length > 0 && !(await config.send(formatNew(announce)))) {
    return { status: "failed", items: 0 };
  }
  const at = now().toISOString();
  const record = groups.flatMap((g) => g.rows.map((r) => [g.source.kind, String(r.ref)]));
  if (first) record.push(["baseline", "v1"]);
  if (record.length > 0) {
    await db.batch(
      record.map(([kind, ref]) =>
        db
          .prepare("INSERT OR IGNORE INTO notifications_sent (kind, ref, sent_at) VALUES (?, ?, ?)")
          .bind(kind, ref, at),
      ),
    );
  }
  const items = announce.reduce((n, g) => n + g.rows.length, 0);
  return { status: items > 0 ? "sent" : first ? "baseline" : "nothing", items };
}

function activationLines(
  activation: Awaited<ReturnType<typeof discoverySummary>>["mcp"]["activation"],
) {
  if (!activation) return ["Activation counts unavailable"];
  return (["public", "enrolled"] as const).flatMap((endpoint) => {
    const row = activation[endpoint];
    const { searches, retrievals, otherTools } = row;
    const pending = searches.withoutOutcome + retrievals.withoutOutcome + otherTools.withoutOutcome;
    const route = endpoint === "public" ? "Public x402" : "Enrolled";
    const lines = [
      `${route} — initialize ${row.initializeRequests}, ready ${row.initialized}, discover ${row.discoverRequests}, tools/list ${row.listRequests}`,
      `Search attempts ${searches.attempts}, successful ${searches.successful}, empty ${searches.empty}`,
      `Read attempts ${retrievals.attempts}, delivered ${retrievals.delivered}` +
        (endpoint === "public"
          ? `, quotes ${retrievals.quotes}, with settlement ${retrievals.withSettlement}`
          : `, unchanged ${retrievals.unchanged}`),
    ];
    const d = row.searchDiagnostics;
    if (d && searches.attempts) {
      lines.push(
        `Matches ${d.matched}, missing ID ${d.missingId}, missing argument ${d.missingArgument}, invalid ${d.invalidArguments + d.invalidQuery}, unsupported ${d.unsupportedValue}, internal errors ${d.internalErrors}, unexplained ${searches.withoutOutcome}`,
      );
    }
    if (endpoint === "enrolled") {
      const auth = activation.enrolled.authentication;
      lines.push(
        `MCP 401s ${auth.total}, missing header ${auth.missing}, rejected header ${auth.rejected}, unclassified ${auth.unclassified}`,
      );
    }
    const errors = row.failures.reduce((sum, item) => sum + item.count, 0);
    if (errors || pending) {
      const top = row.failures
        .slice(0, 3)
        .map((item) => `${item.stage}/${item.reason} ${item.count}`)
        .join(", ");
      lines.push(
        `Errors and refusals ${errors}` +
          (top ? ` (${top})` : "") +
          `, calls without recorded outcome ${pending}`,
      );
    }
    return lines;
  });
}

type Trend = Awaited<ReturnType<typeof history>>;
function trendLine(trend: Trend | null) {
  if (!trend) return "Weekly history unavailable";
  const a = trend.current,
    b = trend.previous;
  if (!a.totals || !b.totals)
    return `Weekly comparison needs 14 days. Coverage this week ${a.coveredDays}/7, previous ${b.coveredDays}/7`;
  const lines = [`Purchases ${a.totals.purchases} vs ${b.totals.purchases}`];
  for (const [key, label] of [
    ["filteredSearches", "Unmarked searches"],
    ["nonSamplePurchases", "Filtered non-sample purchases"],
  ] as const) {
    if (trend.delta?.[key] != null) lines.push(`${label} ${a.totals[key]} vs ${b.totals[key]}`);
  }
  return lines.join(", ");
}

function recommendations(s: Snapshot, scheduled: boolean) {
  if (scheduled && s.intelligence) {
    const { priorities, findings } = s.intelligence;
    if (priorities.length) return priorities;
    return [
      findings.some((x) => x.state !== "resolved")
        ? "No new escalation. See Manager for ongoing findings."
        : "No owner action flagged.",
    ];
  }
  const actions: string[] = [];
  const { work: w, filtered: f } = s;
  if (scheduled && !s.reconciliation) actions.push("Check the missing reconciliation run.");
  if (s.reconciliation && !s.reconciliation.ok)
    actions.push("Investigate reconciliation alerts first.");
  if (w.payoutsToSend) actions.push(`Review ${w.payoutsToSend} approved payout requests.`);
  if (w.pendingReviews) actions.push(`Inspect ${w.pendingReviews} pending contribution versions.`);
  if (w.sourceIssues) actions.push(`Inspect ${w.sourceIssues} Knowledge source issues.`);
  if (w.platformTestsDue) actions.push(`Review ${w.platformTestsDue} outstanding platform tests.`);
  if (w.executionReviewsOverdue)
    actions.push(`Retest ${w.executionReviewsOverdue} overdue Execution versions.`);
  if (w.executionReviewsDueSoon)
    actions.push(`Plan ${w.executionReviewsDueSoon} Execution retests due within seven days.`);
  if (w.openNeedGroups) actions.push(`Assess ${w.openNeedGroups} open needs groups.`);
  if (!f || !s.discovery?.mcp.activation)
    actions.push("Check missing reporting data before drawing conclusions.");
  const rejected = s.discovery?.mcp.activation?.enrolled.authentication.rejected;
  if (rejected)
    actions.push(`Check enrolled access for ${rejected} requests rejected with a header present.`);
  if (f?.testCoverageEstablished && f.emptySearches)
    actions.push(`Inspect demand topics for ${f.emptySearches} unmarked empty searches.`);
  return actions.length ? actions.slice(0, 3) : ["No owner action flagged."];
}

function signalLines(s: Snapshot) {
  const intel = s.intelligence;
  if (!intel) return ["Analysis unavailable. Check Manager history."];
  const { engagement, reads, findings } = intel;
  const cleared = findings.filter((x) => x.state === "resolved").map((x) => x.key);
  const lines = [
    `Baseline ${intel.baselineDays}/7 prior days. ${findings.filter((x) => x.state === "ongoing").length} ongoing`,
  ];
  const gap = intel.demand?.gapBreakdown?.groups[0];
  if (gap)
    lines.push(
      `7-day search gaps, leading group: ${gap.channel} ${gap.topic}/${gap.problem}, ${gap.empty} empty, ${gap.weak} weak over ${gap.days} days`,
    );
  if (cleared.length) lines.push("Cleared: " + cleared.join(", "));
  if (reads)
    lines.push(
      `Full reads: first paid ${reads.firstPaid}, repeat ${reads.repeatPaid} (${reads.repeatOperators} operators), 30d+ ${reads.after30Days}, own ${reads.own}, internal ${reads.internal}, marked ${reads.marked}, other ${reads.other}` +
        (reads.observed === s.gross.retrievals ? "" : " (partial)"),
    );
  if (engagement)
    lines.push(
      `Non-seed contributors: ${engagement.returningContributors} returned from prior days, ${engagement.multipleVersionsToday} submitted multiple versions. Acknowledged notices to date ${engagement.acknowledgedAtCapture}`,
    );
  return lines;
}

function briefing(
  s: Snapshot,
  trend: Trend | null,
  scheduled: boolean,
  report?: ReconciliationReport,
) {
  const { gross: g, work: w, discovery, filtered: f } = s;
  const parts = [
    "Agent Commons: daily summary",
    `Activity for ${s.day} (UTC)\nObserved queues at ${s.capturedAt}`,
  ];
  if (report)
    parts.push(
      report.ok
        ? "Reconciliation: ok"
        : section(
            "Reconciliation alerts",
            report.alerts.map((a) => `${a.severity} ${a.code}: ${a.message}`),
          ),
    );
  else
    parts.push(
      scheduled ? "Reconciliation unavailable" : "Manual preview. Reconciliation not run.",
    );
  parts.push(
    section("Owner priorities", recommendations(s, scheduled), false),
    ...(!scheduled ? [] : [section("Manager signals", signalLines(s), false)]),
    section(
      "Activity and ledger (gross)",
      [
        `Searches ${g.searches}, retrievals ${g.retrievals}`,
        `Purchases ${g.purchases} (${usdc(g.grossMinor)})`,
        `Contributor earnings ${usdc(g.contributorEarningsMinor)}, verification rewards ${usdc(g.verificationRewardsMinor)}`,
        `Deposits ${usdc(g.depositsMinor)}, payouts sent ${usdc(g.payoutsSentMinor)}`,
        `Refunds ${g.refunds}, reversals ${g.reversals}`,
        `New operators ${g.newOperators}, new contribution versions ${g.newVersions}`,
        `Non-seed versions ${g.nonSeedVersions} from ${g.nonSeedContributors} operators`,
      ],
      false,
    ),
    section(
      "Waiting for you",
      [
        `Reviews ${w.pendingReviews}, validations ${w.platformTestsDue}`,
        ...(w.executionReviewsOverdue === undefined
          ? []
          : [
              `Execution retests overdue ${w.executionReviewsOverdue}, due within 7 days ${w.executionReviewsDueSoon}`,
            ]),
        `Payouts to send ${w.payoutsToSend} (${usdc(w.payoutsMinor)})`,
        `Payouts awaiting operator approval ${w.payoutApprovals}`,
        `Notices awaiting collection ${w.awaitingCollection}. Unacknowledged by seed accounts ${w.seedUnacknowledged}, others ${w.otherUnacknowledged}`,
      ],
      false,
    ),
    section(
      "Filtered activity (can include bots)",
      f
        ? [
            ...(f.testCoverageEstablished
              ? []
              : ["First snapshot. Test markers may cover only part of the day."]),
            `Unmarked searches ${f.publicSearches} (empty ${f.emptySearches}), tool calls ${f.successfulTools}, record quotes ${f.recordQuotes}, sample probes ${f.sampleProbes}`,
            `Active purchases ${f.purchases} by ${f.buyers} buyers at day end (sample ${f.samplePurchases}, other ${f.nonSamplePurchases})`,
            `Internal sales excluded ${f.excludedPurchases}. Seed buyers excluded. Wallet filter ${f.walletFilterEnabled ? "on" : "off"}`,
          ]
        : ["Filtered counts unavailable"],
      false,
    ),
    section("Last 7 days vs prior 7", [trendLine(trend)], false),
    section(
      "Discovery (gross, includes bots)",
      discovery
        ? [
            `Public searches ${discovery.publicSearches.total} (MCP ${discovery.publicSearches.mcp}, empty ${discovery.publicSearches.zeroResults})`,
            `MCP initializations ${discovery.mcp.publicInitializations + discovery.mcp.enrolledInitializations}, successful tool calls ${discovery.mcp.successfulTools}`,
            `x402 quotes by record ${discovery.quotes.record}, sample probes ${discovery.quotes.sample}`,
            `Buyers ${discovery.buyers}, repeat buyers ${discovery.repeatBuyers}`,
            `Catalog search referrals ${discovery.catalog.searchReferrals}, search crawlers ${discovery.catalog.searchCrawlers}`,
          ]
        : ["Discovery counts unavailable"],
      false,
    ),
    section(
      "MCP activity (includes bots, excludes marked tests)",
      activationLines(discovery?.mcp.activation ?? null),
      false,
    ),
  );
  return clip(parts.join("\n\n"), MAX_MESSAGE_CHARS);
}

// A reviewer can request a preview without claiming the scheduled delivery or
// rewriting historical observations. Persist scheduled reports even with Telegram off.
export async function sendDigest(
  db: D1Database,
  env: NotifyEnv & { readonly INTERNAL_TEST_WALLETS?: string },
  now: () => Date = () => new Date(),
  scheduled?: { report?: ReconciliationReport },
): Promise<NotifyResult> {
  const config = telegramOf(env);
  const at = now();
  const failed = { status: "failed", items: 0 } as const;
  let snapshot: Snapshot;
  let stored = false;
  try {
    snapshot = await buildDay(db, at, env.INTERNAL_TEST_WALLETS, scheduled?.report);
  } catch {
    if (config.mode === "on" && scheduled) {
      const status = scheduled.report?.ok
        ? "ok"
        : scheduled.report?.alerts.map((a) => a.code).join(", ") || "unavailable";
      await config
        .send(`Agent Commons: daily data unavailable. Reconciliation: ${status}`)
        .catch(() => false);
    }
    return failed;
  }
  if (scheduled) {
    try {
      stored = await saveDay(db, snapshot, config.mode);
      if (!stored) return { status: "nothing", items: 0 };
    } catch {
      // History storage failure must not suppress a financial alert.
      console.warn("Daily history write failed.");
    }
  }
  if (config.mode !== "on") return { status: config.mode, items: 0 };
  const trend = await history(db, at, 7).catch(() => null);
  const warning = scheduled && !stored ? "History unavailable. Snapshot not confirmed.\n" : "";
  const text = warning + briefing(snapshot, trend, !!scheduled, scheduled?.report);
  const ok = await config.send(clip(text, MAX_MESSAGE_CHARS)).catch(() => false);
  if (stored) {
    try {
      await db
        .prepare("UPDATE manager_days SET delivery=? WHERE day=? AND delivery='sending'")
        .bind(ok ? "sent" : "failed", snapshot.day)
        .run();
    } catch {
      return failed;
    }
  }
  return ok ? { status: "sent", items: 0 } : failed;
}
