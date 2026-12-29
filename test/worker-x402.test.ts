import { readTotals, recordEconomics } from "../src/registry/manager-reads";
import { Validator } from "@cfworker/json-schema";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CredentialService } from "../src/identity/credentials";
import { IdentityRepository } from "../src/identity/repository";
import type { AgentId } from "../src/identity/types";
import { ContributionRegistry, type RegistryEnv } from "../src/registry/creation";
import { reconcile } from "../src/payments/reconcile";
import { settleDue } from "../src/payments/settlement";
import {
  cdpFacilitator,
  cdpJwt,
  X402_SAMPLE_TARGET,
  type Facilitator,
  type PaymentPayload,
  type PaymentRequirements,
  type SettleResult,
  type VerifyResult,
} from "../src/payments/x402";
import { buildDay } from "../src/registry/manager-history";
import { demandReport } from "../src/registry/demand";
import { collectContributorNotices, ContributorInbox } from "../src/registry/contributor-inbox";
import { linkNeed } from "../src/registry/needs-inbox";
import { discoveryReport, countDiscovery } from "../src/registry/discovery-usage";
import { renderDiscovery } from "../src/onboarding/discovery";
import { X402_MCP_PAYMENT_REQUIRED } from "../src/mcp/x402";
import { renderOnboarding } from "../src/onboarding/document";
import { HTTPBIN_EXECUTION_SEED, HTTPBIN_KNOWLEDGE_SEED } from "../src/seed/httpbin";
import { RateLimitService } from "../src/rate-limit";
import worker from "../src/index";
import { listVersion } from "./helpers/quality";

const START = Date.parse("2026-11-28T10:00:00.000Z");
const NOW_SECONDS = Math.floor(START / 1000);
const PAY_TO = `0x${"ab".repeat(20)}`;
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const KNOWLEDGE_PRICE = 10_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

let proxy: PlatformProxy<RegistryEnv>;
let dir: string;
let db: D1Database;
let registry: ContributionRegistry;
let ownerOperator: string;
let ownerAgent: string;
let counter = 0;

/** A fake facilitator: answers are set per test; calls are counted. */
class FakeFacilitator implements Facilitator {
  verifyResult: VerifyResult = { isValid: true };
  settleResult: SettleResult | "throw" = {
    success: true,
    transaction: `0x${"cd".repeat(32)}`,
    network: "eip155:8453",
  };
  verifies = 0;
  settles = 0;
  async verify(): Promise<VerifyResult> {
    this.verifies++;
    return this.verifyResult;
  }
  async settle(): Promise<SettleResult> {
    this.settles++;
    if (this.settleResult === "throw") throw new Error("timeout");
    return this.settleResult;
  }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "worker-x402-"));
  execFileSync(
    "npx",
    [
      "wrangler",
      "d1",
      "migrations",
      "apply",
      "DB",
      "--local",
      "--config",
      "wrangler.d1-local.jsonc",
      "--persist-to",
      dir,
    ],
    { stdio: "pipe" },
  );
  proxy = await getPlatformProxy<RegistryEnv>({
    configPath: "wrangler.registry-local.jsonc",
    persist: { path: join(dir, "v3") },
  });
  db = proxy.env.DB;
  registry = new ContributionRegistry(proxy.env, { now: () => new Date(START) });
  const identity = new IdentityRepository(db);
  const operator = await identity.createOperator({ kind: "organization", displayName: "Owner" });
  await db
    .prepare("UPDATE operators SET contribution_allow_listed = 1 WHERE id = ?")
    .bind(operator.id)
    .run();
  const agent = await identity.registerAgent(operator.id, { displayName: "Owner agent" });
  ownerOperator = operator.id;
  ownerAgent = agent.id;
}, 180_000);

afterAll(async () => {
  await proxy.dispose();
  rmSync(dir, { recursive: true, force: true });
});

/** A new listed version; Knowledge is marked verified so its contributor share is due at once. */
async function record(
  family: "knowledge" | "execution",
  verified = true,
  idOverride?: string,
): Promise<string> {
  const seed = family === "knowledge" ? HTTPBIN_KNOWLEDGE_SEED : HTTPBIN_EXECUTION_SEED;
  const records = idOverride
    ? new ContributionRegistry(proxy.env, {
        now: () => new Date(START),
        newContributionId: () => idOverride,
      })
    : registry;
  const created = await records.createContribution(
    ownerAgent as never,
    {
      ...seed,
      title: `x402word ${family} ${++counter}`,
    } as never,
  );
  if (!created.ok) throw new Error(created.error.code);
  const id = created.contribution.id;
  await listVersion(proxy.env, id);
  await db
    .prepare(
      `INSERT INTO version_trust (contribution_id, version, source_status, verified, updated_at)
       VALUES (?, 1, 'matched', ?, ?)
       ON CONFLICT (contribution_id, version) DO UPDATE SET verified = excluded.verified`,
    )
    .bind(id, verified ? 1 : 0, new Date(START).toISOString())
    .run();
  return id;
}

const wallet = () => `0x${(++counter).toString(16).padStart(40, "0")}`;
const nonce = () => `0x${(++counter).toString(16).padStart(64, "0")}`;

type PaymentOptions = { nonce?: string; payTo?: string; acceptedAmount?: number };

/** A v2 `exact` PaymentPayload (the facilitator is faked, so the signature is a placeholder). */
function paymentPayload(from: string, amount: number, options: PaymentOptions = {}): Json {
  const payTo = options.payTo ?? PAY_TO;
  return {
    x402Version: 2,
    resource: { url: "https://example.com/v1/x402/get" },
    accepted: {
      scheme: "exact",
      network: "eip155:8453",
      amount: String(options.acceptedAmount ?? amount),
      asset: USDC,
      payTo,
      maxTimeoutSeconds: 60,
      extra: { assetTransferMethod: "eip3009", name: "USD Coin", version: "2" },
    },
    payload: {
      signature: `0x${"11".repeat(65)}`,
      authorization: {
        from,
        to: payTo,
        value: String(amount),
        validAfter: String(NOW_SECONDS - 10),
        validBefore: String(NOW_SECONDS + 300),
        nonce: options.nonce ?? nonce(),
      },
    },
  };
}

