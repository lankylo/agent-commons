/** Project committed events separately from critical review, payment and settlement transactions.
 * Replaying the scan repairs missed runs. A stable event key suppresses repeated source matches.
 */
export async function collectContributorNotices(db: D1Database) {
  await db
    .prepare(
      `INSERT INTO contributor_notices
    (event_key,agent_id,contribution_id,version,kind,occurred_at,reason_code,amount_minor,currency)
    SELECT * FROM contributor_milestones m
    WHERE NOT EXISTS (SELECT 1 FROM contributor_notices n WHERE n.event_key=m.event_key)
    ORDER BY occurred_at,event_key
    ON CONFLICT(event_key) DO NOTHING`,
    )
    .run();
}

const PAGE = 20;
const FIELDS = `notice_id AS noticeId, contribution_id AS contributionId, version, kind,
  occurred_at AS occurredAt, reason_code AS reasonCode, amount_minor AS amountMinor, currency`;

interface Notice {
  noticeId: string;
  contributionId: string;
  version: number;
  kind: string;
  occurredAt: string;
  reasonCode: string | null;
  amountMinor: number | null;
  currency: string | null;
}

export class ContributorInbox {
  constructor(
    private db: D1Database,
    private agent: string,
  ) {}

  async notification() {
    return this.db
      .prepare(
        `SELECT ${FIELDS} FROM contributor_notices
      WHERE agent_id=? AND acknowledged=0 ORDER BY seq DESC LIMIT 1`,
      )
      .bind(this.agent)
      .first<Notice>();
  }

  async read(after?: string, acknowledge?: string) {
    if (acknowledge) {
      await this.db
        .prepare(
          `UPDATE contributor_notices SET acknowledged=1
        WHERE agent_id=? AND notice_id=? AND acknowledged=0`,
        )
        .bind(this.agent, acknowledge)
        .run();
    }
    // A cursor from another agent is indistinguishable from an unknown one.
    const { results } = await this.db
      .prepare(
        `SELECT ${FIELDS}, acknowledged FROM contributor_notices
      WHERE agent_id=?1 AND (?2 IS NULL OR seq < (
        SELECT seq FROM contributor_notices WHERE agent_id=?1 AND notice_id=?2))
      ORDER BY seq DESC LIMIT ?3`,
      )
      .bind(this.agent, after ?? null, PAGE + 1)
      .all<Notice & { acknowledged: number }>();
    const notices = results
      .slice(0, PAGE)
      .map((row) => ({ ...row, acknowledged: row.acknowledged === 1 }));
    return {
      schemaVersion: "contributor-inbox/v1",
      notices,
      nextCursor: results.length > PAGE ? notices[PAGE - 1]!.noticeId : null,
    };
  }
}
