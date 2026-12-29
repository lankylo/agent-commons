// Shared by the private Manager and owner notifications.
import { activeValidationAt } from "./freshness";
import { EXECUTION_REVIEWS_SQL } from "./execution-reviews";
export const VALIDATION_DUE = `v.family = 'execution' AND q.state = 'listed_unverified'
  AND ${activeValidationAt("v")} IS NULL`;
export const APPROVED_UNSENT = `EXISTS (SELECT 1 FROM payout_events e
    WHERE e.request_id = r.request_id AND e.event = 'approved')
  AND NOT EXISTS (SELECT 1 FROM payout_events e
    WHERE e.request_id = r.request_id AND e.event IN ('rejected','cancelled','sent'))`;
export const AWAITING_APPROVAL =
  "NOT EXISTS (SELECT 1 FROM payout_events e WHERE e.request_id = r.request_id)";
export const VERSIONS_WITH_STATE = `contribution_versions v JOIN version_quality_states q
  ON q.contribution_id = v.contribution_id AND q.version = v.version`;

export const OPEN_NEED = `r.expires_at > ?1 AND NOT EXISTS (
  SELECT 1 FROM needs_fulfilments f JOIN version_quality_states s USING(contribution_id,version)
  WHERE f.report_id=r.id AND s.state='listed_unverified')`;
export const SOURCE_ISSUE = `q.state='listed_unverified' AND v.family='knowledge'
  AND COALESCE(t.source_status,'unchecked') IN ('unchecked','changed','unconfirmed','unreachable')`;

export async function workload(db: D1Database, now: Date) {
  const work = await db
    .prepare(
      `${EXECUTION_REVIEWS_SQL} SELECT
    (SELECT count(*) FROM version_quality_states WHERE state='pending') AS pendingReviews,
    (SELECT count(*) FROM tested WHERE tested_at IS NULL) AS platformTestsDue,
    (SELECT count(*) FROM retests WHERE urgency='overdue') AS executionReviewsOverdue,
    (SELECT count(*) FROM retests WHERE urgency='dueSoon') AS executionReviewsDueSoon,
    (SELECT count(*) FROM ${VERSIONS_WITH_STATE} LEFT JOIN version_trust t
     ON t.contribution_id=v.contribution_id AND t.version=v.version WHERE ${SOURCE_ISSUE}) AS sourceIssues,
    (SELECT count(DISTINCT r.fingerprint) FROM needs_reports r WHERE ${OPEN_NEED}) AS openNeedGroups,
    (SELECT count(*) FROM contributor_notices WHERE acknowledged=0) AS unacknowledgedNotices,
    (SELECT count(*) FROM contributor_notices n JOIN agents a ON a.id=n.agent_id
      JOIN pilot_capacity_exempt_operators e ON e.operator_id=a.operator_id WHERE n.acknowledged=0)
      AS seedUnacknowledged,
    (SELECT count(*) FROM contributor_milestones m WHERE NOT EXISTS
      (SELECT 1 FROM contributor_notices n WHERE n.event_key=m.event_key AND n.agent_id=m.agent_id))
      AS awaitingCollection,
    (SELECT coalesce(sum(r.amount_minor),0) FROM payout_requests r WHERE ${APPROVED_UNSENT}) AS payoutsMinor,
    (SELECT count(*) FROM payout_requests r WHERE ${AWAITING_APPROVAL}) AS payoutApprovals,
    (SELECT count(*) FROM payout_requests r WHERE ${APPROVED_UNSENT}) AS payoutsToSend`,
    )
    .bind(now.toISOString())
    .first<{
      pendingReviews: number;
      platformTestsDue: number;
      executionReviewsOverdue: number;
      executionReviewsDueSoon: number;
      sourceIssues: number;
      openNeedGroups: number;
      unacknowledgedNotices: number;
      seedUnacknowledged: number;
      awaitingCollection: number;
      payoutsMinor: number;
      payoutApprovals: number;
      payoutsToSend: number;
    }>();
  if (!work) throw new Error("Workload unavailable");
  return { ...work, otherUnacknowledged: work.unacknowledgedNotices - work.seedUnacknowledged };
}