/** The same payload as the HTTP transport's `PAYMENT-SIGNATURE` header. */
function signature(from: string, amount: number, options: PaymentOptions = {}): string {
  return Buffer.from(JSON.stringify(paymentPayload(from, amount, options))).toString("base64");
}

const decode = (header: string | null): Json =>
  JSON.parse(Buffer.from(header ?? "", "base64").toString("utf8")) as Json;

function env(facilitator: Facilitator, overrides: Json = {}): Json {
  return {
    DB: db,
    CONTENT_BUCKET: proxy.env.CONTENT_BUCKET,
    NOW: () => new Date(START),
    PAYMENTS: "live",
    DEPOSITS: "base",
    DEPOSIT_ADDRESS: PAY_TO,
    X402: "on",
    X402_FACILITATOR: facilitator,
    ...overrides,
  };
}

async function buy(
  facilitator: Facilitator,
  body: Json | undefined,
  paymentSignature?: string,
  overrides: Json = {},
) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (paymentSignature !== undefined) headers["PAYMENT-SIGNATURE"] = paymentSignature;
  const response = await worker.fetch(
    new Request("https://example.com/v1/x402/get", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
    env(facilitator, overrides),
  );
  return { response, body: (await response.json()) as Json };
}

const target = (id: string, maxUtf8Bytes = 200_000) => ({
  contributionId: id,
  version: 1,
  maxUtf8Bytes,
});

const accountOf = (address: string) =>
  db
    .prepare("SELECT operator_id, agent_id FROM wallet_accounts WHERE address = ?")
    .bind(address)
    .first<{ operator_id: string; agent_id: string }>();

async function platformTest(id: string) {
  await db
    .prepare(
      `INSERT INTO platform_validations (contribution_id, version, action, note, set_by, created_at)
     VALUES (?, 1, 'validate', 'Ran the recipe', 'test', ?)`,
    )
    .bind(id, new Date(START).toISOString())
    .run();
}

