import { expect, it } from "vitest";
import { observeMcp, mcpActivitySummary } from "../src/registry/mcp-activity";
import { discoverySummary } from "../src/registry/discovery-usage";

const url = "https://example.org/mcp/x402";
const post = new Request(url, { method: "POST" });
const NOW = () => new Date("2026-12-26T23:59:59.999Z");
const privateFrame = {
  jsonrpc: "2.0",
  id: 233,
  method: "tools/call",
  params: {
    name: "commons.get",
    arguments: { query: "redacted example" },
    _meta: { "x402/payment": { private: "example" } },
  },
};

function fixture(run: () => Promise<unknown> = async () => ({})) {
  const rows: unknown[][] = [];
  const DB = {
    prepare() {
      return {
        bind(...args: unknown[]) {
          rows.push(args);
          return { run };
        },
      };
    },
  } as unknown as D1Database;
  return { DB, NOW, rows };
}

it("reports late SSE outcomes on the original UTC day without waiting for D1 or reading the response", async () => {
  const pending: Promise<unknown>[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const env = fixture(() => gate);
  let finish!: () => Promise<void>;
  const stream = new Response("data: private result\n\n", {
    headers: { "Content-Type": "text/event-stream" },
  });
  const response = await observeMcp(
    post,
    "public",
    env,
    { waitUntil: (p) => pending.push(p) },
    async (activity) => {
      activity.frame(privateFrame);
      finish = () => activity.tool(402, "quote");
      return stream;
    },
  );
  expect(response).toBe(stream);
  expect(response.bodyUsed).toBe(false);
  await finish();
  expect(pending).toHaveLength(2);
  expect(env.rows).toEqual([
    ["2026-12-26", "public", "get", "request"],
    ["2026-12-26", "public", "get", "quote"],
  ]);
  release();
  await Promise.all(pending);
});

it("counts a schema refusal once, even with a late callback", async () => {
  const env = fixture();
  let finish!: () => Promise<void>;
  await observeMcp(post, "public", env, undefined, async (activity) => {
    activity.frame(privateFrame, "missingArgument");
    finish = () => activity.tool(200);
    return new Response(null);
  });
  await finish();
  expect(env.rows).toEqual([
    ["2026-12-26", "public", "get", "request"],
    ["2026-12-26", "public", "get", "missingArgument"],
  ]);
});

it("records only header presence for enrolled POST 401s", async () => {
  const env = fixture();
  for (const headers of [
    new Headers(),
    new Headers({ Authorization: "Basic never-store-me" }),
    new Headers({ "X-Agent-Commons-Test": "1" }),
  ]) {
    const request = new Request("https://example.org/mcp", { method: "POST", headers });
    await observeMcp(
      request,
      "enrolled",
      env,
      undefined,
      async () => new Response(null, { status: 401 }),
    );
  }
  expect(env.rows).toEqual([
    ["2026-12-26", "enrolled", "transport", "auth", 1, 0],
    ["2026-12-26", "enrolled", "transport", "auth", 0, 1],
  ]);
});

it.each([
  [403, "forbidden"],
  [406, "headers"],
  [429, "limited"],
  [503, "unavailable"],
] as const)("classifies HTTP %i once, without counting a tool call", async (status, reason) => {
  const env = fixture();
  await observeMcp(post, "enrolled", env, undefined, async (activity) => {
    activity.frame(privateFrame);
    return new Response(null, { status });
  });
  expect(env.rows).toEqual([["2026-12-26", "enrolled", "transport", reason]]);
});

it("does not store test probes, optional GETs, pings or disabled endpoints", async () => {
  const env = fixture();
  for (const request of [
    new Request(url),
    new Request(url, { method: "POST", headers: { "X-Agent-Commons-Test": "1" } }),
  ])
    await observeMcp(request, "public", env, undefined, async (a) => {
      a.frame(privateFrame);
      await a.tool(200, "settled");
      return new Response(null);
    });
  await observeMcp(post, "public", env, undefined, async () => new Response(null, { status: 404 }));
  await observeMcp(post, "public", env, undefined, async (a) => {
    a.frame({ method: "ping" });
    return new Response(null);
  });
  expect(env.rows).toEqual([]);
});

it("keeps counters best effort and returns the original result on missing migration", async () => {
  const env = fixture(async () => {
    throw Error("missing table");
  });
  const original = new Response("result");
  expect(
    await observeMcp(post, "public", env, undefined, async (a) => {
      a.frame(privateFrame);
      await a.tool(200);
      return original;
    }),
  ).toBe(original);
  const db = {
    prepare(sql: string) {
      if (sql.includes("mcp_daily_counts")) throw Error("missing table");
      return { bind: () => ({ all: async () => ({ results: [] }), first: async () => null }) };
    },
  } as unknown as D1Database;
  expect((await discoverySummary(db, "2026-12-26")).mcp.activation).toBeNull();
});

it("separates unmatched SDK attempts, conditional reads and payment requirements", async () => {
  const results = [
    { endpoint: "enrolled", stage: "get", outcome: "request", total: 4 },
    { endpoint: "enrolled", stage: "get", outcome: "unchanged", total: 1 },
    { endpoint: "enrolled", stage: "get", outcome: "paymentRequired", total: 1 },
    { endpoint: "enrolled", stage: "get", outcome: "success", total: 1 },
    { endpoint: "public", stage: "discover", outcome: "request", total: 3 },
  ];
  const db = {
    prepare: () => ({ bind: () => ({ all: async () => ({ results }) }) }),
  } as unknown as D1Database;
  const report = await mcpActivitySummary(db, "2026-12-26");
  expect(report.public.discoverRequests).toBe(3);
  expect(report.enrolled.retrievals).toMatchObject({
    attempts: 4,
    withoutOutcome: 1,
    unchanged: 1,
    delivered: 1,
  });
  expect(report.enrolled.failures).toEqual([{ stage: "get", reason: "paymentRequired", count: 1 }]);
});
