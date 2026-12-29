// Order specific technologies before generic protocol words. Only the two
// fixed labels leave this module. Keep the allow-lists in sync with 0039.
type Rules = readonly (readonly [string, RegExp])[];
const technologies = [
  ["x402", /\b(x402|usdc|payment[ .]required)\b/],
  ["mcp", /\b(mcp|codex|claude|model context protocol|gemini cli|copilot)\b/],
  ["ci", /\b(github actions|gitlab ci|actions|workflow|runner|jenkins|circleci)\b/],
  ["cloudflare", /\b(cloudflare|wrangler|d1|workers)\b/],
  [
    "python",
    /\b(python[23]?|pip|sqlalchemy|pydantic|pypi|pytest|venv|modulenotfounderror|missinggreenlet|importerror)\b/,
  ],
  [
    "node",
    /\b(node|nodejs|npm|pnpm|yarn|bun|typescript|undici|und err|npx|esm|rollup|vite|webpack|eslint|prettier)\b/,
  ],
  ["ci", /\bci\b/],
  ["containers", /\b(docker|kubernetes|kubectl|k8s|containerd|helm)\b/],
  ["git", /\b(git|github|gitlab|ssh|rebase)\b/],
  ["database", /\b(sqlite|postgres|postgresql|mysql|database|sql|redis|prisma|mongodb|supabase)\b/],
  ["browser", /\b(browser|cors|preflight|chromium|playwright|samesite)\b/],
  ["auth", /\b(oauth2?|jwt|bearer|authentication|unauthorized|forbidden|401|403)\b/],
  ["network", /\b(dns|tls|ssl|certificate|econnreset|econnrefused|etimedout|enotfound|tcp)\b/],
  [
    "http",
    /\b(https?|httpbin|gzip|fetch|url|header|retry[ .]after|rate limit|429|404|500|502|503|504)\b/,
  ],
  [
    "runtime",
    /\b(java|golang|rust|ruby|php|javascript|dotnet|typeerror|referenceerror|nullpointerexception)\b/,
  ],
  ["tooling", /\b(cargo|gradle|maven|cmake|terraform|build|deploy|deployment)\b/],
] as const satisfies Rules;
const problems = [
  ["session", /\b(session|initialized|initialize|handshake)\b/],
  ["cors", /\b(cors|preflight|cross[ .]origin)\b/],
  ["rateLimit", /\b(429|rate limit(ed|s|ing)?|retry[ .]after|too many requests)\b/],
  ["queryLimit", /\b(too many sql variables|bound parameters|parameter limit|query limit)\b/],
  [
    "permission",
    /\b(401|403|unauthorized|forbidden|auth|authentication|permission|permissions|eacces|access denied|invalid token)\b/,
  ],
  ["timeout", /\b(timeout|timed out|etimedout|504)\b/],
  ["connection", /\b(econnreset|econnrefused|enotfound|dns|certificate|tls|connection|connect)\b/],
  [
    "migration",
    /\b(migrat(e|ion|ing)|upgrade|deprecated|breaking|incompatible|version mismatch)\b/,
  ],
  [
    "dependency",
    /\b(module not found|cannot find module|modulenotfounderror|importerror|lockfile|dependencies|dependency|eresolve|no module named|peer dep)\b/,
  ],
  ["encoding", /\b(encoding|decoding|decode|encode|gzip|base64|decompression|utf[ .]?8)\b/],
  ["deployment", /\b(build|deploy|deployment|publish|pipeline|workflow)\b/],
  [
    "exception",
    /\b(exception|missinggreenlet|typeerror|referenceerror|nullpointerexception|traceback|panic)\b/,
  ],
  ["httpStatus", /\b[45][0-9]{2}\b/],
] as const satisfies Rules;

export function classifyGap(query: string) {
  const text = query.normalize("NFKC").toLowerCase().replace(/[_-]+/g, " ");
  return {
    topic: technologies.find(([, pattern]) => pattern.test(text))?.[0] ?? "other",
    problem: problems.find(([, pattern]) => pattern.test(text))?.[0] ?? "other",
  };
}

export async function gapBreakdown(db: D1Database, start: string, end = "9999-12-31") {
  // Separate legacy gaps from known causes. Show recurrence, never sample queries.
  const rows = await db
    .prepare(
      `SELECT channel, topic, problem,
      SUM(IIF(event='weak',0,count)) AS empty, SUM(IIF(event='weak',count,0)) AS weak,
      COUNT(DISTINCT day) AS days
    FROM search_gaps WHERE day>=? AND day<? AND test=0 AND problem<>'legacy'
    GROUP BY channel,topic,problem ORDER BY empty DESC, weak DESC, days DESC, channel,topic,problem LIMIT 11`,
    )
    .bind(start, end)
    .all<{
      channel: string;
      topic: string;
      problem: string;
      empty: number;
      weak: number;
      days: number;
    }>();
  return { groups: rows.results.slice(0, 10), truncated: rows.results.length > 10 };
}