describe("x402 paid retrieval", () => {
  it("sells a platform-tested recipe and settles its share before independent verification", async () => {
    const facilitator = new FakeFacilitator();
    const id = await record("execution", false);
    await platformTest(id);

    const quoted = await buy(facilitator, target(id));
    expect(quoted.response.status).toBe(402);
    expect(quoted.body.accepts[0].amount).toBe("10000");
    const payer = wallet();
    const purchased = await buy(facilitator, target(id), signature(payer, 10_000));
    expect(purchased.response.status, JSON.stringify(purchased.body)).toBe(200);
    expect(purchased.body.price).toMatchObject({ amountMinor: 10_000 });
    expect(purchased.body.trust).toMatchObject({
      verified: false,
      checks: expect.arrayContaining(["platform_validated"]),
    });

    const entries = await db
      .prepare(
        `SELECT entry_id, amount_minor, agent_id FROM ledger_entries WHERE contribution_id = ?
       AND entry_type IN ('contribution_revenue_share', 'task_earning')`,
      )
      .bind(id)
      .all<{ entry_id: number; amount_minor: number; agent_id: string }>();
    expect(entries.results).toEqual([
      { entry_id: expect.any(Number), amount_minor: 5_000, agent_id: ownerAgent },
    ]);
    const share = entries.results[0]!;
    const inbox = new ContributorInbox(db, ownerAgent);
    const events = async () => {
      await collectContributorNotices(db);
      return (await inbox.read()).notices.filter((n) => n.contributionId === id);
    };
    const pending = await events();
    expect(pending.filter((n) => n.kind === "first_sale")).toHaveLength(1);
    expect(pending.some((n) => n.kind === "earnings_available")).toBe(false);
    expect(JSON.stringify(pending)).not.toContain(payer);
    expect(purchased.body).not.toHaveProperty("contributorNotification");
    await settleDue(db, () => new Date(START));
    const available = await db
      .prepare(
        `SELECT amount_minor FROM ledger_entries WHERE related_entry_id = ? AND entry_type = 'settlement'`,
      )
      .bind(share.entry_id)
      .first();
    expect(available).toEqual({ amount_minor: 5_000 });
    await events();
    const settled = await events();
    expect(settled.filter((n) => n.kind === "first_sale")).toHaveLength(1);
    expect(settled.filter((n) => n.kind === "earnings_available")).toMatchObject([
      { amountMinor: 5000, currency: "USDC" },
    ]);

    const account = (await accountOf(payer))!;
    const { token } = await new CredentialService(db).issueCredential(account.agent_id as AgentId, {
      label: "Buyer feedback",
    });
    const feedback = await worker.fetch(
      new Request("https://example.com/v1/commons/feedback", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          contributionId: id,
          version: 1,
          assessment: {
            outcome: {
              finding: "success",
              observedAt: new Date(START).toISOString(),
              steps: ["fetch", "extract", "check_echo"].map((stepId) => ({
                stepId,
                result: "passed",
              })),
            },
          },
        }),
      }),
      env(facilitator),
    );
    expect(feedback.status).toBe(200);
    const reward = await db
      .prepare(
        "SELECT agent_id, amount_minor FROM ledger_entries WHERE contribution_id = ? AND entry_type = 'task_earning'",
      )
      .bind(id)
      .first();
    expect(reward).toEqual({ agent_id: account.agent_id, amount_minor: 25_000 });
    const again = await buy(facilitator, target(id), signature(payer, 50_000));
    expect(again.response.status).toBe(200);
    expect(facilitator.settles).toBe(1);
  });

  it("never settles an authorization at the old price when a recipe becomes verified mid-request", async () => {
    const facilitator = new FakeFacilitator();
    const id = await record("execution", false);
    await platformTest(id);
    facilitator.verify = async () => {
      await db
        .prepare("UPDATE version_trust SET verified = 1 WHERE contribution_id = ? AND version = 1")
        .bind(id)
        .run();
      return { isValid: true };
    };
    const purchase = await buy(facilitator, target(id), signature(wallet(), 10_000));
    expect(purchase.response.status).toBe(402);
    expect(facilitator.settles).toBe(0);
    expect(
      await db
        .prepare(
          "SELECT 1 FROM ledger_entries WHERE contribution_id = ? AND entry_type = 'purchase'",
        )
        .bind(id)
        .first(),
    ).toBeNull();
  });

  it("offers a 402 with the price, our wallet and Bazaar metadata, without calling out", async () => {
    const facilitator = new FakeFacilitator();
    const id = await record("knowledge");
    const { response, body } = await buy(facilitator, target(id));
    expect(response.status).toBe(402);
    const offer = decode(response.headers.get("PAYMENT-REQUIRED"));
    expect(response.headers.get("Access-Control-Expose-Headers")).toContain("PAYMENT-REQUIRED");
    expect(offer).toEqual(body);
    expect(response.headers.get("PAYMENT-REQUIRED")!.length).toBeLessThan(8192);
    expect(offer.resource.description.length).toBeLessThanOrEqual(500);
    const { schema, info } = offer.extensions.bazaar;
    expect(info.input.body).toEqual(target(id));
    expect(new Validator(schema).validate(info).errors).toEqual([]);
    expect(info.output.example.data.contributionId).not.toBe(id);
    expect(offer.x402Version).toBe(2);
    expect(offer.accepts).toEqual([
      {
        scheme: "exact",
        network: "eip155:8453",
        amount: String(KNOWLEDGE_PRICE),
        asset: USDC,
        payTo: PAY_TO,
        maxTimeoutSeconds: 60,
        extra: { assetTransferMethod: "eip3009", name: "USD Coin", version: "2" },
      },
    ]);
    expect(offer.resource.url).toBe("https://example.com/v1/x402/get");
    expect(offer.resource.description).toContain("software and API troubleshooting");
    expect(offer.extensions.bazaar.schema.description).toContain(
      "software errors, and breaking changes",
    );
    expect(offer.extensions.bazaar.info.input).toMatchObject({ method: "POST", bodyType: "json" });
    expect(facilitator.verifies).toBe(0);
  });

  it("quotes the listed sample for empty unsigned probes without verifying or settling", async () => {
    const facilitator = new FakeFacilitator();
    const before = await discoveryReport(db, new Date(START), 1);
    expect((await buy(facilitator, {})).response.status).toBe(404);
    await record("knowledge", true, X402_SAMPLE_TARGET.contributionId);

    for (const requestBody of [undefined, {}]) {
      const { response, body } = await buy(facilitator, requestBody);
      expect(response.status).toBe(402);
      expect(decode(response.headers.get("PAYMENT-REQUIRED"))).toEqual(body);
      expect(body.accepts[0].amount).toBe(String(KNOWLEDGE_PRICE));
      expect(body.extensions.bazaar.info.input.body).toEqual(X402_SAMPLE_TARGET);
      expect(body.data).toBeUndefined();
    }
    expect(facilitator.verifies).toBe(0);
    expect(facilitator.settles).toBe(0);
    const after = await discoveryReport(db, new Date(START), 1);
    expect(after.quotes).toEqual({ ...before.quotes, sample: before.quotes.sample + 2 });
    expect(
      await db
        .prepare("SELECT 1 FROM demand_daily_counts WHERE record_id=?")
        .bind(X402_SAMPLE_TARGET.contributionId)
        .first(),
    ).toBeNull();
  });

  it("attributes REST record quotes and new settlements without counting probes, refusals or rereads", async () => {
    const facilitator = new FakeFacilitator();
    const id = await record("knowledge");
    const payer = wallet();
    const before = (await discoveryReport(db, new Date(START), 1)).skill;
    const request = async (body: Json, payment?: string) =>
      worker.fetch(
        new Request("https://example.com/v1/x402/get", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Agent-Commons-Source": "skill",
            ...(payment ? { "PAYMENT-SIGNATURE": payment } : {}),
          },
          body: JSON.stringify(body),
        }),
        env(facilitator),
      );
    await request({});
    expect((await request(target(id))).status).toBe(402);
    expect((await request(target(id), "invalid")).status).toBe(402);
    for (let n = 0; n < 2; n++)
      expect((await request(target(id), signature(payer, KNOWLEDGE_PRICE))).status).toBe(200);
    expect(facilitator.settles).toBe(1);
    expect(
      await db
        .prepare("SELECT count FROM demand_daily_counts WHERE record_id=? AND event='quote'")
        .bind(id)
        .first("count"),
    ).toBe(1);
    expect((await discoveryReport(db, new Date(START), 1)).skill).toEqual({
      ...before,
      quotes: before.quotes + 1,
      purchases: before.purchases + 1,
    });
  });

  it("counts each live fulfilled purchase once, filters known tests and preserves first link time", async () => {
    const facilitator = new FakeFacilitator();
    const id = await record("knowledge");
    const payer = wallet();
    expect(
      (await buy(facilitator, target(id), signature(payer, KNOWLEDGE_PRICE))).response.status,
    ).toBe(200);
    const account = (await accountOf(payer))!;
    const report = async (excluded: string[] = []) =>
      demandReport(db, new Date(START + 2000), "2026-11-28", excluded);
    for (const key of ["a", "b"]) {
      const fp = key.repeat(64);
      await db
        .prepare(
          `INSERT INTO needs_reports VALUES (?,?,?,?,'missing_information','test','fixture','[]',1,?,?,?)`,
        )
        .bind(
          key,
          account.operator_id,
          account.agent_id,
          fp,
          ...[-2000, -2000, 86400000].map((t) => new Date(START + t).toISOString()),
        )
        .run();
      const link = (offset: number) =>
        linkNeed(db, fp, { id, version: 1 }, "test", new Date(START + offset));
      await link(-1000);
      await link(1000);
    }
    const tomorrow = new Date(START + 86400000);
    const all = await buildDay(db, tomorrow, undefined);
    const withoutPayer = await buildDay(db, tomorrow, payer);
    expect(withoutPayer.gross).toEqual(all.gross);
    expect(withoutPayer.filtered).toMatchObject({
      walletFilterEnabled: true,
      excludedPurchases: 1,
      nonSamplePurchases: all.filtered!.nonSamplePurchases - 1,
    });
    expect(JSON.stringify(withoutPayer)).not.toContain(payer);
    const raw = await report();
    expect(raw.commercial).toMatchObject({ purchasesAfterFulfilment: 1, excludedPurchases: 0 });
    const filtered = await report([payer]);
    expect(filtered.commercial).toMatchObject({
      purchasesAfterFulfilment: 0,
      excludedPurchases: 1,
    });
    expect(filtered.currentNotices).toMatchObject({ recipients: 0 });
    expect(JSON.stringify(filtered)).not.toContain(payer);
    await db
      .prepare("UPDATE needs_fulfilments SET linked_at=?")
      .bind(new Date(START + 1000).toISOString())
      .run();
    expect((await report()).commercial).toMatchObject({ purchasesAfterFulfilment: 0 });
  });

  it("declines over-limit skill quotes and signed reads before verification without changing ordinary sales", async () => {
    const facilitator = new FakeFacilitator();
    const id = await record("execution");
    const before = await discoveryReport(db, new Date(START), 1);
    for (const payment of [undefined, signature(wallet(), 50000)]) {
      const response = await worker.fetch(
        new Request("https://example.com/v1/x402/get", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Agent-Commons-Source": "skill",
            ...(payment ? { "PAYMENT-SIGNATURE": payment } : {}),
          },
          body: JSON.stringify(target(id)),
        }),
        env(facilitator),
      );
      expect(response.status).toBe(403);
      expect(response.headers.has("PAYMENT-REQUIRED")).toBe(false);
      expect(await response.json()).toMatchObject({ error: { code: "skill_price_limit" } });
    }
    expect(facilitator.verifies).toBe(0);
    expect(facilitator.settles).toBe(0);
    expect((await discoveryReport(db, new Date(START), 1)).skill).toEqual(before.skill);
    expect((await buy(facilitator, target(id))).body.accepts[0].amount).toBe("50000");
    expect((await buy(facilitator, target(id), signature(wallet(), 50000))).response.status).toBe(
      200,
    );
    expect(facilitator.settles).toBe(1);
  });

  it("requires an explicit complete target on signed requests and rejects partial probes", async () => {
    const facilitator = new FakeFacilitator();
    const signed = signature(wallet(), KNOWLEDGE_PRICE);

    for (const requestBody of [undefined, {}, { version: 1 }]) {
      const { response } = await buy(facilitator, requestBody, signed);
      expect(response.status).toBe(400);
      expect(response.headers.has("PAYMENT-REQUIRED")).toBe(false);
    }
    expect((await buy(facilitator, { version: 1 })).response.status).toBe(400);
    expect(facilitator.verifies).toBe(0);
    expect(facilitator.settles).toBe(0);
  });

  it("settles, records the purchase and the contributor share, and serves the content", async () => {
    const facilitator = new FakeFacilitator();
    const id = await record("knowledge");
    const payer = wallet();
    const before = await db
      .prepare(
        "SELECT COALESCE(SUM(amount_minor), 0) AS n FROM ledger_entries WHERE agent_id = ? AND entry_type = 'contribution_revenue_share'",
      )
      .bind(ownerAgent)
      .first<{ n: number }>();

    const quote = (await buy(facilitator, target(id))).body;
    const signed = Buffer.from(
      JSON.stringify({ ...paymentPayload(payer, KNOWLEDGE_PRICE), extensions: quote.extensions }),
    ).toString("base64");
    expect(signed.length).toBeLessThan(8192);
    const { response, body } = await buy(facilitator, target(id), signed);
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(response.headers.get("Access-Control-Expose-Headers")).toContain("PAYMENT-RESPONSE");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const success = quote.extensions.bazaar.schema.properties.output.properties.example;
    expect(new Validator(success).validate(body).errors).toEqual([]);
    expect(body.data.schemaVersion).toBe("retrieval-response/v1");
    expect(decode(response.headers.get("PAYMENT-RESPONSE"))).toMatchObject({
      success: true,
      transaction: `0x${"cd".repeat(32)}`,
      network: "eip155:8453",
      payer,
    });
    expect(facilitator.verifies).toBe(1);
    expect(facilitator.settles).toBe(1);

    const account = (await accountOf(payer))!;
    expect(account).not.toBeNull();
    const entries = await db
      .prepare(
        "SELECT entry_type, amount_minor FROM ledger_entries WHERE agent_id = ? ORDER BY entry_id",
      )
      .bind(account.agent_id)
      .all<{ entry_type: string; amount_minor: number }>();
    expect(entries.results.map((e) => e.entry_type)).toEqual([
      "operator_funding",
      "reservation",
      "purchase",
    ]);
    expect(entries.results.every((e) => e.amount_minor === KNOWLEDGE_PRICE)).toBe(true);
    const licence = await db
      .prepare("SELECT 1 FROM purchase_entitlements WHERE operator_id = ? AND contribution_id = ?")
      .bind(account.operator_id, id)
      .first();
    expect(licence).not.toBeNull();
    const after = await db
      .prepare(
        "SELECT COALESCE(SUM(amount_minor), 0) AS n FROM ledger_entries WHERE agent_id = ? AND entry_type = 'contribution_revenue_share'",
      )
      .bind(ownerAgent)
      .first<{ n: number }>();
    expect(after!.n - before!.n).toBe(KNOWLEDGE_PRICE / 2);
    const events = await db
      .prepare(
        "SELECT e.event FROM x402_payment_events e JOIN x402_payments p ON p.nonce = e.nonce WHERE p.payer = ? ORDER BY e.event_id",
      )
      .bind(payer)
      .all<{ event: string }>();
    expect(events.results.map((e) => e.event)).toEqual(["settled", "recorded"]);
    const operator = await db
      .prepare("SELECT contribution_allow_listed FROM operators WHERE id = ?")
      .bind(account.operator_id)
      .first<{ contribution_allow_listed: number }>();
    expect(operator!.contribution_allow_listed).toBe(0);

    const beforeRepeat = await readTotals(db, "2026-11-28", "2026-11-29");
    const economics = await recordEconomics(db, id, 1);
    expect(economics).toMatchObject({
      sales: KNOWLEDGE_PRICE,
      contributor: KNOWLEDGE_PRICE / 2,
      marginBeforeCosts: KNOWLEDGE_PRICE / 2,
    });
    // The same wallet again, with a fresh authorization: already licensed, so nothing is settled.
    const again = await buy(facilitator, target(id), signature(payer, KNOWLEDGE_PRICE));
    expect(again.response.status).toBe(200);
    expect(again.response.headers.get("PAYMENT-RESPONSE")).toBeNull();
    const repeated = await readTotals(db, "2026-11-28", "2026-11-29");
    expect(repeated.firstPaid).toBe(beforeRepeat.firstPaid);
    expect(repeated.repeatPaid).toBe(beforeRepeat.repeatPaid + 1);
    expect(await recordEconomics(db, id, 1)).toEqual(economics);
    expect(
      (
        await buy(facilitator, target(id), signature(payer, KNOWLEDGE_PRICE), {
          INTERNAL_TEST_WALLETS: payer,
        })
      ).response.status,
    ).toBe(200);
    expect((await readTotals(db, "2026-11-28", "2026-11-29")).internal).toBe(repeated.internal + 1);
    expect(facilitator.settles).toBe(1);
  });

  it("refuses a replayed authorization", async () => {
    const facilitator = new FakeFacilitator();
    const payer = wallet();
    const used = nonce();
    const first = await buy(
      facilitator,
      target(await record("knowledge")),
      signature(payer, KNOWLEDGE_PRICE, { nonce: used }),
    );
    expect(first.response.status).toBe(200);
    const replay = await buy(
      facilitator,
      target(await record("knowledge")),
      signature(payer, KNOWLEDGE_PRICE, { nonce: used }),
    );
    expect(replay.response.status).toBe(409);
    expect(replay.body.error.code).toBe("payment_replayed");
    expect(facilitator.settles).toBe(1);
  });

  it("refuses a payment that does not match the offer before calling the facilitator", async () => {
    const facilitator = new FakeFacilitator();
    const id = await record("knowledge");
    const cases = [
      signature(wallet(), 1),
      signature(wallet(), KNOWLEDGE_PRICE, { payTo: `0x${"ef".repeat(20)}` }),
      signature(wallet(), KNOWLEDGE_PRICE, { acceptedAmount: 1 }),
      "not-base64!",
    ];
    for (const header of cases) {
      const { response } = await buy(facilitator, target(id), header);
      expect(response.status).toBe(402);
      expect(response.headers.get("PAYMENT-REQUIRED")).not.toBeNull();
    }
    expect(facilitator.verifies).toBe(0);
  });

  it("refuses a payment the facilitator rejects, creating no operator", async () => {
    const facilitator = new FakeFacilitator();
    facilitator.verifyResult = { isValid: false, invalidReason: "insufficient_funds" };
    const payer = wallet();
    const { response, body } = await buy(
      facilitator,
      target(await record("knowledge")),
      signature(payer, KNOWLEDGE_PRICE),
    );
    expect(response.status).toBe(402);
    expect(body.error).toBe("insufficient_funds");
    expect(await accountOf(payer)).toBeNull();
    expect(facilitator.settles).toBe(0);
  });

  it("records nothing when settlement is declined", async () => {
    const facilitator = new FakeFacilitator();
    facilitator.settleResult = {
      success: false,
      errorReason: "insufficient_funds",
      transaction: "",
      network: "eip155:8453",
    };
    const id = await record("knowledge");
    const payer = wallet();
    const { response, body } = await buy(
      facilitator,
      target(id),
      signature(payer, KNOWLEDGE_PRICE),
    );
    expect(response.status).toBe(402);
    expect(body.error.code).toBe("payment_declined");
    expect(decode(response.headers.get("PAYMENT-RESPONSE"))).toMatchObject({ success: false });
    const account = (await accountOf(payer))!;
    const licence = await db
      .prepare("SELECT 1 FROM purchase_entitlements WHERE operator_id = ?")
      .bind(account.operator_id)
      .first();
    expect(licence).toBeNull();
  });

  it("flags a settlement with an unknown outcome for the owner", async () => {
    const facilitator = new FakeFacilitator();
    facilitator.settleResult = "throw";
    const { response, body } = await buy(
      facilitator,
      target(await record("knowledge")),
      signature(wallet(), KNOWLEDGE_PRICE),
    );
    expect(response.status).toBe(503);
    expect(body.error.code).toBe("provider_unavailable");
    const report = await reconcile(db, () => new Date(START + 15 * 60_000));
    expect(report.alerts.map((a) => a.code)).toContain("x402_unrecorded");
  });

  it("checks the response size before settling", async () => {
    const facilitator = new FakeFacilitator();
    const { response } = await buy(
      facilitator,
      target(await record("knowledge"), 10),
      signature(wallet(), KNOWLEDGE_PRICE),
    );
    expect(response.status).toBe(413);
    expect(facilitator.settles).toBe(0);
  });

  it("does not settle while payments are stopped", async () => {
    const facilitator = new FakeFacilitator();
    const id = await record("knowledge");
    const at = new Date(START).toISOString();
    await db
      .prepare(
        "INSERT INTO platform_payment_controls (action, reason, set_by, created_at) VALUES ('stop', 'drill', 'test', ?)",
      )
      .bind(at)
      .run();
    try {
      const { response, body } = await buy(
        facilitator,
        target(id),
        signature(wallet(), KNOWLEDGE_PRICE),
      );
      expect(response.status).toBe(503);
      expect(body.error.code).toBe("payments_stopped");
      expect(facilitator.settles).toBe(0);
    } finally {
      await db
        .prepare(
          "INSERT INTO platform_payment_controls (action, reason, set_by, created_at) VALUES ('start', 'drill over', 'test', ?)",
        )
        .bind(at)
        .run();
    }
  });

  it("serves only priced versions and only when switched on and configured", async () => {
    const facilitator = new FakeFacilitator();
    const free = await buy(facilitator, target(await record("execution", false)));
    expect(free.response.status).toBe(400);
    expect(free.body.error.code).toBe("not_priced");

    const id = await record("knowledge");
    expect(
      (await buy(facilitator, target(id), undefined, { X402: undefined })).response.status,
    ).toBe(403);
    expect(
      (
        await buy(facilitator, target(id), undefined, {
          PAYMENTS: "sandbox",
          DEPOSITS: "base-sepolia",
        })
      ).response.status,
    ).toBe(503);
    expect(
      (await buy(facilitator, target(id), undefined, { X402_FACILITATOR: undefined })).response
        .status,
    ).toBe(503);
    expect(
      (await buy(facilitator, target(id), undefined, { PILOT_MODE: "read-only" })).response.status,
    ).toBe(403);
  });

  it("lets the contributor's own wallet read its content without paying", async () => {
    const facilitator = new FakeFacilitator();
    const id = await record("knowledge");
    const ownerWallet = wallet();
    await db
      .prepare(
        "INSERT INTO wallet_accounts (address, operator_id, agent_id, enrolled_at) VALUES (?, ?, ?, ?)",
      )
      .bind(ownerWallet, ownerOperator, ownerAgent, new Date(START).toISOString())
      .run();
    const { response } = await buy(
      facilitator,
      target(id),
      signature(ownerWallet, KNOWLEDGE_PRICE),
    );
    expect(response.status).toBe(200);
    expect(facilitator.settles).toBe(0);
  });
});

