import { expect, it } from "vitest";
import worker from "../src/index";
import { X402_SAMPLE_TARGET } from "../src/payments/x402";

const base = "https://example.org";
const path = "/v1/x402/get";
const preview = "/catalog/" + X402_SAMPLE_TARGET.contributionId + ".json";
const origin = "https://client.example.org";

function preflight(route: string, method: string, headers: string) {
  return worker.fetch(
    new Request(base + route, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": method,
        "Access-Control-Request-Headers": headers,
      },
    }),
  );
}

it.each([
  [path, "POST", "content-type, payment-signature, x-agent-commons-source"],
  [preview, "HEAD", "If-None-Match"],
  [preview, "GET", "if-none-match"],
  ["/v1/public/search?q=mcp", "GET", "content-type"],
])("preflights public %s %s without credentials or bindings", async (route, method, headers) => {
  const response = await preflight(route, method, headers);
  expect(response.status).toBe(204);
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(response.headers.has("Access-Control-Allow-Credentials")).toBe(false);
  expect(response.headers.get("Access-Control-Allow-Methods")).toContain(method);
  for (const field of headers.toLowerCase().split(", "))
    expect(response.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain(field);
});

it.each([
  [path, "POST", "authorization"],
  [path, "GET", "content-type"],
  [preview, "GET", "payment-signature"],
  ["/v1/public/search", "POST", "content-type"],
  ["/mcp", "POST", "content-type"],
  ["/mcp/x402", "POST", "content-type"],
  ["/v1/commons/get", "POST", "authorization"],
  ["/v1/review/inspect", "POST", "authorization"],
  ["/catalog/a/b.json", "GET", "content-type"],
])("does not grant browser access to %s %s with %s", async (route, method, headers) => {
  const response = await preflight(route, method, headers);
  expect(response.headers.has("Access-Control-Allow-Origin")).toBe(false);
  const actual = await worker.fetch(
    new Request(base + route, { method, headers: { Origin: origin } }),
  );
  if ([path, preview].includes(route) && method === (route === path ? "POST" : "GET")) {
    // These routes return readable errors, but never grant the forbidden request headers.
    expect(response.status).toBe(403);
  } else expect(actual.headers.has("Access-Control-Allow-Origin")).toBe(false);
});

function quoteFixture(fault?: "limit" | "lookup" | "cap" | "counters") {
  const calls: string[] = [];
  const pending: Promise<unknown>[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const DB = {
    prepare(sql: string) {
      return {
        sql,
        bind() {
          return this;
        },
        async first() {
          calls.push(sql);
          if (fault === "lookup") throw Error("lookup");
          return { family: "knowledge", verified: 1, platform_tested: 0 };
        },
      };
    },
    async batch(statements: { sql: string }[]) {
      if (statements[0].sql.includes("rate_limit_windows")) {
        calls.push("limits");
        if (fault === "limit") throw Error("limit");
        return [[], fault === "cap" ? [] : [{ count: 1 }], [{ count: 1 }]].map((results) => ({
          success: true,
          results,
        }));
      }
      calls.push("counters:" + statements.length);
      if (fault === "counters") throw Error("counters");
      await gate;
      return [];
    },
  };
  const env = {
    DB,
    CONTENT_BUCKET: {},
    PAYMENTS: "live",
    DEPOSITS: "base",
    DEPOSIT_ADDRESS: "0x" + "ab".repeat(20),
    X402: "on",
    X402_FACILITATOR: {},
  };
  function post(sample = false, skill = false) {
    return worker.fetch(
      new Request(base + path, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          ...(skill ? { "X-Agent-Commons-Source": "skill" } : {}),
        },
        body: JSON.stringify(sample ? {} : X402_SAMPLE_TARGET),
      }),
      env,
      {
        waitUntil(promise) {
          pending.push(promise);
        },
      },
    );
  }
  return { post, calls, pending, release };
}

it.each([
  [true, true, 1],
  [false, false, 2],
  [false, true, 3],
] as const)(
  "builds sample=%s skill=%s quotes before the %i counters finish",
  async (sample, skill, count) => {
    const fixture = quoteFixture();
    try {
      const response = await fixture.post(sample, skill);
      expect(response.status).toBe(402);
      expect(response.headers.get("Server-Timing")).toMatch(
        /^limit;dur=\d+, lookup;dur=\d+, quote;dur=\d+$/,
      );
      expect(fixture.calls).toEqual([
        "limits",
        expect.stringContaining("JOIN version_quality_states"),
        "counters:" + count,
      ]);
      expect(fixture.pending).toHaveLength(1);
    } finally {
      fixture.release();
      await Promise.all(fixture.pending);
    }
  },
);

it.each([
  ["limit", 503],
  ["cap", 429],
  ["lookup", 500],
  ["counters", 402],
] as const)("handles a %s failure", async (fault, status) => {
  const fixture = quoteFixture(fault);
  const response = await fixture.post();
  await Promise.all(fixture.pending);
  expect(response.status).toBe(status);
  expect(response.headers.has("PAYMENT-REQUIRED")).toBe(status === 402);
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  if (fault === "cap") expect(response.headers.has("Retry-After")).toBe(true);
  if (fault === "limit" || fault === "cap") expect(fixture.calls).toEqual(["limits"]);
});
