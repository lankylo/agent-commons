import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseJsonc, preflight, type PilotPhase } from "../../src/pilot/preflight";

const template = readFileSync("wrangler.pilot.template.jsonc", "utf8");
const migrationFiles = readdirSync("migrations");
const local = parseJsonc(readFileSync("wrangler.registry-local.jsonc", "utf8")) as {
  vars: Record<string, string>;
};
const forbiddenPolicies = Object.values(local.vars);

const EXEC = JSON.stringify({
  allowed: [{ domain: "api.pilot-partner.dev", includeSubdomains: false }],
  denied: [],
});
const KNOW = JSON.stringify({
  permittedCombinations: [
    { sourceLicense: "CC0-1.0", permittedUse: "summary", dataPermission: "redistribution-allowed" },
  ],
});
const TOKEN = "Zx9_Qw3-Er7tYu1IoP5aSd8FgH2jKl4MnB6vCx0ZqW9eR";

function config(overrides: {
  vars?: Record<string, unknown>;
  top?: Record<string, unknown>;
  db?: Record<string, unknown>;
  bucket?: Record<string, unknown>;
}): string {
  return JSON.stringify({
    name: "agent-commons-pilot",
    main: "src/index.ts",
    compatibility_date: "2025-01-01",
    d1_databases: [
      {
        binding: "DB",
        database_name: "commons-pilot",
        database_id: "5b0c6d1e-2f3a-4b5c-8d7e-9f0a1b2c3d4e",
        migrations_dir: "migrations",
        ...overrides.db,
      },
    ],
    r2_buckets: [
      { binding: "CONTENT_BUCKET", bucket_name: "commons-pilot-content", ...overrides.bucket },
    ],
    vars: {
      PILOT_MODE: "read-only",
      ENROLLMENT: "off",
      REVIEW_INTERFACE: "off",
      NEEDS_INTAKE: "off",
      EXECUTION_DOMAIN_POLICY_JSON: EXEC,
      KNOWLEDGE_PERMISSION_POLICY_JSON: KNOW,
      ...overrides.vars,
    },
    ...overrides.top,
  });
}
const run = (text: string, phase: PilotPhase = "initial") =>
  preflight({ configText: text, phase, migrationFiles, forbiddenPolicies });
const OPEN = {
  PILOT_MODE: "off",
  ENROLLMENT: "on",
  ENROLLMENT_DOMAIN: "commons.pilot-host.dev",
  ENROLLMENT_URI: "https://commons.pilot-host.dev/",
  ENROLLMENT_CHAIN_ID: "1",
  REVIEW_INTERFACE: "on",
  REVIEWER_ID: "operator-1",
};

