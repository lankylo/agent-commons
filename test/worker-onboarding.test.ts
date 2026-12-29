import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { X402_DESCRIPTION, X402_SAMPLE_TARGET, X402_OUTPUT_SCHEMA } from "../src/payments/x402";
import { INDEX_PROOF_PATH, ALALANET_PROOF_PATH, PAYCHECK_PATH } from "../src/onboarding/sellers";
import worker from "../src/index";
import { DISCOVERY_PATH, ONBOARDING_ALIAS_PATH, ONBOARDING_PATH } from "../src/onboarding/document";

const DOMAIN = "commons.example.org";
const ORIGIN = `https://${DOMAIN}`;
const ONBOARDING_URL = `${ORIGIN}${ONBOARDING_PATH}`;
// Test-only placeholder, not a real credential.
const REVIEWER_TOKEN = "test-only-Reviewer-Token-0123456789abcdefghijKLMNOP";
// Truthy stand-in: unauthenticated requests are refused before any storage access.
const DB = {};

type Env = Record<string, unknown>;
const ENROLL: Env = {
  ENROLLMENT: "on",
  ENROLLMENT_DOMAIN: DOMAIN,
  ENROLLMENT_URI: `${ORIGIN}/`,
  ENROLLMENT_CHAIN_ID: "1",
};
const MCP: Env = { MCP_HTTP: "on", MCP_ALLOWED_HOSTNAMES: DOMAIN };

function fetchAt(path: string, env: Env, init?: RequestInit, host = DOMAIN) {
  return worker.fetch(new Request(`https://${host}${path}`, init), env as never);
}

function post(path: string, env: Env, headers: Record<string, string> = {}) {
  return fetchAt(path, env, { method: "POST", headers, body: "{}" });
}

type ErrorBody = { error: { code: string; details?: { onboarding?: string } } };
type Discovery = {
  schemaVersion: string;
  onboarding: string;
  health: string;
  enrollment: { chainId: number };
  mcp: { url: string; tools: string[] } | null;
  catalog: string;
  payments: { mode: string | null; pricesMinor: { knowledge: number } };
};

