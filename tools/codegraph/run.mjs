// Optional Codespaces trial. Keep this package out of the Worker dependency tree.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(here, "../..");
const bin = join(here, "node_modules/.bin/codegraph");
const [command, ...args] = process.argv.slice(2);
const queries = [
  "status",
  "sync",
  "query",
  "callers",
  "callees",
  "impact",
  "affected",
  "explore",
  "node",
  "files",
];

// Don't pass Codespaces secrets, cloud credentials or npm tokens to the indexer.
const env = {
  HOME: process.env.HOME,
  PATH: process.env.PATH,
  CODEGRAPH_TELEMETRY: "0",
  CODEGRAPH_NO_DOWNLOAD: "1",
  CODEGRAPH_NO_UPDATE_CHECK: "1",
  CODEGRAPH_NO_DAEMON: "1",
  NO_COLOR: "1",
};

function run(program, argv, capture = false) {
  const result = spawnSync(program, argv, {
    cwd: root,
    env,
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout;
}

if (command === "setup") {
  run("npm", [
    "ci",
    "--prefix",
    here,
    "--include=optional",
    "--ignore-scripts",
    "--no-fund",
    "--no-audit",
  ]);
  run(bin, ["init", "--yes", "--local-only"]);
  run(bin, ["sync", "--quiet"]);
  run(bin, ["status", "--strict"]);
} else if (!existsSync(bin) || !existsSync(join(root, ".codegraph/codegraph.db"))) {
  console.error("Run npm run graph -- setup in the public agent-commons checkout first.");
  process.exit(1);
} else if (command === "trial") {
  run(bin, ["sync", "--quiet"]);
  run(bin, ["status", "--strict"]);
  // Compare the same caller lookup in two representations, without printing source.
  const plain = run(
    "git",
    ["grep", "--no-color", "-n", "-p", "-F", "agentReply(", "--", "src/index.ts"],
    true,
  );
  const callers = run(bin, ["callers", "agentReply"], true);
  const graph = JSON.parse(run(bin, ["callers", "agentReply", "--json"], true));
  const lines = [...plain.matchAll(/^src\/index\.ts:(\d+):.*await agentReply\(/gm)].map((m) =>
    Number(m[1]),
  );
  const hits = graph.callers.flatMap((c) => c.lines).sort((a, b) => a - b);
  if (
    !lines.length ||
    graph.callers.some((c) => c.filePath !== "src/index.ts") ||
    graph.truncated ||
    graph.ambiguous ||
    JSON.stringify(lines) !== JSON.stringify(hits)
  ) {
    console.error("The agentReply call sites disagree. Check the source and graph freshness.");
    process.exit(1);
  }
  console.log(callers.trim());
  console.log(
    `Matched ${lines.length} direct call sites. Git grep returned ${Buffer.byteLength(plain)} bytes with function context. CodeGraph callers returned ${Buffer.byteLength(callers)} bytes.`,
  );
  run(bin, ["impact", "PAID_PRICE_LIST", "--depth", "1"]);
} else if (command === "mcp") {
  run(bin, ["serve", "--mcp", "--path", root, "--no-telemetry", "--no-watch"]);
} else if (
  queries.includes(command) &&
  !args.some((arg) => arg.startsWith("-p") || arg.startsWith("--path"))
) {
  run(bin, [command, ...args]);
} else {
  console.error("Choose setup, trial, mcp or a local command from " + queries.join(", "));
  process.exit(2);
}
