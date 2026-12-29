import { activeValidationAt, DAY_MS, dueFromCheckMs, epochMs } from "./freshness";

export const REVIEW_WARNING_DAYS = 7;
const PAGE = 10;
export const MAX_RETEST_OFFSET = 1_000_000;

// ?1 = observation timestamp. Only listed versions with an active test are
// candidates for periodic review. Initial and withdrawn tests have their own queue.
export const EXECUTION_REVIEWS_SQL = `WITH tested AS MATERIALIZED (
  SELECT v.contribution_id,v.version,v.as_of,v.review_interval_days,
    ${activeValidationAt("v")} AS tested_at
  FROM contribution_versions v JOIN version_quality_states q USING(contribution_id,version)
  WHERE v.family='execution' AND q.state='listed_unverified'
), deadlines AS MATERIALIZED (
  SELECT v.contribution_id,v.version,v.tested_at,${dueFromCheckMs("v", "v.tested_at")} AS due
    FROM tested v WHERE v.tested_at IS NOT NULL
), retests AS (
  SELECT *, CASE WHEN due IS NULL OR due<=${epochMs("?1")} THEN 'overdue' ELSE 'dueSoon' END AS urgency
    FROM deadlines WHERE due IS NULL OR due<=${epochMs("?1")}+${REVIEW_WARNING_DAYS * DAY_MS}
)`;

export function executionReviewStatus(
  now: Date,
  listed: boolean,
  testedAt: string | null,
  due: number | null,
) {
  const status = !listed
    ? "notListed"
    : !testedAt
      ? "platformTest"
      : due === null || due <= now.getTime()
        ? "overdue"
        : due <= now.getTime() + REVIEW_WARNING_DAYS * DAY_MS
          ? "dueSoon"
          : "current";
  return {
    status,
    lastPlatformTestAt: testedAt,
    reviewDueAt: due === null ? null : new Date(due).toISOString(),
  };
}

// Bound each group independently so a backlog never hides upcoming work.
// Only titles are untrusted. No notes, operators, steps or targets leave D1.
export async function executionReviews(db: D1Database, now: Date, offset = 0) {
  const rows = await db
    .prepare(
      `${EXECUTION_REVIEWS_SQL}, ranked AS (
    SELECT *,row_number() OVER(PARTITION BY urgency ORDER BY due,contribution_id,version) AS position
    FROM retests
  ) SELECT r.contribution_id AS contributionId,r.version,v.title AS untrustedTitle,
      r.tested_at AS lastPlatformTestAt,r.due,r.urgency,r.position
    FROM ranked r JOIN contribution_versions v USING(contribution_id,version)
    WHERE r.position>?2 AND r.position<=?3 ORDER BY r.urgency,r.position`,
    )
    .bind(now.toISOString(), offset, offset + PAGE + 1)
    .all<{
      contributionId: string;
      version: number;
      untrustedTitle: string;
      lastPlatformTestAt: string;
      due: number | null;
      urgency: "overdue" | "dueSoon";
      position: number;
    }>();
  const items = (group: "overdue" | "dueSoon") =>
    rows.results
      .filter((r) => r.urgency === group && r.position <= offset + PAGE)
      .map((r) => ({
        contributionId: r.contributionId,
        version: r.version,
        untrustedTitle: r.untrustedTitle,
        lastPlatformTestAt: r.lastPlatformTestAt,
        reviewDueAt: r.due === null ? null : new Date(r.due).toISOString(),
      }));
  return {
    windowDays: REVIEW_WARNING_DAYS,
    overdue: items("overdue"),
    dueSoon: items("dueSoon"),
    nextOffset: rows.results.some((r) => r.position > offset + PAGE) ? offset + PAGE : null,
  };
}