describe("agent onboarding document", () => {
  it("is unavailable while enrollment is off and fails closed when misconfigured", async () => {
    const misconfigured = { ...ENROLL, ENROLLMENT_URI: "https://other.example/" };
    for (const path of [ONBOARDING_PATH, ONBOARDING_ALIAS_PATH]) {
      expect((await fetchAt(path, {})).status).toBe(404);
      expect((await fetchAt(path, { ...ENROLL, ENROLLMENT: "off" })).status).toBe(404);
      expect((await fetchAt(path, misconfigured)).status).toBe(503);
      expect((await fetchAt(path, ENROLL, { method: "POST" })).status).toBe(404);
    }
  });

  it("serves markdown built from the configured origin, never the request host", async () => {
    for (const path of [ONBOARDING_PATH, ONBOARDING_ALIAS_PATH]) {
      const res = await fetchAt(path, ENROLL, undefined, "attacker.example");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
      const text = await res.text();
      expect(text).toContain(`${ORIGIN}/v1/enroll/challenge`);
      expect(text).toContain(`${ORIGIN}/v1/enroll/complete`);
      expect(text).toContain(`${ORIGIN}/pilot/enroll`);
      expect(text).toContain(`${ORIGIN}/catalog`);
      expect(text).toContain("Chain ID 1");
      expect(text).toContain("listed_unverified");
      expect(text).toContain("developer tools, dependencies, and agent tooling");
      expect(text).not.toContain("attacker.example");
    }
  });

  it("describes MCP and needs intake only when they are enabled", async () => {
    const basic = await (await fetchAt(ONBOARDING_PATH, ENROLL)).text();
    expect(basic).not.toContain(`${ORIGIN}/mcp`);
    expect(basic).not.toContain("/v1/commons/needs");
    const enabled = { ...ENROLL, ...MCP, NEEDS_INTAKE: "on" };
    const full = await (await fetchAt(ONBOARDING_PATH, enabled)).text();
    expect(full).toContain(`${ORIGIN}/mcp`);
    expect(full).toContain(`${ORIGIN}/v1/commons/needs`);
    expect(full).toContain("commons.inbox");
    expect(basic).not.toContain("commons.inbox");
    const discovered = await (await fetchAt(DISCOVERY_PATH, enabled)).json();
    expect(discovered).toMatchObject({
      rest: { inbox: ORIGIN + "/v1/commons/inbox" },
      mcp: { tools: expect.arrayContaining(["commons.inbox"]) },
    });
    expect(await (await fetchAt(DISCOVERY_PATH, { ...ENROLL, ...MCP })).text()).not.toContain(
      "commons.inbox",
    );
  });

  it("gives ready-to-paste client config only when MCP is on", async () => {
    const basic = await (await fetchAt(ONBOARDING_PATH, ENROLL)).text();
    expect(basic).not.toContain("claude mcp add");
    const full = await (await fetchAt(ONBOARDING_PATH, { ...ENROLL, ...MCP })).text();
    expect(full).toContain(`claude mcp add --transport http agent-commons ${ORIGIN}/mcp`);
    expect(full).toContain('bearer_token_env_var = "AGENT_COMMONS_CREDENTIAL"');
    expect(full).toContain('"Authorization": "Bearer ${AGENT_COMMONS_CREDENTIAL}"');
    expect(full).toContain("`commons.purchase`");
    expect(full).toContain(`${ORIGIN}${DISCOVERY_PATH}`);
    expect(full).toContain(`GET ${ORIGIN}/health`);
  });

  it("states prices that match the payments mode", async () => {
    const off = await (await fetchAt(ONBOARDING_PATH, ENROLL)).text();
    expect(off).toContain("Payments are off");
    expect(off).not.toContain("0.01 per Knowledge");
    expect(off).not.toContain("|purchase}");
    const live = await (await fetchAt(ONBOARDING_PATH, { ...ENROLL, PAYMENTS: "live" })).text();
    expect(live).toContain("0.01 per Knowledge or platform-tested Execution version");
    expect(live).toContain("402");
    expect(live).toContain("|purchase}");
    expect(live).not.toContain("every price is 0");
    expect(live).not.toContain("free, operator-reviewed");
  });

  it("states earnings, settlement and the payout minimum while payments are on", async () => {
    const off = await (await fetchAt(ONBOARDING_PATH, ENROLL)).text();
    expect(off).not.toContain("Earnings:");
    expect(off).not.toContain("Payouts:");
    const live = await (await fetchAt(ONBOARDING_PATH, { ...ENROLL, PAYMENTS: "live" })).text();
    expect(live).toContain("earns 0.025 USDC");
    expect(live).toContain("contributors earn 50%");
    expect(live).toContain("settlement run, within about 15 minutes");
    expect(live).not.toContain("Payouts:");
    const paying = await (
      await fetchAt(ONBOARDING_PATH, { ...ENROLL, PAYMENTS: "live", DEPOSITS: "base" })
    ).text();
    expect(paying).toContain("from 0.05 USDC");
    expect(paying).toContain(`POST ${ORIGIN}/v1/commons/payout`);
  });
});

