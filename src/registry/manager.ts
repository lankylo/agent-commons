// Fixed reporting queries only. Never call review operations (even needs review purges data).
import { executionReviews, executionReviewStatus } from "./execution-reviews";
import { activeValidationAt, reviewDueMs } from "./freshness";
import { recordEconomics } from "./manager-reads";
import { utcDay } from "./manager-history";
import { workload, OPEN_NEED, SOURCE_ISSUE, VALIDATION_DUE, VERSIONS_WITH_STATE } from "./workload";
import { PAID_PRICE_LIST, PILOT_PRICE_LIST, type ContentFamily } from "../payments/pricing";
import { resolvePaymentsMode } from "../payments/provider";
import { demandReport, testWallets } from "./demand";
import { discoveryReport } from "./discovery-usage";
import { countDueSources } from "./source-check";
import { isPlatformTested, trustKey, TrustStore } from "./trust";

export async function overview(db: D1Database, now: Date) {
  const work = await workload(db, now);
  const latestReconciliation = await db
    .prepare(
      `SELECT ran_at AS ranAt, ok,
    json_array_length(alerts_json) AS alertCount FROM reconciliation_runs ORDER BY run_id DESC LIMIT 1`,
    )
    .first();
  const last = (
    await db
      .prepare("SELECT day,delivery FROM manager_days ORDER BY day DESC LIMIT 1")
      .all<{ day: string; delivery: string }>()
  ).results[0];
  // Allow 13 minutes after the scheduled 03:17 UTC tick.
  const expected = utcDay(now, now.toISOString().slice(11, 16) < "03:30" ? -2 : -1);
  return {
    historyHealth: { latest: last ?? null, expected, overdue: !last || last.day < expected },
    work,
    sourcesDue: await countDueSources(db, now),
    latestReconciliation,
  };
}

export async function queue(db: D1Database, now: Date, retestOffset = 0) {
  // Each category has its own bound so one backlog cannot hide the others.
  const rows = await db
    .prepare(
      `WITH tasks AS (
    SELECT v.contribution_id AS contributionId,v.version,v.family,v.title AS untrustedTitle,
      v.created_at AS submittedAt,
      CASE WHEN q.state='pending' THEN 'review' WHEN ${VALIDATION_DUE} THEN 'platform_test'
      WHEN ${SOURCE_ISSUE} THEN 'source_check' END AS task
    FROM ${VERSIONS_WITH_STATE} LEFT JOIN version_trust t ON t.contribution_id=v.contribution_id AND t.version=v.version
  ), ranked AS (
    SELECT *,row_number() OVER (PARTITION BY task ORDER BY submittedAt,contributionId,version) AS position
    FROM tasks WHERE task IS NOT NULL
  ) SELECT * FROM ranked WHERE position<=10 ORDER BY task,position`,
    )
    .all();
  const needs = await db
    .prepare(
      `SELECT r.category,count(DISTINCT r.fingerprint) AS openGroups,
    count(DISTINCT r.operator_id) AS operators, max(r.last_reported_at) AS latestReport
    FROM needs_reports r WHERE ${OPEN_NEED} GROUP BY r.category ORDER BY r.category`,
    )
    .bind(now.toISOString())
    .all();
  return {
    oldestTenPerTask: rows.results,
    openNeeds: needs.results,
    executionReviews: await executionReviews(db, now, retestOffset),
  };
}

export async function recordReport(
  db: D1Database,
  now: Date,
  payments: unknown,
  id: string,
  version: number,
) {
  const row = await db
    .prepare(
      `SELECT v.family,v.title AS untrustedTitle,q.state,q.updated_at AS stateAt,
    ${activeValidationAt("v")} AS testedAt, ${reviewDueMs("v", "p")} AS due,
    v.created_at AS submittedAt,v.payload_bytes AS payloadBytes,
    (SELECT count(*) FROM contribution_versions a WHERE a.author_agent_id=v.author_agent_id
     AND a.created_at<v.created_at) AS earlierVersionsByAuthor,
    (SELECT count(*) FROM retrieval_receipts WHERE contribution_id=?1 AND version=?2) AS retrievalReceipts,
    (SELECT count(*) FROM purchase_entitlements p WHERE p.contribution_id=?1 AND p.version=?2
      AND NOT EXISTS (SELECT 1 FROM entitlement_revocations x WHERE x.purchase_entry_id=p.purchase_entry_id)) AS activePurchases
    FROM ${VERSIONS_WITH_STATE} JOIN version_platform_state p ON p.contribution_id=v.contribution_id AND p.version=v.version WHERE v.contribution_id=?1 AND v.version=?2`,
    )
    .bind(id, version)
    .first<{ family: ContentFamily; state: string; testedAt: string | null; due: number | null }>();
  if (!row) return { found: false };
  const { testedAt, due, ...record } = row;
  const trust = (await new TrustStore(db, () => now).read([{ id, version }])).get(
    trustKey(id, version),
  );
  if (!trust) throw new Error("Missing trust");
  const mode = resolvePaymentsMode(payments);
  if (!mode) throw new Error("Invalid mode");
  const prices = mode === "off" ? PILOT_PRICE_LIST : PAID_PRICE_LIST;
  const scope =
    row.family === "execution"
      ? await db
          .prepare(
            `SELECT side_effect AS declaredSideEffect,requires_human_approval AS requiresApproval,
      max_requests AS maxRequests,json_array_length(steps_json) AS steps,
      json_array_length(success_checks_json) AS successChecks FROM execution_versions
      WHERE contribution_id=? AND version=?`,
          )
          .bind(id, version)
          .first()
      : await db
          .prepare(
            `SELECT count(*) AS sources FROM knowledge_sources WHERE contribution_id=? AND version=?`,
          )
          .bind(id, version)
          .first();
  const notices = await db
    .prepare(
      `SELECT m.kind, m.occurred_at AS occurredAt,
      CASE WHEN n.seq IS NULL THEN 'awaiting_collection' WHEN n.acknowledged=1 THEN 'acknowledged'
        ELSE 'unacknowledged' END AS status
    FROM contributor_milestones m LEFT JOIN contributor_notices n ON n.event_key=m.event_key AND n.agent_id=m.agent_id
    WHERE m.contribution_id=? AND m.version=? ORDER BY m.occurred_at DESC,m.event_key DESC LIMIT 10`,
    )
    .bind(id, version)
    .all();
  return {
    found: true,
    record,
    executionReview:
      row.family === "execution"
        ? executionReviewStatus(now, row.state === "listed_unverified", testedAt, due)
        : null,
    listed: row.state === "listed_unverified",
    platformTested: isPlatformTested(trust),
    scope,
    trust,
    mode,
    listedPriceMinorUSDC:
      row.state === "listed_unverified"
        ? prices(row.family, trust.verified, isPlatformTested(trust)).amountMinor
        : null,
    latestNotices: notices.results,
    lifetimeNetMinorUSDC: await recordEconomics(db, id, version),
  };
}

export async function traction(db: D1Database, now: Date, days: number, filter: unknown) {
  const wallets = testWallets(filter);
  if (!wallets) throw new Error("Invalid wallet filter");
  const { topMatches, ...discovery } = await discoveryReport(db, now, days);
  const { topRecords, ...demand } = await demandReport(db, now, discovery.sinceDay, wallets);
  return {
    daysIncludingTodayUTC: days,
    discovery,
    demand,
    untrusted: { topMatches, topRecords: topRecords.slice(0, 5) },
  };
}
