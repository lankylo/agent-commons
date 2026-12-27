import { mcpActivitySummary } from "./mcp-activity";
import { demandWrite } from "./demand";

/** Only fixed event names and already-public matches cross the reporting boundary. */
type Event =
  | "restSearch"
  | "mcpSearch"
  | "sampleQuote"
  | "recordQuote"
  | "publicInit"
  | "enrolledInit"
  | "enrolledTool"
  | "publicGet"
  | "searchCrawler"
  | "searchReferral";

interface CounterEnv {
  readonly DB?: D1Database;
  readonly NOW?: () => Date;
}

function discoveryIncrement(db: D1Database) {
  return db.prepare(`INSERT INTO discovery_daily_counts
      (day, event, record_id, version, count) VALUES (?, ?, ?, ?, 1)
      ON CONFLICT (day, event, record_id, version) DO UPDATE SET count = count + 1`);
}

function marked(db: D1Database, day: string, event: Event | "zeroResults") {
  return db
    .prepare(
      `INSERT INTO manager_marked_counts(day,event,count) VALUES (?,?,1)
    ON CONFLICT(day,event) DO UPDATE SET count=count+1`,
    )
    .bind(day, event);
}

/** One best-effort batch, on the same UTC day even across midnight. Only
 * explicit requests contribute a record key or skill quote. */
export async function countQuote(
  db: D1Database,
  now: Date,
  target: { contributionId: string; version: number } | null,
  test: boolean,
  skill: boolean,
): Promise<void> {
  try {
    const day = now.toISOString().slice(0, 10);
    const writes = [
      discoveryIncrement(db).bind(day, target ? "recordQuote" : "sampleQuote", "", 0),
    ];
    if (test) writes.push(marked(db, day, target ? "recordQuote" : "sampleQuote"));
    if (target) {
      writes.push(demandWrite(db, day, { event: "quote", record: target }, test));
      if (skill) writes.push(skillWrite(db, day, "quotes"));
    }
    await db.batch(writes);
  } catch {
    // Do not retry ambiguous writes or let analytics affect a price or settlement.
  }
}

export async function countDiscovery(
  env: CounterEnv,
  event: Event,
  results?: readonly { contributionId: string; version: number }[],
  test = false,
): Promise<void> {
  const db = env.DB;
  if (!db) return;
  try {
    const day = (env.NOW?.() ?? new Date()).toISOString().slice(0, 10);
    const increment = discoveryIncrement(db);
    const writes = [increment.bind(day, event, "", 0)];
    if (results?.length === 0) writes.push(increment.bind(day, "zeroResults", "", 0));
    if (test && event !== "searchCrawler" && event !== "searchReferral") {
      writes.push(marked(db, day, event));
      if (results?.length === 0) writes.push(marked(db, day, "zeroResults"));
    }
    for (const match of results ?? []) {
      writes.push(increment.bind(day, "match", match.contributionId, match.version));
    }
    await db.batch(writes);
  } catch {
    // Analytics must never interrupt lookup, payment or delivery.
  }
}

/** Self-reported crawler and referral hints. Never persist headers or URLs. */
export function catalogSource(request: Request) {
  if (
    /\b(?:Googlebot|Bingbot|DuckDuckBot|OAI-SearchBot|Applebot)\b/i.test(
      request.headers.get("User-Agent") ?? "",
    )
  ) {
    return "searchCrawler";
  }
  const referrer = request.headers.get("Referer");
  if (!referrer) return;
  try {
    const host = new URL(referrer).hostname;
    if (
      /(^|\.)(google\.com|google\.co\.za|bing\.com|duckduckgo\.com|search\.yahoo\.com|search\.brave\.com)$/.test(
        host,
      )
    ) {
      return "searchReferral";
    }
  } catch {
    // Ignore malformed referrers.
  }
}