describe("machine-readable discovery", () => {
  it("follows the onboarding availability rules", async () => {
    const misconfigured = { ...ENROLL, ENROLLMENT_URI: "https://other.example/" };
    expect((await fetchAt(DISCOVERY_PATH, {})).status).toBe(404);
    expect((await fetchAt(DISCOVERY_PATH, misconfigured)).status).toBe(503);
    expect((await fetchAt(DISCOVERY_PATH, ENROLL, { method: "POST" })).status).toBe(404);
  });

  it("builds endpoints from the configured origin and prices from the mode", async () => {
    const offRes = await fetchAt(DISCOVERY_PATH, ENROLL, undefined, "attacker.example");
    expect(offRes.status).toBe(200);
    expect(offRes.headers.get("Content-Type")).toContain("application/json");
    const offText = await offRes.text();
    expect(offText).not.toContain("attacker.example");
    const off = JSON.parse(offText) as Discovery;
    expect(off.schemaVersion).toBe("agent-commons-discovery/v1");
    expect(offText).toContain(
      "software errors, and breaking changes in developer and agent tooling",
    );
    expect(off.onboarding).toBe(ONBOARDING_URL);
    expect(off.catalog).toBe(`${ORIGIN}/catalog`);
    expect(off.health).toBe(`${ORIGIN}/health`);
    expect(off.enrollment.chainId).toBe(1);
    expect(off.mcp).toBeNull();
    expect(off.payments.mode).toBe("off");
    expect(off.payments.pricesMinor.knowledge).toBe(0);

    const liveEnv = { ...ENROLL, ...MCP, PAYMENTS: "live", DEPOSITS: "base" };
    const live = (await (await fetchAt(DISCOVERY_PATH, liveEnv)).json()) as Discovery;
    expect(live.mcp?.url).toBe(`${ORIGIN}/mcp`);
    expect(live.mcp?.tools).toContain("commons.purchase");
    expect(live.payments).toMatchObject({
      mode: "live",
      currency: "USDC",
      network: "base",
      pricesMinor: {
        knowledge: 10_000,
        verifiedExecution: 50_000,
        platformTestedExecution: 10_000,
        unverifiedExecution: 0,
      },
      verificationRewardMinor: 25_000,
      settlementHoldDays: 0,
      payoutMinimumMinor: 50_000,
    });
    expect(off.payments).toMatchObject({ settlementHoldDays: null, payoutMinimumMinor: null });
  });
});