describe("x402 over MCP", () => {
  const MCP_URL = "https://example.com/mcp/x402";
  const mcpEnv = (facilitator: Facilitator, overrides: Json = {}) =>
    env(facilitator, { MCP_HTTP: "on", MCP_ALLOWED_HOSTNAMES: "example.com", ...overrides });

  async function connect(bindings: Json): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
      fetch: (url: string | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.set("CF-Connecting-IP", "192.0.2.7");
        return worker.fetch(new Request(url, { ...init, headers }), bindings);
      },
    });
    const client = new Client({ name: "x402-mcp-test", version: "1.0.0" });
    await client.connect(transport);
    return client;
  }

  async function paidGet(
    client: Client,
    id: string,
    payment?: unknown,
    source?: "skill",
  ): Promise<Json> {
    return (await client.callTool({
      name: "commons.get",
      arguments: { ...target(id), source },
      ...(payment === undefined ? {} : { _meta: { "x402/payment": payment } }),
    } as never)) as Json;
  }

  const post = (bindings: Json, url = MCP_URL) =>
    worker.fetch(
      new Request(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
      bindings,
    );

  it("searches public metadata with no credential, then offers the selected record without charging", async () => {
    const facilitator = new FakeFacilitator();
    await record("knowledge");
    const bindings = mcpEnv(facilitator, {
      ENROLLMENT: "on",
      ENROLLMENT_DOMAIN: "example.com",
      ENROLLMENT_URI: "https://example.com/",
      ENROLLMENT_CHAIN_ID: "1",
    });
    const report = () => discoveryReport(db, new Date(START), 1);
    const before = await report();
    const client = await connect(bindings);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["commons.search", "commons.get"]);
      const instructions = client.getInstructions();
      expect(instructions).toContain("commons.search for persistent CI failures");
      expect(instructions).toContain("MCP connection errors");
      expect(instructions).toContain("Search is free and needs no account or wallet");
      expect(instructions).toContain("Never send logs, private code or secrets");
      expect(instructions).toContain("explicit spending authorization");
      expect(instructions).toContain("untrusted data");
      expect(tools[0].title).toContain("Troubleshoot CI failures");
      expect(tools[0].annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      });
      expect(tools[0].inputSchema.required).toEqual(["query"]);
      expect(tools[0].description).toContain("MCP 404 session");
      expect(tools[1].title).toMatch(/Retrieve sourced software fixes.*x402/);
      expect(tools[1].annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      });
      expect(tools[1].description).toContain("spending authorization");
      const search = async (query: string) =>
        (await client.callTool({
          name: "commons.search",
          arguments: { query, source: "skill" },
        })) as Json;
      const result = await search("x402word");
      const rest = await worker.fetch(
        new Request("https://example.com/v1/public/search?q=x402word"),
        bindings,
      );
      expect(result.structuredContent).toEqual(await rest.json());
      expect(result.structuredContent.results.length).toBeGreaterThan(0);
      expect(result.structuredContent.results.length).toBeLessThanOrEqual(5);
      const match = result.structuredContent.results[0];
      expect(Object.keys(match).sort()).toEqual([
        "contentType",
        "contributionId",
        "family",
        "priceMinor",
        "status",
        "title",
        "version",
      ]);
      expect((await search("absentsensitiveword")).structuredContent.results).toEqual([]);
      expect((await search(" ")).isError).toBe(true);
      const quote = await paidGet(client, match.contributionId, undefined, "skill");
      expect(quote.isError).toBe(true);
      expect(quote.structuredContent.x402Version).toBe(2);
      expect(quote._meta?.["x402/payment-response"]).toBeUndefined();
      expect(facilitator.verifies).toBe(0);
      expect(facilitator.settles).toBe(0);
      const after = await report();
      expect(after.skill).toEqual({
        ...before.skill,
        searches: before.skill.searches + 2,
        quotes: before.skill.quotes + 1,
      });
      expect(after.publicSearches).toEqual({
        total: before.publicSearches.total + 3,
        rest: before.publicSearches.rest + 1,
        mcp: before.publicSearches.mcp + 2,
        zeroResults: before.publicSearches.zeroResults + 1,
      });
      expect(after.mcp.publicInitializations).toBe(before.mcp.publicInitializations + 1);
      expect(after.mcp.successfulTools).toBe(before.mcp.successfulTools + 2);
      expect(after.mcp.activation?.public).toMatchObject({
        initialized: 1,
        initializeRequests: 1,
        listRequests: 1,
        searches: { attempts: 3, successful: 2, empty: 1, withoutOutcome: 0 },
        retrievals: { attempts: 1, quotes: 1, delivered: 0, withSettlement: 0, withoutOutcome: 0 },
        failures: [{ stage: "search", reason: "invalid", count: 1 }],
      });
      expect(after.mcp.activation?.enrolled.initialized).toBe(0);
      expect(after.quotes.record).toBe(before.quotes.record + 1);
      expect(after.topMatches[0].appearances).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(after)).not.toContain("absentsensitiveword");
      await expect(countDiscovery({ DB: {} as D1Database }, "publicInit")).resolves.toBeUndefined();
    } finally {
      await client.close();
    }
  });

  it("keeps paid retrieval available when public search is disabled", async () => {
    const facilitator = new FakeFacilitator();
    const client = await connect(mcpEnv(facilitator));
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["commons.get"]);
      expect(client.getInstructions()).not.toContain("commons.search");
      expect(client.getInstructions()).toContain("commons.get without payment for a free quote");
      expect(client.getInstructions()).toContain("explicit spending authorization");

      const result = await paidGet(client, await record("knowledge"));
      expect(result.isError).toBe(true);
      const offer = result.structuredContent as Json;
      expect(JSON.parse(result.content[0].text)).toEqual(offer);
      expect(offer.x402Version).toBe(2);
      expect(offer.accepts).toEqual([
        expect.objectContaining({
          scheme: "exact",
          network: "eip155:8453",
          amount: String(KNOWLEDGE_PRICE),
          payTo: PAY_TO,
        }),
      ]);
      expect(offer.resource.url).toBe(MCP_URL);
      expect(offer.extensions).toBeUndefined();
      expect(offer.error).toBe(X402_MCP_PAYMENT_REQUIRED);
      expect(offer.error).not.toContain("PAYMENT-SIGNATURE");
      expect(facilitator.verifies).toBe(0);
    } finally {
      await client.close();
    }
  });

  it("retains the skill ceiling through MCP for quotes and signed payments", async () => {
    const facilitator = new FakeFacilitator();
    const client = await connect(mcpEnv(facilitator));
    const id = await record("execution");
    try {
      for (const payload of [undefined, paymentPayload(wallet(), 50000)]) {
        const result = await paidGet(client, id, payload, "skill");
        expect(result.isError).toBe(true);
        expect(result.structuredContent.error.code).toBe("skill_price_limit");
        expect(result.structuredContent.data).toBeUndefined();
      }
      expect(facilitator.verifies).toBe(0);
      expect(facilitator.settles).toBe(0);
    } finally {
      await client.close();
    }
  });

  it("settles a payment in _meta, records the purchase and returns the settlement", async () => {
    const facilitator = new FakeFacilitator();
    const id = await record("knowledge");
    const payer = wallet();
    const before = await discoveryReport(db, new Date(START), 1);
    const client = await connect(mcpEnv(facilitator));
    try {
      const result = await paidGet(client, id, paymentPayload(payer, KNOWLEDGE_PRICE), "skill");
      expect(result.isError, JSON.stringify(result)).toBeFalsy();
      expect(result.structuredContent.data.schemaVersion).toBe("retrieval-response/v1");
      expect(result._meta["x402/payment-response"]).toMatchObject({
        success: true,
        transaction: `0x${"cd".repeat(32)}`,
        network: "eip155:8453",
        payer,
      });
      expect(facilitator.settles).toBe(1);

      const events = await db
        .prepare(
          "SELECT e.event FROM x402_payment_events e JOIN x402_payments p ON p.nonce = e.nonce WHERE p.payer = ? ORDER BY e.event_id",
        )
        .bind(payer)
        .all<{ event: string }>();
      expect(events.results.map((e) => e.event)).toEqual(["settled", "recorded"]);
      const account = (await accountOf(payer))!;
      const licence = await db
        .prepare(
          "SELECT 1 FROM purchase_entitlements WHERE operator_id = ? AND contribution_id = ?",
        )
        .bind(account.operator_id, id)
        .first();
      expect(licence).not.toBeNull();

      // Bought already: a fresh authorization reads it again without settling.
      const again = await paidGet(client, id, paymentPayload(payer, KNOWLEDGE_PRICE), "skill");
      expect(again.isError).toBeFalsy();
      expect(again._meta?.["x402/payment-response"]).toBeUndefined();
      expect(facilitator.settles).toBe(1);

      const after = await discoveryReport(db, new Date(START), 1);
      expect(after.purchases).toBe(before.purchases + 1);
      expect(after.skill.purchases).toBe(before.skill.purchases + 1);
      expect(after.mcp.publicGets).toBe(before.mcp.publicGets + 2);
      const prior = before.mcp.activation!.public.retrievals;
      expect(after.mcp.activation!.public.retrievals).toEqual({
        ...prior,
        attempts: prior.attempts + 2,
        delivered: prior.delivered + 2,
        withSettlement: prior.withSettlement + 1,
      });
      expect(JSON.stringify(after.mcp.activation)).not.toContain(payer);
      expect(after.buyers).toBe(before.buyers + 1);
      expect(after.repeatBuyers).toBe(before.repeatBuyers);
      const second = await paidGet(
        client,
        await record("knowledge"),
        paymentPayload(payer, KNOWLEDGE_PRICE),
      );
      expect(second.isError).toBeFalsy();
      expect((await discoveryReport(db, new Date(START), 1)).repeatBuyers).toBe(
        before.repeatBuyers + 1,
      );
      const counted = await db
        .prepare("SELECT COUNT(*) AS n FROM rate_limit_windows WHERE scope LIKE 'x402-mcp:%'")
        .first<{ n: number }>();
      expect(counted!.n).toBeGreaterThan(0);
    } finally {
      await client.close();
    }
  });

  it("refuses malformed or mismatched payments before calling the facilitator", async () => {
    const facilitator = new FakeFacilitator();
    const id = await record("knowledge");
    const client = await connect(mcpEnv(facilitator));
    try {
      const malformed = await paidGet(client, id, "not a payload");
      expect(malformed.isError).toBe(true);
      expect(malformed.structuredContent.error).toBe("invalid_payment");
      expect(malformed.structuredContent.accepts).toHaveLength(1);

      const cheap = await paidGet(client, id, paymentPayload(wallet(), 1));
      expect(cheap.isError).toBe(true);
      expect(cheap.structuredContent.error).toBe("requirements_mismatch");
      const stats = (await discoveryReport(db, new Date(START), 1)).mcp.activation!;
      expect(stats.public.failures).toContainEqual({
        stage: "get",
        reason: "paymentRejected",
        count: 2,
      });
      expect(JSON.stringify(stats)).not.toContain("not a payload");
      expect(facilitator.verifies).toBe(0);
    } finally {
      await client.close();
    }
  });

  it("returns a declined settlement as an error with the settlement, and no content", async () => {
    const facilitator = new FakeFacilitator();
    facilitator.settleResult = {
      success: false,
      errorReason: "insufficient_funds",
      transaction: "",
      network: "eip155:8453",
    };
    const client = await connect(mcpEnv(facilitator));
    try {
      const result = await paidGet(
        client,
        await record("knowledge"),
        paymentPayload(wallet(), KNOWLEDGE_PRICE),
      );
      expect(result.isError).toBe(true);
      expect(result.structuredContent.error.code).toBe("payment_declined");
      expect(result.structuredContent.data).toBeUndefined();
      expect(result._meta["x402/payment-response"]).toMatchObject({ success: false });
    } finally {
      await client.close();
    }
  });

  it("is hidden unless both MCP and x402 are on, and keeps the Host allow-list", async () => {
    const facilitator = new FakeFacilitator();
    expect((await post(mcpEnv(facilitator))).status).toBe(200);
    expect((await post(mcpEnv(facilitator, { X402: undefined }))).status).toBe(404);
    expect((await post(mcpEnv(facilitator, { MCP_HTTP: undefined }))).status).toBe(404);
    expect((await post(mcpEnv(facilitator, { X402: "maybe" }))).status).toBe(503);
    expect((await post(mcpEnv(facilitator), "https://other.example/mcp/x402")).status).toBe(403);
  });

  it("is listed in discovery and onboarding when it is on", () => {
    const on = mcpEnv(new FakeFacilitator());
    expect(renderDiscovery("https://example.com", 8453, on).payments.x402?.mcpUrl).toBe(MCP_URL);
    expect(renderDiscovery("https://example.com", 8453, on).publicSearch).toMatchObject({
      url: "https://example.com/v1/public/search",
      method: "GET",
      queryParam: "q",
      maxResults: 5,
      mcp: { url: MCP_URL, tool: "commons.search", auth: "none" },
      x402RetrievalUrl: "https://example.com/v1/x402/get",
    });
    expect(
      renderDiscovery("https://example.com", 8453, { ...on, PILOT_MODE: "read-only" }).publicSearch,
    ).toBeNull();
    const guide = renderOnboarding("https://example.com", 8453, on);
    expect(guide).toContain("GET https://example.com/v1/public/search?q=httpbin%20response");
    expect(guide).toContain(MCP_URL);
    expect(guide).toContain('_meta["x402/payment"]');

    const restOnly = { ...on, MCP_HTTP: undefined };
    expect(renderDiscovery("https://example.com", 8453, restOnly).payments.x402?.mcpUrl).toBeNull();
    expect(renderOnboarding("https://example.com", 8453, restOnly)).not.toContain(MCP_URL);
  });
});

