import { classifyGap, gapBreakdown } from "./search-gaps";
import { X402_SAMPLE_TARGET } from "../payments/x402";

export const TEST_HEADER = "X-Agent-Commons-Test";
type Observation =
  | { event: "empty" | "weak"; query: string; channel: "mcp" | "rest" }
  | { event: "enrolledEmpty"; query: string }
  | {
      event: "html" | "markdown" | "json" | "quote";
      record: { contributionId: string; version: number };
    };

export function demandWrite(db: D1Database, day: string, item: Observation, test: boolean) {
  if ("query" in item) {
    const { topic, problem } = classifyGap(item.query);
    return db
      .prepare(
        `INSERT INTO search_gap_counts(day,event,channel,topic,problem,test,count)
      VALUES (?,?,?,?,?,?,1) ON CONFLICT(day,event,channel,topic,problem,test)
      DO UPDATE SET count=count+1`,
      )
      .bind(
        day,
        item.event,
        item.event === "enrolledEmpty" ? "enrolled" : item.channel,
        topic,
        problem,
        test ? 1 : 0,
      );
  }
  const record = item.record;
  return db
    .prepare(
      `INSERT INTO demand_daily_counts(day,event,topic,record_id,version,test,count)
        VALUES (?,?,?,?,?,?,1) ON CONFLICT(day,event,topic,record_id,version,test)
        DO UPDATE SET count=count+1`,
    )
    .bind(day, item.event, "", record.contributionId, record.version, test ? 1 : 0);
}

export async function observe(
  env: { DB?: D1Database; NOW?: () => Date },
  request: Request,
  item: Observation,
) {
  if (!env.DB) return;
  try {
    const day = (env.NOW?.() ?? new Date()).toISOString().slice(0, 10);
    await demandWrite(env.DB, day, item, request.headers.get(TEST_HEADER) === "1").run();
  } catch {
    // Optional counters never determine availability or the payment response.
  }
}

export function testWallets(value: unknown): string[] | null {
  if (value === undefined || value === "") return [];
  if (typeof value !== "string") return null;
  const addresses = value.split(",").map((v) => v.trim().toLowerCase());
  if (addresses.length > 20 || addresses.some((v) => !/^0x[a-f0-9]{40}$/.test(v))) return null;
  return [...new Set(addresses)];
}

// Filter only the reviewer report. Do not change entitlements, accounting or raw usage.
const EXCLUSIONS = `internal AS (
 SELECT operator_id FROM wallet_accounts WHERE address IN (SELECT value FROM json_each(?1))
)`;
const SALES = `WITH ${EXCLUSIONS}, sales AS (
 SELECT p.*, i.operator_id IS NOT NULL AS internal_sale
 FROM purchase_entitlements p LEFT JOIN internal i USING(operator_id)
 WHERE p.granted_at>=?2 AND NOT EXISTS (
   SELECT 1 FROM entitlement_revocations e WHERE e.purchase_entry_id=p.purchase_entry_id)
)`;

export async function demandReport(db: D1Database, now: Date, sinceDay: string, wallets: string[]) {
  const excluded = JSON.stringify(wallets);
  const start = sinceDay + "T00:00:00.000Z";
  const topics = await db
    .prepare(
      `SELECT topic, SUM(IIF(event='empty',count,0)) AS empty,
    SUM(IIF(event='weak',count,0)) AS weak, SUM(IIF(event='enrolledEmpty',count,0)) AS enrolledEmpty
    FROM search_gaps WHERE day>=? AND test=0
    GROUP BY topic ORDER BY SUM(count) DESC, topic`,
    )
    .bind(sinceDay)
    .all();
  const records = await db
    .prepare(
      `${SALES}, activity AS (
    SELECT record_id AS contribution_id, version, event, count AS n FROM demand_daily_counts
    WHERE day>=?3 AND test=0 AND record_id<>''
    UNION ALL SELECT contribution_id,version,'purchase',1 FROM sales WHERE internal_sale=0
  )
  SELECT v.title,a.version,
    SUM(IIF(event='html',n,0)) AS html, SUM(IIF(event='markdown',n,0)) AS markdown,
    SUM(IIF(event='json',n,0)) AS json, SUM(IIF(event='quote',n,0)) AS quotes,
    SUM(IIF(event='purchase',n,0)) AS purchases
  FROM activity a JOIN contribution_versions v USING(contribution_id,version)
  JOIN version_quality_states s USING(contribution_id,version)
  WHERE s.state='listed_unverified'
  GROUP BY a.contribution_id,a.version ORDER BY purchases DESC,quotes DESC,SUM(n) DESC,a.contribution_id,a.version LIMIT 50`,
    )
    .bind(excluded, start, sinceDay)
    .all();
  const commercial = await db
    .prepare(
      `${SALES}
    SELECT COUNT(*) FILTER(WHERE internal_sale=1) AS excludedPurchases,
      COUNT(*) FILTER(WHERE internal_sale=0) AS purchases,
      COUNT(DISTINCT operator_id) FILTER(WHERE internal_sale=0) AS buyers,
      COUNT(*) FILTER(WHERE internal_sale=0 AND contribution_id=?3 AND version=?4) AS samplePurchases,
      COUNT(*) FILTER(WHERE internal_sale=0 AND EXISTS (
        SELECT 1 FROM needs_reports r JOIN needs_fulfilments f ON f.report_id=r.id
        WHERE r.operator_id=sales.operator_id AND r.expires_at>?5 AND f.linked_at<sales.granted_at
          AND f.contribution_id=sales.contribution_id AND f.version=sales.version
      )) AS purchasesAfterFulfilment
    FROM sales`,
    )
    .bind(
      excluded,
      start,
      X402_SAMPLE_TARGET.contributionId,
      X402_SAMPLE_TARGET.version,
      now.toISOString(),
    )
    .first();
  const currentNotices = await db
    .prepare(
      `WITH ${EXCLUSIONS}
    SELECT COUNT(*) AS recipients,
      COUNT(*) FILTER(WHERE a.surfaced_link=f.link_id) AS includedInResponse,
      COUNT(*) FILTER(WHERE a.acknowledged_link=f.link_id) AS acknowledged
    FROM needs_fulfilments f JOIN needs_reports r ON r.id=f.report_id
    JOIN needs_recipients a ON a.report_id=r.id
    JOIN version_quality_states s ON s.contribution_id=f.contribution_id AND s.version=f.version
    WHERE s.state='listed_unverified' AND r.expires_at>?2 AND r.operator_id NOT IN (SELECT operator_id FROM internal)`,
    )
    .bind(excluded, now.toISOString())
    .first();
  const markedTests = await db
    .prepare(
      "SELECT (SELECT COALESCE(SUM(count),0) FROM demand_daily_counts WHERE day>=?1 AND test=1) + (SELECT COALESCE(SUM(count),0) FROM search_gap_counts WHERE day>=?1 AND test=1) AS n",
    )
    .bind(sinceDay)
    .first<number>("n");
  return {
    sinceDay,
    walletFilterEnabled: wallets.length > 0,
    markedTests,
    searchGaps: topics.results,
    gapBreakdown: await gapBreakdown(db, sinceDay),
    topRecords: records.results,
    commercial,
    currentNotices,
    note: "Counts include automated traffic. Weak means at most half the public query groups matched. Notices cover current live links. Inclusion does not confirm receipt. Later purchases do not establish attribution.",
  };
}