export async function discoverySummary(db: D1Database, sinceDay: string, untilDay = "9999-12-31") {
  const rows = await db
    .prepare(
      `SELECT event, SUM(count) AS total FROM discovery_daily_counts
    WHERE day >= ? AND day < ? AND event <> 'match' GROUP BY event`,
    )
    .bind(sinceDay, untilDay)
    .all<{ event: Event | "zeroResults"; total: number }>();
  const counts = new Map(rows.results.map((row) => [row.event, row.total]));
  const rest = counts.get("restSearch") ?? 0;
  const mcp = counts.get("mcpSearch") ?? 0;
  const enrolled = counts.get("enrolledTool") ?? 0;
  const paidReads = counts.get("publicGet") ?? 0;

  // A repeat buyer has an earlier entitlement, including one before the reporting period.
  const purchases = await db
    .prepare(
      `SELECT COUNT(*) AS purchases, COUNT(DISTINCT operator_id) AS buyers,
      COUNT(DISTINCT CASE WHEN EXISTS (
        SELECT 1 FROM purchase_entitlements prior
        WHERE prior.operator_id = p.operator_id AND prior.purchase_entry_id <> p.purchase_entry_id
          AND prior.granted_at <= p.granted_at
      ) THEN operator_id END) AS repeatBuyers
    FROM purchase_entitlements p WHERE granted_at >= ? AND granted_at < ?`,
    )
    .bind(sinceDay + "T00:00:00", untilDay + "T00:00:00")
    .first<{ purchases: number; buyers: number; repeatBuyers: number }>();
  return {
    sinceDay,
    publicSearches: { total: rest + mcp, rest, mcp, zeroResults: counts.get("zeroResults") ?? 0 },
    mcp: {
      activation: await mcpActivitySummary(db, sinceDay, untilDay).catch(() => null),
      publicInitializations: counts.get("publicInit") ?? 0,
      enrolledInitializations: counts.get("enrolledInit") ?? 0,
      successfulTools: enrolled + mcp + paidReads,
      enrolledTools: enrolled,
      publicGets: paidReads,
    },
    quotes: { sample: counts.get("sampleQuote") ?? 0, record: counts.get("recordQuote") ?? 0 },
    catalog: {
      searchCrawlers: counts.get("searchCrawler") ?? 0,
      searchReferrals: counts.get("searchReferral") ?? 0,
    },
    purchases: purchases?.purchases ?? 0,
    buyers: purchases?.buyers ?? 0,
    repeatBuyers: purchases?.repeatBuyers ?? 0,
  };
}

export async function discoveryReport(db: D1Database, now: Date, days: number) {
  const sinceDay = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const summary = await discoverySummary(db, sinceDay);
  const top = await db
    .prepare(
      `SELECT v.title, d.version, SUM(d.count) AS appearances
    FROM discovery_daily_counts d
    JOIN contribution_versions v ON v.contribution_id = d.record_id AND v.version = d.version
    JOIN version_quality_states s ON s.contribution_id = d.record_id AND s.version = d.version
    WHERE d.day >= ? AND d.event = 'match' AND s.state = 'listed_unverified'
    GROUP BY d.record_id, d.version ORDER BY appearances DESC, d.record_id, d.version LIMIT 5`,
    )
    .bind(sinceDay)
    .all<{ title: string; version: number; appearances: number }>();
  return { ...summary, skill: await skillSummary(db, sinceDay), topMatches: top.results };
}

type SkillEvent = "downloads" | "searches" | "previews" | "quotes" | "purchases";

export const SKILL_HEADER = "X-Agent-Commons-Source";

export function skillSource(params: URLSearchParams): boolean {
  const sources = params.getAll("source");
  return sources.length === 1 && sources[0] === "skill";
}

function skillWrite(db: D1Database, day: string, event: SkillEvent) {
  return db
    .prepare(
      `INSERT INTO skill_daily_counts (day, event, count) VALUES (?, ?, 1)
      ON CONFLICT (day, event) DO UPDATE SET count = count + 1`,
    )
    .bind(day, event);
}

export async function countSkill(env: CounterEnv, event: SkillEvent): Promise<void> {
  if (!env.DB) return;
  try {
    const day = (env.NOW?.() ?? new Date()).toISOString().slice(0, 10);
    await skillWrite(env.DB, day, event).run();
  } catch {
    // A missing migration or failed write must not block delivery or settlement.
  }
}

async function skillSummary(db: D1Database, sinceDay: string) {
  const rows = await db
    .prepare(
      `SELECT event, SUM(count) AS total FROM skill_daily_counts
    WHERE day >= ? GROUP BY event`,
    )
    .bind(sinceDay)
    .all<{ event: SkillEvent; total: number }>();
  const counts = new Map(rows.results.map(({ event, total }) => [event, total]));
  return {
    downloads: counts.get("downloads") ?? 0,
    searches: counts.get("searches") ?? 0,
    previews: counts.get("previews") ?? 0,
    quotes: counts.get("quotes") ?? 0,
    purchases: counts.get("purchases") ?? 0,
  };
}
