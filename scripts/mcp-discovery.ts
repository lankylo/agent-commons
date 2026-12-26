/** Offline lexical comparison. No Worker, network, agent, wallet or customer data. */
import { DatabaseSync } from "node:sqlite";
import { PUBLIC_SEARCH_TOOL, PUBLIC_GET_TOOL } from "../src/mcp/public-tools";

const probes = [
  "MCP 404 session",
  "MCP troubleshooting",
  "CI failure",
  "dependency migration",
  "HTTP test recipe",
  "debug build",
  "software errors",
  "x402 header",
  "pnpm outdated lockfile",
  "MCP transport error",
  "npm ci rollup",
  "GitHub Actions 403",
  "Cloudflare D1 SQL variables",
  "Node timeout",
  "Python MissingGreenlet",
  "MCP not acceptable",
  "runtime exception",
  "API rate limit",
].map((query) => ({ query, target: "commons.search" }));
probes.push(
  { query: "quote record version", target: "commons.get" },
  { query: "retrieve diagnostic recipe", target: "commons.get" },
  { query: "x402 payment budget", target: "commons.get" },
);

// Keep this small synthetic comparison set stable across metadata revisions.
const alternatives = [
  "ci.logs Find the failed step in a CI build and download logs.",
  "ci.retry Retry a job after a workflow failure.",
  "git.actions List GitHub Actions runs by repository or status.",
  "git.diff Review an upgrade or migration pull request.",
  "pkg.audit Audit npm and pnpm dependencies for outdated versions.",
  "pkg.install Install packages from a lockfile and resolve dependency conflicts.",
  "pkg.registry Look up npm registry releases including Rollup.",
  "docs.http Search software documentation for HTTP response codes.",
  "docs.python Search Python documentation and exception types.",
  "docs.node Look up Node runtime APIs and timeout defaults.",
  "docs.cloud Find Cloudflare D1 SQL limits.",
  "debug.trace Inspect a runtime exception or error stack.",
  "debug.session Attach a debugger to a running session.",
  "mcp.list List available MCP servers and their tools.",
  "mcp.inspect Inspect MCP transport headers and connection errors.",
  "http.send Send a test HTTP request and return the response headers.",
  "api.usage Check API usage, quotas and rate limits.",
  "billing.estimate Estimate a payment and check the spending budget.",
  "payments.quote Quote an x402 resource for a wallet.",
  "records.get Retrieve a record by ID and version.",
];

function ranks(includeTitles: boolean) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE VIRTUAL TABLE tools USING fts5(name UNINDEXED, text, tokenize='porter unicode61')",
    );
    const add = db.prepare("INSERT INTO tools(name,text) VALUES (?,?)");
    for (const text of alternatives) add.run(text.split(" ")[0], text);
    for (const tool of [PUBLIC_SEARCH_TOOL, PUBLIC_GET_TOOL]) {
      add.run(
        tool.name,
        [tool.name, "Agent Commons", includeTitles ? tool.title : "", tool.description].join(" "),
      );
    }
    const find = db.prepare("SELECT name FROM tools WHERE tools MATCH ? ORDER BY rank, name");
    return probes.map(({ query, target }) => {
      const terms = query
        .split(" ")
        .map((word) => '"' + word.replaceAll('"', '""') + '"')
        .join(" OR ");
      const index = find.all(terms).findIndex((row) => row.name === target);
      return index < 0 ? null : index + 1;
    });
  } finally {
    db.close();
  }
}

const without = ranks(false);
const withTitles = ranks(true);
const rows = probes.map((probe, i) => ({
  ...probe,
  withoutTitle: without[i],
  withTitle: withTitles[i],
}));
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(rows));
} else {
  console.log(
    "Offline SQLite BM25 ranks against synthetic tools. Lower is better. A dash means no match.",
  );
  console.table(
    rows.map((row) => ({
      ...row,
      withoutTitle: row.withoutTitle ?? "-",
      withTitle: row.withTitle ?? "-",
    })),
  );
  const topFive = (values: (number | null)[]) => values.filter((n) => n !== null && n <= 5).length;
  console.log(
    `Top five without titles ${topFive(without)}/${rows.length}, with titles ${topFive(withTitles)}/${rows.length}.`,
  );
  console.log("These ranks do not predict directory placement, agent decisions or purchases.");
}
