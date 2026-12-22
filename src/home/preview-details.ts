import type { BoardRecord } from "./board";

/** Count structure in D1 for the exact listing. Never read the paid R2 object. */
export async function previewDetails(db: D1Database, record: BoardRecord) {
  const row = await db
    .prepare(
      `SELECT v.payload_bytes AS bytes,
    (SELECT COUNT(*) FROM knowledge_sources WHERE contribution_id=?1 AND version=?2) AS sources,
    (SELECT COUNT(*) FROM knowledge_facts WHERE contribution_id=?1 AND version=?2) AS facts,
    json_array_length(e.steps_json) AS steps, json_array_length(e.success_checks_json) AS checks,
    t.source_checked_at AS checked
    FROM contribution_versions v JOIN version_quality_states q USING(contribution_id, version)
    LEFT JOIN execution_versions e USING(contribution_id,version)
    LEFT JOIN version_trust t USING(contribution_id,version)
    WHERE v.contribution_id=?1 AND v.version=?2 AND q.state='listed_unverified'`,
    )
    .bind(record.contributionId, record.version)
    .first<{
      bytes: number;
      sources: number;
      facts: number;
      steps: number | null;
      checks: number | null;
      checked: string | null;
    }>();
  if (!row) return null;
  return {
    status: record.status,
    payloadBytes: row.bytes,
    estimatedReadTokens: Math.ceil(row.bytes / 4),
    ...(record.family === "knowledge"
      ? { sourceCount: row.sources, factCount: row.facts, lastSourceChecked: row.checked }
      : {
          stepCount: row.steps,
          successCheckCount: row.checks,
          platformTestedAt: record.platformTestedAt,
        }),
  };
}

export type PreviewDetails = NonNullable<Awaited<ReturnType<typeof previewDetails>>>;

function countLabel(count: number | null, label: string) {
  return count === null ? "" : `${count} ${label}${count === 1 ? "" : "s"}`;
}

export function scope(details: PreviewDetails) {
  return "sourceCount" in details
    ? `${countLabel(details.factCount, "fact")} · ${countLabel(details.sourceCount, "source reference")}`
    : `${countLabel(details.stepCount, "step")} · ${countLabel(details.successCheckCount, "success check")}`;
}