describe("pilot preflight", () => {
  it("validates public operator and contact settings together without echoing their values", () => {
    const contact = {
      PUBLIC_OPERATOR_NAME: "Atlas & Co",
      PUBLIC_CONTACT_EMAIL: "privacy@example.org",
    };
    const check = (vars: Record<string, string>) =>
      run(config({ vars: { ...OPEN, ...vars } }), "pilot").errors;
    expect(check(contact)).toEqual([]);
    for (const vars of [
      { PUBLIC_OPERATOR_NAME: "Atlas" },
      { ...contact, PUBLIC_OPERATOR_NAME: "<Atlas>" },
      { ...contact, PUBLIC_CONTACT_EMAIL: "privacy@example.org?subject=x" },
    ]) {
      const message = check(vars).join(" ");
      expect(message).toContain("PUBLIC_CONTACT_EMAIL");
      expect(message).not.toMatch(/Atlas|privacy@/);
    }
  });
  it("accepts public seller proofs but rejects bare credentials and invalid declarations", () => {
    const hash = "a".repeat(64);
    expect(
      run(
        config({
          vars: {
            ...OPEN,
            INDEX402_PUBLIC_PROOF: "sha256:" + hash,
            ALALANET_PUBLIC_PROOF: "line:alalanet-test=public",
          },
        }),
        "pilot",
      ).errors,
    ).toEqual([]);
    for (const vars of [
      { INDEX402_PUBLIC_PROOF: hash },
      { ALALANET_PUBLIC_PROOF: TOKEN },
      { PAYCHECK_DECLARATION: "on" },
      { PAYCHECK_DECLARATION: "yes" },
    ]) {
      const result = run(config({ vars }));
      expect(result.ok).toBe(false);
      expect(result.errors.join()).not.toContain(hash);
      expect(result.errors.join()).not.toContain(TOKEN);
    }
  });
  it("rejects the committed template for placeholders only, with disabled settings", () => {
    const r = run(template);
    expect(r.ok).toBe(false);
    expect(r.errors.join("\n")).toMatch(/database_id/);
    expect(r.errors.join("\n")).toMatch(/bucket_name/);
    expect(r.errors.filter((e) => /POLICY_JSON/.test(e))).toHaveLength(2);
    expect(
      r.errors.every((e) => /placeholder|database_id|bucket_name|set to a reviewed/.test(e)),
    ).toBe(true);
  });

  it("keeps account IDs, hostnames, routes and secrets out of the template", () => {
    const t = parseJsonc(template) as Record<string, unknown>;
    expect(t).not.toHaveProperty("account_id");
    expect(t).not.toHaveProperty("routes");
    expect(template).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    expect(template).not.toMatch(/https?:\/\//);
    const vars = t["vars"] as Record<string, string>;
    expect(vars).toMatchObject({
      PILOT_MODE: "read-only",
      ENROLLMENT: "off",
      REVIEW_INTERFACE: "off",
      NEEDS_INTAKE: "off",
    });
    expect(Object.keys(vars).some((k) => /token/i.test(k))).toBe(false);
    for (const policy of forbiddenPolicies) expect(template).not.toContain(policy);
  });

  it("accepts a complete initial configuration and a complete open-pilot one", () => {
    expect(run(config({}))).toEqual({ ok: true, errors: [] });
    expect(run(config({ vars: OPEN }), "pilot")).toEqual({ ok: true, errors: [] });
  });

  it("allows Workers Logs but never request logs or traces", () => {
    const logs = { enabled: true, head_sampling_rate: 1, invocation_logs: false, persist: true };
    const ok = (observability: unknown) => run(config({ top: { observability } }));
    expect(ok({ logs })).toEqual({ ok: true, errors: [] });
    expect(ok({ logs, traces: { enabled: false } })).toEqual({ ok: true, errors: [] });
    const t = parseJsonc(template) as Record<string, unknown>;
    expect(ok(t["observability"])).toEqual({ ok: true, errors: [] });

    const cases: Array<[unknown, RegExp]> = [
      [{ logs: { ...logs, invocation_logs: true } }, /invocation_logs/],
      [{ logs: { enabled: true } }, /invocation_logs/],
      [{ enabled: true }, /invocation_logs/],
      [{ logs, traces: { enabled: true } }, /traces\.enabled/],
      [{ logs, traces: {} }, /traces\.enabled/],
      ["on", /observability: must be an object/],
    ];
    for (const [observability, pattern] of cases) {
      const r = ok(observability);
      expect(r.ok).toBe(false);
      expect(r.errors.join("\n")).toMatch(pattern);
    }
  });

  it.each([
    ["missing D1 id", { db: { database_id: undefined } }, /database_id/],
    ["placeholder D1 id", { db: { database_id: "<D1_DATABASE_ID>" } }, /database_id/],
    ["zero D1 id", { db: { database_id: "00000000-0000-0000-0000-000000000000" } }, /all-zero/],
    ["wrong D1 binding", { db: { binding: "DATABASE" } }, /"DB"/],
    ["placeholder bucket", { bucket: { bucket_name: "<R2_BUCKET_NAME>" } }, /bucket_name/],
    ["local bucket", { bucket: { bucket_name: "agent-commons-content-local" } }, /local or test/],
    ["wrong R2 binding", { bucket: { binding: "BUCKET" } }, /CONTENT_BUCKET/],
    ["unexpected binding", { top: { kv_namespaces: [] } }, /kv_namespaces/],
  ])("catches %s", (_n, overrides, pattern) => {
    const r = run(config(overrides));
    expect(r.ok).toBe(false);
    expect(r.errors.join("\n")).toMatch(pattern);
  });

  it("fails closed on missing, placeholder, invalid, empty and local-fixture policies", () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ EXECUTION_DOMAIN_POLICY_JSON: undefined }, /EXECUTION_DOMAIN_POLICY_JSON/],
      [{ KNOWLEDGE_PERMISSION_POLICY_JSON: "<REVIEWED_X>" }, /KNOWLEDGE_PERMISSION_POLICY_JSON/],
      [{ EXECUTION_DOMAIN_POLICY_JSON: "{not json" }, /invalid policy/],
      [
        { EXECUTION_DOMAIN_POLICY_JSON: '{"allowed":[],"denied":[]}' },
        /permits nothing|invalid policy/,
      ],
      [
        { KNOWLEDGE_PERMISSION_POLICY_JSON: '{"permittedCombinations":[]}' },
        /permits nothing|invalid policy/,
      ],
      [
        { EXECUTION_DOMAIN_POLICY_JSON: local.vars["EXECUTION_DOMAIN_POLICY_JSON"] },
        /local test fixture/,
      ],
      [
        { KNOWLEDGE_PERMISSION_POLICY_JSON: local.vars["KNOWLEDGE_PERMISSION_POLICY_JSON"] },
        /local test fixture/,
      ],
    ];
    for (const [vars, pattern] of cases) {
      const r = run(config({ vars }));
      expect(r.ok, JSON.stringify(vars)).toBe(false);
      expect(r.errors.join("\n")).toMatch(pattern);
    }
  });

  it("requires the initial phase to keep everything disabled", () => {
    for (const vars of [
      { PILOT_MODE: "off" },
      { ENROLLMENT: "on" },
      { REVIEW_INTERFACE: "on" },
      { NEEDS_INTAKE: "on" },
      { MCP_HTTP: "on", MCP_ALLOWED_HOSTNAMES: "commons.pilot-host.dev" },
    ]) {
      expect(run(config({ vars })).ok).toBe(false);
    }
  });

  it("rejects missing or invalid pilot settings", () => {
    for (const vars of [
      { PILOT_MODE: undefined },
      { PILOT_MODE: "Read-Only" },
      { ENROLLMENT: undefined },
      { ENROLLMENT: "true" },
      { REVIEW_INTERFACE: "ON" },
      { NEEDS_INTAKE: "" },
      { MCP_HTTP: "" },
      { MCP_HTTP: "ON" },
      { UNKNOWN_SETTING: "x" },
    ]) {
      expect(run(config({ vars })).ok, JSON.stringify(vars)).toBe(false);
    }
  });

  it("validates open-pilot enablement", () => {
    const bad: Array<Record<string, unknown>> = [
      { ENROLLMENT_DOMAIN: undefined },
      { ENROLLMENT_CHAIN_ID: "0" },
      { ENROLLMENT_URI: "https://other.pilot-host.dev/" },
      { ENROLLMENT_DOMAIN: "commons.example.org", ENROLLMENT_URI: "https://commons.example.org/" },
      { ENROLLMENT_DOMAIN: "<HOSTNAME>", ENROLLMENT_URI: "<URI>" },
      { REVIEWER_ID: undefined },
      { REVIEWER_ID: "bad id" },
      { REVIEW_INTERFACE: "off" },
      { PILOT_MODE: "read-only" },
    ];
    for (const v of bad) {
      expect(run(config({ vars: { ...OPEN, ...v } }), "pilot").ok, JSON.stringify(v)).toBe(false);
    }
  });

  it("keeps remote MCP off in the template and validates its hostnames when enabled", () => {
    expect(template).toMatch(/"MCP_HTTP": "off"/);
    expect(template).not.toMatch(/MCP_ALLOWED_HOSTNAMES"\s*:/);
    expect(run(config({ vars: { MCP_HTTP: undefined } })).ok).toBe(true);
    expect(run(config({ vars: { MCP_HTTP: "off" } })).ok).toBe(true);
    const mcp = { MCP_HTTP: "on", MCP_ALLOWED_HOSTNAMES: "commons.pilot-host.dev" };
    expect(run(config({ vars: { ...OPEN, ...mcp } }), "pilot").ok).toBe(true);
    for (const hosts of [
      undefined,
      "",
      "https://commons.pilot-host.dev",
      "commons.pilot-host.dev:443",
      "*.pilot-host.dev",
      "<MCP_HOSTNAME>",
      "localhost",
      "commons.example.com",
      "commons.pilot-host.dev,commons.test",
    ]) {
      const vars = { ...OPEN, ...mcp, MCP_ALLOWED_HOSTNAMES: hosts };
      expect(run(config({ vars }), "pilot").ok, String(hosts)).toBe(false);
    }
  });

  it("detects accidental secrets without echoing their values", () => {
    const secretCases: Array<Record<string, unknown>> = [
      { vars: { REVIEWER_TOKEN: TOKEN } },
      { vars: { REVIEWER_ID: "acm." + "ab".repeat(32) } },
      { vars: { REVIEWER_ID: TOKEN } },
      { vars: { ENROLLMENT_URI: "ac1_abcdefghijklmnop" } },
      { vars: { NOTE: `0x${"ab".repeat(32)}` } },
      { top: { secrets: { REVIEWER_TOKEN: "x" } } },
    ];
    for (const overrides of secretCases) {
      const r = run(config(overrides));
      expect(r.ok).toBe(false);
      const text = r.errors.join("\n");
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain("ac1_abcdefghijklmnop");
      expect(text).not.toContain("ab".repeat(32));
    }
    expect(run(config({ vars: { REVIEWER_TOKEN: TOKEN } })).errors.join("\n")).toMatch(/secret/);
  });

  it("accepts only bounded public test wallet lists and never prints them", () => {
    const address = "0x" + "Ab".repeat(20);
    const check = (value: unknown) => run(config({ vars: { INTERNAL_TEST_WALLETS: value } }));
    expect(check(address + ", " + address)).toMatchObject({ ok: true });
    for (const invalid of [false, address + "0", Array(21).fill(address).join(",")]) {
      expect(check(invalid).ok).toBe(false);
      expect(JSON.stringify(check(invalid))).not.toContain(address);
    }
  });

  it("requires contiguous migrations through 0038", () => {
    const text = config({});
    const base = { configText: text, phase: "initial" as const, forbiddenPolicies };
    expect(preflight({ ...base, migrationFiles }).ok).toBe(true);
    expect(
      preflight({ ...base, migrationFiles: migrationFiles.filter((f) => !f.startsWith("0038")) })
        .ok,
    ).toBe(false);
    expect(preflight({ ...base, migrationFiles: migrationFiles.slice(0, 10) }).ok).toBe(false);
    expect(
      preflight({ ...base, migrationFiles: migrationFiles.filter((f) => !f.startsWith("0005")) })
        .ok,
    ).toBe(false);
  });

  it("accepts sandbox payments only after the initial phase and rejects other values", () => {
    expect(run(config({ vars: { ...OPEN, PAYMENTS: "sandbox" } }), "pilot").ok).toBe(true);
    expect(run(config({ vars: { ...OPEN, PAYMENTS: "off" } }), "pilot").ok).toBe(true);
    expect(run(config({ vars: { ...OPEN, PAYMENTS: "live" } }), "pilot").errors.join("\n")).toMatch(
      /PAYMENTS/,
    );
    expect(run(config({ vars: { PAYMENTS: "sandbox" } })).errors.join("\n")).toMatch(
      /initial phase: PAYMENTS/,
    );
  });

  it("accepts Base Sepolia deposits only with sandbox payments and a public address", () => {
    const address = "0x1111111111111111111111111111111111111111";
    const vars = {
      ...OPEN,
      PAYMENTS: "sandbox",
      DEPOSITS: "base-sepolia",
      DEPOSIT_ADDRESS: address,
    };
    expect(run(config({ vars }), "pilot").ok).toBe(true);
    const errors = (v: Record<string, unknown>) =>
      run(config({ vars: { ...vars, ...v } }), "pilot").errors.join("\n");
    expect(errors({ DEPOSITS: "base" })).toMatch(/DEPOSITS/);
    expect(errors({ PAYMENTS: "off" })).toMatch(/DEPOSITS: needs PAYMENTS/);
    expect(errors({ DEPOSIT_ADDRESS: "not-an-address" })).toMatch(/DEPOSIT_ADDRESS/);
    expect(errors({ BASE_RPC_URL: "http://example.com" })).toMatch(/BASE_RPC_URL/);
  });

  it("accepts Telegram notifications with a chat ID, and never the bot token as a variable", () => {
    const vars = { ...OPEN, NOTIFICATIONS: "telegram", TELEGRAM_CHAT_ID: "123456789" };
    expect(run(config({ vars }), "pilot").ok).toBe(true);
    expect(run(config({ vars: { ...OPEN, NOTIFICATIONS: "off" } }), "pilot").ok).toBe(true);
    const errors = (v: Record<string, unknown>) =>
      run(config({ vars: { ...vars, ...v } }), "pilot").errors.join("\n");
    expect(errors({ NOTIFICATIONS: "email" })).toMatch(/NOTIFICATIONS/);
    expect(errors({ TELEGRAM_CHAT_ID: "@owner" })).toMatch(/TELEGRAM_CHAT_ID/);
    expect(errors({ TELEGRAM_CHAT_ID: undefined })).toMatch(/TELEGRAM_CHAT_ID: required/);
    expect(errors({ TELEGRAM_BOT_TOKEN: "123456:abc" })).toMatch(/secret-like setting name/);
  });

  it("accepts live payments only with deposits, and Base mainnet only with live payments", () => {
    const address = "0x1111111111111111111111111111111111111111";
    const live = { ...OPEN, PAYMENTS: "live", DEPOSITS: "base", DEPOSIT_ADDRESS: address };
    expect(run(config({ vars: live }), "pilot").ok).toBe(true);
    expect(run(config({ vars: { ...live, DEPOSITS: "base-sepolia" } }), "pilot").ok).toBe(true);
    const errors = (v: Record<string, unknown>) =>
      run(config({ vars: { ...live, ...v } }), "pilot").errors.join("\n");
    expect(errors({ PAYMENTS: "sandbox" })).toMatch(/"base" \(real USDC\) needs PAYMENTS "live"/);
    expect(errors({ DEPOSITS: undefined, DEPOSIT_ADDRESS: undefined })).toMatch(
      /"live" needs DEPOSITS/,
    );
    expect(errors({ DEPOSITS: "ethereum" })).toMatch(/DEPOSITS: must be/);
    expect(run(config({ vars: { PAYMENTS: "live" } })).errors.join("\n")).toMatch(
      /initial phase: PAYMENTS/,
    );
  });

  it("rejects unparseable configuration", () => {
    expect(run("{ nope").ok).toBe(false);
    expect(run("[]").ok).toBe(false);
  });

  it("parses JSONC comments and trailing commas without touching strings", () => {
    expect(parseJsonc('{ // c\n "a": "x//y,}", /* b */ "b": [1,], }')).toEqual({
      a: "x//y,}",
      b: [1],
    });
  });
});