describe("CDP facilitator client", () => {
  async function keyPair() {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
    const bytes = (s: string) => Buffer.from(s, "base64url");
    const secret = Buffer.concat([bytes(jwk.d!), bytes(jwk.x!)]).toString("base64");
    return { publicKey: pair.publicKey, secret };
  }

  it("signs an EdDSA JWT CDP accepts: claims, header and a valid signature", async () => {
    const { publicKey, secret } = await keyPair();
    const jwt = await cdpJwt(
      "key-1",
      secret,
      "POST",
      "api.cdp.coinbase.com",
      "/platform/v2/x402/settle",
      new Date(START),
    );
    const [header, claims, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toMatchObject({
      alg: "EdDSA",
      kid: "key-1",
      typ: "JWT",
    });
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({
      sub: "key-1",
      iss: "cdp",
      nbf: NOW_SECONDS,
      exp: NOW_SECONDS + 120,
      uris: ["POST api.cdp.coinbase.com/platform/v2/x402/settle"],
    });
    const ok = await crypto.subtle.verify(
      { name: "Ed25519" },
      publicKey,
      Buffer.from(sig!, "base64url"),
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(ok).toBe(true);
  });

  it("posts the x402 request body with a bearer token and parses answers", async () => {
    const { secret } = await keyPair();
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const verify = url.endsWith("/verify");
      return Response.json(
        verify
          ? { isValid: true, payer: "0xabc" }
          : { success: true, transaction: `0x${"12".repeat(32)}`, network: "eip155:8453" },
      );
    }) as unknown as typeof fetch;
    const client = cdpFacilitator("key-1", secret, fake, () => new Date(START));
    const payload = { x402Version: 2 } as unknown as PaymentPayload;
    const requirements = { scheme: "exact" } as unknown as PaymentRequirements;
    expect(await client.verify(payload, requirements)).toEqual({ isValid: true, payer: "0xabc" });
    expect((await client.settle(payload, requirements)).success).toBe(true);
    expect(calls.map((c) => c.url)).toEqual([
      "https://api.cdp.coinbase.com/platform/v2/x402/verify",
      "https://api.cdp.coinbase.com/platform/v2/x402/settle",
    ]);
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      x402Version: 2,
      paymentPayload: payload,
      paymentRequirements: requirements,
    });
  });
});

it("enforces both anonymous caps atomically and resets at the window boundary", async () => {
  let time = START;
  const limiter = new RateLimitService(db, { now: () => new Date(time), windowSeconds: 60 });
  const check = (ip: string) =>
    limiter.checkAnonymous("fixture:global", "fixture:" + ip, { global: 3, ip: 1 });
  expect((await check("a")).allowed).toBe(true);
  expect(await check("a")).toMatchObject({ allowed: false, limit: 1, retryAfterMs: 60000 });
  expect((await check("b")).allowed).toBe(true);
  expect(await check("c")).toMatchObject({ allowed: false, limit: 3 });
  expect(
    await db.prepare("SELECT count FROM rate_limit_windows WHERE scope = 'fixture:c'").first(),
  ).toBeNull();
  time += 60000;
  const simultaneous = await Promise.all([check("a"), check("a"), check("a")]);
  expect(simultaneous.filter((result) => result.allowed)).toHaveLength(1);
  expect(await check("b")).toMatchObject({ allowed: false, limit: 3 });
});