describe("public discovery documents", () => {
  const live = {
    ...ENROLL,
    ...MCP,
    PAYMENTS: "live",
    DEPOSITS: "base",
    DEPOSIT_ADDRESS: "0x" + "ab".repeat(20),
    X402: "on",
    X402_FACILITATOR: {},
    CDP_API_KEY_SECRET: "private-marker",
    REVIEWER_TOKEN,
  };
  it("serves only the public proof bytes on the canonical origin, with HEAD and no caching", async () => {
    const configured = {
      ...live,
      INDEX402_PUBLIC_PROOF: "sha256:" + "a".repeat(64),
      ALALANET_PUBLIC_PROOF: "line:alalanet-verification=public-123",
      PAYCHECK_DECLARATION: "on",
    };
    for (const [path, value] of [
      [INDEX_PROOF_PATH, "a".repeat(64)],
      [ALALANET_PROOF_PATH, "alalanet-verification=public-123"],
      [
        PAYCHECK_PATH,
        JSON.stringify({
          payTo: [live.DEPOSIT_ADDRESS],
          requests: { "/v1/x402/get": { method: "POST", body: X402_SAMPLE_TARGET } },
        }),
      ],
    ]) {
      expect((await fetchAt(path, live)).status).toBe(404);
      expect((await fetchAt(path, configured, undefined, "alias.example")).status).toBe(404);
      const get = await fetchAt(path, configured);
      expect(get.status).toBe(200);
      expect(get.headers.get("Content-Type")).toContain(
        path === PAYCHECK_PATH ? "application/json" : "text/plain",
      );
      expect(get.headers.get("Cache-Control")).toBe("no-store");
      expect(await get.text()).toBe(value);
      const head = await fetchAt(path, configured, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe("");
      expect((await post(path, configured)).status).toBe(405);
    }
  });
  it("fails closed on invalid proofs and suppresses paid test details when unavailable", async () => {
    for (const proof of [
      "b".repeat(64),
      REVIEWER_TOKEN,
      "line:test\nother",
      "sha256:short",
      "line:Bearer abc",
    ]) {
      expect(
        (await fetchAt(INDEX_PROOF_PATH, { ...live, INDEX402_PUBLIC_PROOF: proof })).status,
      ).toBe(404);
      expect(
        (await fetchAt(ALALANET_PROOF_PATH, { ...live, ALALANET_PUBLIC_PROOF: proof })).status,
      ).toBe(404);
    }
    for (const disabled of [
      { PILOT_MODE: "read-only" },
      { X402: "off" },
      { DEPOSITS: "base-sepolia" },
      { DEPOSIT_ADDRESS: "bad" },
      { ENROLLMENT: "off" },
    ]) {
      expect(
        (await fetchAt(PAYCHECK_PATH, { ...live, PAYCHECK_DECLARATION: "on", ...disabled })).status,
      ).toBe(404);
    }
  });
  const paid = [
    "/openapi.json",
    "/.well-known/api-catalog",
    "/.well-known/x402",
    "/.well-known/x402.json",
  ];
  const mcp = ["/.well-known/mcp.json", "/.well-known/ai-catalog.json"];
  it.each([...paid, ...mcp])("validates and caches public metadata at %s", async (path) => {
    expect((await fetchAt(path, {})).status).toBe(404);
    expect((await fetchAt(path, ENROLL)).status).toBe(404);
    expect(
      (await fetchAt(path, { ...live, ENROLLMENT_URI: "https://wrong.example/" })).status,
    ).toBe(503);
    const res = await fetchAt(path, live, undefined, "alias.example");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain(ORIGIN);
    expect(body).not.toMatch(/private-marker|alias\.example|Reviewer-Token|v1\/review/);
    const tag = res.headers.get("etag");
    expect(tag).toBeTruthy();
    const head = await fetchAt(path, live, { method: "HEAD" });
    expect(head.headers.get("etag")).toBe(tag);
    expect(await head.text()).toBe("");
    expect((await fetchAt(path, live, { headers: { "If-None-Match": `W/${tag}` } })).status).toBe(
      304,
    );
    expect(
      (await fetchAt(path, live, { method: "OPTIONS" })).headers.get("Access-Control-Allow-Origin"),
    ).toBe("*");
    expect((await post(path, live)).status).toBe(404);
  });
  it("publishes only anonymous MCP in the registry and keeps enrollment on the site card", async () => {
    const registry = JSON.parse(readFileSync("server.json", "utf8"));
    const host = "agent-commons.dev";
    const card = await (
      await fetchAt(
        mcp[0]!,
        {
          ...live,
          ENROLLMENT_DOMAIN: host,
          ENROLLMENT_URI: "https://agent-commons.dev/",
          MCP_ALLOWED_HOSTNAMES: host,
        },
        undefined,
        host,
      )
    ).json();
    const publicRemote = { type: "streamable-http", url: "https://agent-commons.dev/mcp/x402" };
    // First- and last-remote importers must select the same credential-free endpoint.
    expect(registry.remotes).toEqual([publicRemote]);
    expect(registry.websiteUrl).toBe("https://agent-commons.dev/docs");
    expect(card).toMatchObject({ websiteUrl: registry.websiteUrl });
    expect(registry.description).toMatch(/free search.*CI.*MCP.*dependency.*x402/i);
    expect(registry.description.length).toBeLessThanOrEqual(100);
    expect(card).toMatchObject({ description: registry.description });
    expect((card as { remotes: unknown }).remotes).toEqual([
      publicRemote,
      {
        type: "streamable-http",
        url: "https://agent-commons.dev/mcp",
        headers: [
          {
            name: "Authorization",
            isRequired: true,
            isSecret: true,
            description: expect.any(String),
          },
        ],
      },
    ]);
  });

  it("points enrolled clients to a separate anonymous connection on the canonical host", async () => {
    const env = { ...live, DB, MCP_ALLOWED_HOSTNAMES: DOMAIN + ",alias.example" };
    const res = await fetchAt(
      "/mcp",
      env,
      { method: "POST", headers: { Authorization: "Basic never-echo-this" } },
      "alias.example",
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("Location")).toBeNull();
    expect(res.headers.get("WWW-Authenticate")).toBe('Bearer realm="agent-commons"');
    expect(res.headers.get("Link")).toBe(`<${ONBOARDING_URL}>; rel="help"`);
    const body = await res.text();
    expect(body).not.toMatch(/alias\.example|never-echo-this/);
    expect(JSON.parse(body)).toMatchObject({
      error: {
        code: "unauthorized",
        message: expect.stringContaining("without credentials"),
        details: {
          onboarding: ONBOARDING_URL,
          publicMcp: ORIGIN + "/mcp/x402",
          freeTool: "commons.search",
          enrollmentRequired: true,
          publicSearchRequiresEnrollment: false,
          publicSearchRequiresWallet: false,
        },
      },
    });
  });

  it("omits the public MCP hint for REST or when public MCP is unavailable", async () => {
    for (const overrides of [
      { X402: "off" },
      { PILOT_MODE: "read-only" },
      { DEPOSIT_ADDRESS: "broken" },
      { MCP_ALLOWED_HOSTNAMES: "alias.example" },
    ]) {
      const res = await fetchAt(
        "/mcp",
        { ...live, DB, ...overrides },
        { method: "POST" },
        overrides.MCP_ALLOWED_HOSTNAMES ?? DOMAIN,
      );
      expect(res.status).toBe(401);
      expect(await res.text()).not.toContain("/mcp/x402");
    }
    const rest = await post("/v1/commons/search", { ...live, DB });
    expect(rest.status).toBe(401);
    expect(await rest.text()).not.toContain("publicMcp");
  });

  it("starts with a public connection and preserves the v1 enrolled URL", async () => {
    const doc = await (await fetchAt(DISCOVERY_PATH, live)).json();
    expect(doc).toMatchObject({
      defaultMcp: {
        url: ORIGIN + "/mcp/x402",
        auth: "none",
        firstCall: { name: "commons.search", arguments: { query: "MCP 404 session" } },
      },
      mcp: { url: ORIGIN + "/mcp", auth: "bearer", enrollmentRequired: true },
      auth: { scope: "enrolled" },
    });
    const guide = await (await fetchAt(ONBOARDING_ALIAS_PATH, live)).text();
    expect(guide.indexOf(ORIGIN + "/mcp/x402")).toBeGreaterThan(0);
    expect(guide.indexOf(ORIGIN + "/mcp/x402")).toBeLessThan(
      guide.indexOf("Authorization: Bearer"),
    );
    for (const overrides of [
      { MCP_HTTP: "off" },
      { PILOT_MODE: "read-only" },
      { MCP_ALLOWED_HOSTNAMES: "wrong.example" },
    ]) {
      expect(await (await fetchAt(DISCOVERY_PATH, { ...live, ...overrides })).json()).toMatchObject(
        { defaultMcp: null },
      );
    }
  });

  it("advertises both MCP remotes with distinct authentication", async () => {
    const ai = await fetchAt(mcp[1]!, live);
    expect(ai.headers.get("Content-Type")).toBe("application/ai-catalog+json");
    expect(await ai.json()).toMatchObject({
      entries: [{ url: ORIGIN + mcp[0], type: "application/mcp-server-card+json" }],
    });
    const card = await fetchAt(mcp[0]!, live);
    expect(card.headers.get("Content-Type")).toBe("application/mcp-server-card+json");
    expect(await card.json()).toMatchObject({
      remotes: [
        { url: ORIGIN + "/mcp/x402" },
        { url: ORIGIN + "/mcp", headers: [{ isSecret: true, isRequired: true }] },
      ],
    });
    const paused = { ...live, PILOT_MODE: "read-only" };
    for (const path of paid) expect((await fetchAt(path, paused)).status).toBe(404);
    const limited = await (await fetchAt(mcp[0]!, paused)).text();
    expect(limited).toContain(ORIGIN + "/mcp");
    expect(limited).not.toContain("/mcp/x402");
  });
  it("links an explicit record request and a free search to the live quote", async () => {
    const api = await fetchAt("/.well-known/api-catalog", live);
    expect(api.headers.get("Content-Type")).toBe("application/linkset+json");
    expect(await api.json()).toMatchObject({
      linkset: [{ "service-desc": [{ href: ORIGIN + "/openapi.json" }] }],
    });
    const spec = await (await fetchAt("/openapi.json", live)).json();
    expect(spec).toMatchObject({
      openapi: "3.1.0",
      servers: [{ url: ORIGIN }],
      paths: {
        "/v1/public/search": {
          get: {
            parameters: [
              { name: "q", required: true },
              { name: "source", required: false, schema: { enum: ["skill"] } },
            ],
          },
        },
        "/catalog/{contributionId}.json": {
          get: { operationId: "previewRecord", responses: { 200: expect.any(Object) } },
        },
        "/v1/x402/get": {
          post: {
            parameters: [
              { name: "X-Agent-Commons-Source", required: false, schema: { enum: ["skill"] } },
              { name: "PAYMENT-SIGNATURE", required: false },
            ],
            responses: {
              403: { description: expect.stringContaining("skill price limit") },
              402: { headers: { "PAYMENT-REQUIRED": expect.any(Object) } },
              200: { headers: { "PAYMENT-RESPONSE": expect.any(Object) } },
            },
          },
        },
      },
    });
    const doc = await (await fetchAt("/.well-known/x402", live)).json();
    expect(doc).toEqual(await (await fetchAt("/.well-known/x402.json", live)).json());
    expect(doc).toMatchObject({
      resources: [
        {
          method: "POST",
          resource: ORIGIN + "/v1/x402/get",
          network: "eip155:8453",
          description: X402_DESCRIPTION,
          inputExample: X402_SAMPLE_TARGET,
          outputSchema: X402_OUTPUT_SCHEMA,
          inputSchema: { required: ["contributionId", "version", "maxUtf8Bytes"] },
        },
      ],
    });
    const restOnly = { ...live, MCP_HTTP: "off" };
    expect((await fetchAt("/.well-known/mcp.json", restOnly)).status).toBe(404);
    expect(await (await fetchAt("/.well-known/x402", restOnly)).json()).toMatchObject({
      mcp: null,
    });
  });
});

describe("unauthenticated agent requests point to onboarding", () => {
  it("adds the pointer to REST and MCP 401s while enrollment is on", async () => {
    const env = { ...ENROLL, ...MCP, DB };
    const responses = [
      await post("/v1/commons/search", env),
      await post("/v1/commons/get", env, { Authorization: "Basic abc" }),
      await post("/mcp", env, { "Content-Type": "application/json" }),
    ];
    for (const res of responses) {
      expect(res.status).toBe(401);
      expect(res.headers.get("Link")).toBe(`<${ONBOARDING_URL}>; rel="help"`);
      const body = (await res.json()) as ErrorBody;
      expect(body.error.code).toBe("unauthorized");
      expect(body.error.details?.onboarding).toBe(ONBOARDING_URL);
    }
    expect(responses[2]!.headers.get("WWW-Authenticate")).toBe('Bearer realm="agent-commons"');
  });

  it("leaves 401s unchanged while enrollment is off and never alters review 401s", async () => {
    const off = await post("/v1/commons/search", { DB });
    expect(off.status).toBe(401);
    expect(off.headers.get("Link")).toBeNull();
    expect(((await off.json()) as ErrorBody).error.details).toBeUndefined();
    const reviewEnv = {
      ...ENROLL,
      REVIEW_INTERFACE: "on",
      REVIEWER_ID: "pilot-reviewer",
      REVIEWER_TOKEN,
    };
    const review = await post("/v1/review/queue", reviewEnv);
    expect(review.status).toBe(401);
    expect(review.headers.get("Link")).toBeNull();
  });
});
