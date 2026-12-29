import { expect, it } from "vitest";
import { observeMcp } from "../src/registry/mcp-activity";
import { handleX402McpHttp } from "../src/mcp/x402";
import { classifyGap } from "../src/registry/search-gaps";
import { demandWrite } from "../src/registry/demand";
import { tokenizeQuery } from "../src/registry/search";

// Offline regression benchmark. Exercise the real HTTP adapter and SDK.
// Stand-ins for counters and search keep this independent of live data.
async function call(args: unknown, mode = "default") {
  const writes: unknown[][] = [];
  const db = {
    prepare() {
      return {
        bind(...row: unknown[]) {
          return {
            run: async () => {
              writes.push(row);
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  const req = new Request("https://example.org/mcp/x402", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: mode === "badAccept" ? "application/json" : "application/json, text/event-stream",
      ...(mode === "marked" ? { "X-Agent-Commons-Test": "1" } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: mode === "notification" ? undefined : 0,
      method: "tools/call",
      params: { name: "commons.search", arguments: args },
    }),
  });
  const queries: string[] = [];
  const response = await observeMcp(req, "public", { DB: db }, undefined, (activity) =>
    handleX402McpHttp(
      req,
      { MCP_HTTP: "on", MCP_ALLOWED_HOSTNAMES: "example.org" },
      {
        activity,
        x402: "on",
        limit: async () => null,
        initialized: async () => {},
        paidGet: async () => {
          throw Error("No paid tool in this fixture");
        },
        search:
          mode === "disabled"
            ? undefined
            : async (q) => {
                queries.push(q);
                if (mode === "throw") throw Error("private-fixture");
                if (!tokenizeQuery(q).ok)
                  return Response.json({ error: { code: "invalid_query" } }, { status: 400 });
                return Response.json({ results: mode === "empty" ? [] : [{ version: 1 }] });
              },
      },
    ),
  );
  const body = await response.text();
  const outcomes = writes.map((r) => r.slice(2).join("/")).sort();
  expect(JSON.stringify(writes)).not.toContain("private-fixture");
  return { body, queries, outcomes, status: response.status };
}

const query = "private-fixture";
it.each([
  ["canonical", { query }, "default", "success", 1],
  ["REST alias", { q: query }, "default", "success", 1],
  ["matching aliases", { q: query, query }, "default", "success", 1],
  ["conflicting aliases", { q: "second", query }, "default", "invalidArguments", 0],
  ["missing", {}, "default", "missingArgument", 0],
  ["no arguments", undefined, "default", "missingArgument", 0],
  ["type", { query: 42 }, "default", "invalidArguments", 0],
  ["unsupported attribution", { query, source: "other" }, "default", "unsupportedValue", 0],
  ["no request ID", { query }, "notification", "missingId", 0],
  ["disabled tool", { query }, "disabled", "toolDisabled", 0],
  ["empty answer", { query }, "empty", "empty", 1],
  ["blank input", { query: " " }, "default", "invalid", 1],
  ["handler threw", { query }, "throw", "internalError", 1],
] as const)("accounts for %s exactly once", async (_, args, mode, outcome, n) => {
  const r = await call(args, mode);
  expect(r.outcomes).toEqual(["search/request", "search/" + outcome].sort());
  expect(r.queries).toHaveLength(n);
  if (outcome === "success") expect(r.queries).toEqual([query]);
  if (["missingArgument", "invalidArguments"].includes(outcome))
    expect(r.body).toContain("MCP 404 session");
  if (outcome === "unsupportedValue") expect(r.body).toContain("Omit source");
  expect(r.body).not.toContain("private-fixture");
});
it("keeps marked tests out and transport failures separate", async () => {
  expect((await call({ query }, "marked")).outcomes).toEqual([]);
  expect(await call({ q: query }, "badAccept")).toMatchObject({
    queries: [],
    outcomes: ["transport/headers"],
    status: 406,
  });
});

it.each([
  ["HTTP 429 Retry-After", "http", "rateLimit"],
  ["ｍｃｐ_session_not_found", "mcp", "session"],
  ["MCP 404 session", "mcp", "session"],
  ["x402 PAYMENT-REQUIRED encoding", "x402", "encoding"],
  ["GitHub Actions 403", "ci", "permission"],
  ["Docker build failure", "containers", "deployment"],
  ["Git permission denied", "git", "permission"],
  ["npm ci dependency conflict", "node", "dependency"],
  ["ERR_PNPM_OUTDATED_LOCKFILE", "node", "dependency"],
  ["UND_ERR_HEADERS_TIMEOUT", "node", "timeout"],
  ["ModuleNotFoundError", "python", "dependency"],
  ["Pydantic V2 migration", "python", "migration"],
  ["SQLAlchemy MissingGreenlet", "python", "exception"],
  ["CORS preflight", "browser", "cors"],
  ["fetch failed ECONNRESET", "network", "connection"],
  ["OAuth invalid token", "auth", "permission"],
  ["Cloudflare D1 too many SQL variables", "cloudflare", "queryLimit"],
  ["PostgreSQL connection timeout", "database", "timeout"],
  ["SQLITE_BUSY", "database", "other"],
  ["Gradle build failure", "tooling", "deployment"],
  ["NullPointerException", "runtime", "exception"],
  ["httpbin gzip", "http", "encoding"],
  ["unclassified", "other", "other"],
] as const)("classifies %s without retaining the query", (input, topic, problem) => {
  const query = input + " private-fixture";
  expect(classifyGap(query)).toEqual({ topic, problem });
  const db = { prepare: () => ({ bind: (...args: unknown[]) => args }) } as unknown as D1Database;
  expect(demandWrite(db, "2027-01-01", { event: "weak", query, channel: "mcp" }, false)).toEqual([
    "2027-01-01",
    "weak",
    "mcp",
    topic,
    problem,
    0,
  ]);
});
