import { analyse } from "../src/registry/manager-signals";
import { X402_SAMPLE_TARGET } from "../src/payments/x402";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CredentialService } from "../src/identity/credentials";
import { IdentityRepository } from "../src/identity/repository";
import type { AgentId, OperatorId } from "../src/identity/types";
import { ContributionRegistry, type RegistryEnv } from "../src/registry/creation";
import { Ledger } from "../src/payments/ledger";
import { issueEarnings } from "../src/payments/earnings";
import { HTTPBIN_EXECUTION_SEED, HTTPBIN_KNOWLEDGE_SEED } from "../src/seed/httpbin";
import { NOTIFY_CRON, notifyNew, sendDigest } from "../src/notify/notifications";
import { collectContributorNotices } from "../src/registry/contributor-inbox";
import { buildDay, history, saveDay, utcDay } from "../src/registry/manager-history";
import { countDiscovery, countQuote } from "../src/registry/discovery-usage";
import { telegramOf } from "../src/notify/telegram";
import { runRemoteReview } from "../src/review/client";
import worker from "../src/index";
import { listVersion } from "./helpers/quality";

// Test-only placeholders, not real credentials.
const TOKEN = "test-only-Reviewer-Token-0123456789abcdefghijKLMNOP";
const BOT_TOKEN = `123456789:${"A".repeat(35)}`;
const START = Date.parse("2026-11-20T08:00:00.000Z");
const DAY = 86_400_000;

interface Actor {
  readonly agentId: AgentId;
  readonly operatorId: OperatorId;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

let proxy: PlatformProxy<RegistryEnv>;
let dir: string;
let db: D1Database;
let identity: IdentityRepository;
let credentials: CredentialService;
let registry: ContributionRegistry;
let owner: Actor;
let counter = 0;

/** Messages "delivered" to Telegram; `deliver` false makes delivery fail. */
const telegram = { sent: [] as string[], deliver: true };
const SEND = async (text: string) => {
  if (!telegram.deliver) return false;
  telegram.sent.push(text);
  return true;
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "worker-notifications-"));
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
  identity = new IdentityRepository(db);
  credentials = new CredentialService(db, { now: () => new Date(START) });
  registry = new ContributionRegistry(proxy.env, { now: () => new Date(START) });
  owner = await actor("Notify Owner", true);
}, 180_000);

afterAll(async () => {
  await proxy.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const env = (extra: Json = {}, atMs = START) =>
  ({
    DB: db,
    CONTENT_BUCKET: proxy.env.CONTENT_BUCKET,
    NOW: () => new Date(atMs),
    REVIEW_INTERFACE: "on",
    REVIEWER_ID: "pilot-reviewer",
    REVIEWER_TOKEN: TOKEN,
    NOTIFICATIONS: "telegram",
    TELEGRAM_SEND: SEND,
    // No network for the daily trigger's source re-checks.
    SOURCE_FETCHER: async () => new Response("", { status: 503 }),
    ...extra,
  }) as never;

async function actor(name: string, allowListed = false): Promise<Actor> {
  const operator = await identity.createOperator({ kind: "organization", displayName: name });
  if (allowListed) {
    await db
      .prepare("UPDATE operators SET contribution_allow_listed = 1 WHERE id = ?")
      .bind(operator.id)
      .run();
  }
  const agent = await identity.registerAgent(operator.id, { displayName: `${name} ${++counter}` });
  await credentials.issueCredential(agent.id, { label: name });
  return { agentId: agent.id, operatorId: operator.id };
}

const at = (ms = START) => new Date(ms).toISOString();
const hex = (n: number, width: number) => n.toString(16).padStart(width, "0");

async function enroll(a: Actor): Promise<string> {
  const address = `0x${hex(++counter, 40)}`;
  await db
    .prepare(
      "INSERT INTO wallet_accounts (address, operator_id, agent_id, enrolled_at) VALUES (?, ?, ?, ?)",
    )
    .bind(address, a.operatorId, a.agentId, at())
    .run();
  return address;
}

async function contribute(family: "knowledge" | "execution", listed: boolean): Promise<string> {
  const seed = family === "knowledge" ? HTTPBIN_KNOWLEDGE_SEED : HTTPBIN_EXECUTION_SEED;
  const created = await registry.createContribution(owner.agentId, {
    ...seed,
    title: `notifyword ${family} ${++counter}`,
  } as never);
  if (!created.ok) throw new Error(created.error.code);
  if (listed) await listVersion(proxy.env, created.contribution.id);
  return created.contribution.id;
}

async function deposit(a: Actor, from: string, amountMinor: number) {
  const txHash = `0x${hex(++counter, 64)}`;
  const funded = await new Ledger(db, () => new Date(START)).append([
    {
      idempotencyKey: `deposit:84532:${txHash}:0`,
      agentId: a.agentId,
      operatorId: a.operatorId,
      entryType: "operator_funding",
      amountMinor,
      currency: "USDC",
    },
  ]);
  if (!funded.ok) throw new Error(funded.error.code);
  await db
    .prepare(
      `INSERT INTO chain_deposits (chain_id, tx_hash, log_index, token_address, from_address,
         to_address, amount_minor, block_number, block_hash, ledger_entry_id, credited_at)
       VALUES (84532, ?, 0, ?, ?, ?, ?, 1, ?, ?, ?)`,
    )
    .bind(
      txHash,
      `0x${hex(1, 40)}`,
      from,
      `0x${hex(2, 40)}`,
      amountMinor,
      `0x${hex(1, 64)}`,
      funded.entries[0]!.entryId,
      at(),
    )
    .run();
}

/** A payout request for the operator's wallet; approved when asked. */
async function payout(a: Actor, destination: string, amountMinor: number, approved: boolean) {
  const held = await new Ledger(db, () => new Date(START)).append([
    {
      idempotencyKey: `payout-hold-${++counter}`,
      agentId: a.agentId,
      operatorId: a.operatorId,
      entryType: "reservation",
      amountMinor,
      currency: "USDC",
    },
  ]);
  if (!held.ok) throw new Error(held.error.code);
  const request = await db
    .prepare(
      `INSERT INTO payout_requests (operator_id, agent_id, destination, amount_minor, currency,
         reservation_entry_id, requested_at)
       VALUES (?, ?, ?, ?, 'USDC', ?, ?) RETURNING request_id`,
    )
    .bind(a.operatorId, a.agentId, destination, amountMinor, held.entries[0]!.entryId, at())
    .first<{ request_id: number }>();
  if (approved) {
    await db
      .prepare(
        `INSERT INTO payout_events (request_id, event, reason, set_by, created_at)
         VALUES (?, 'approved', 'policy', 'test', ?)`,
      )
      .bind(request!.request_id, at())
      .run();
  }
  return request!.request_id;
}

const message = () => telegram.sent.at(-1) ?? "";

describe("Telegram settings", () => {
  it("is off unless configured, and invalid without a well-formed token and chat ID", () => {
    expect(telegramOf({}).mode).toBe("off");
    expect(telegramOf({ NOTIFICATIONS: "off" }).mode).toBe("off");
    expect(telegramOf({ NOTIFICATIONS: "email" }).mode).toBe("invalid");
    expect(telegramOf({ NOTIFICATIONS: "telegram", TELEGRAM_CHAT_ID: "42" }).mode).toBe("invalid");
    expect(
      telegramOf({
        NOTIFICATIONS: "telegram",
        TELEGRAM_BOT_TOKEN: BOT_TOKEN,
        TELEGRAM_CHAT_ID: "x",
      }).mode,
    ).toBe("invalid");
    expect(
      telegramOf({ NOTIFICATIONS: "telegram", TELEGRAM_BOT_TOKEN: "abc", TELEGRAM_CHAT_ID: "42" })
        .mode,
    ).toBe("invalid");
    expect(
      telegramOf({
        NOTIFICATIONS: "telegram",
        TELEGRAM_BOT_TOKEN: BOT_TOKEN,
        TELEGRAM_CHAT_ID: "-100123",
      }).mode,
    ).toBe("on");
  });

  it("sends nothing while off", async () => {
    await contribute("knowledge", false);
    expect(await notifyNew(db, { NOTIFICATIONS: "off" })).toEqual({ status: "off", items: 0 });
    await worker.scheduled({ cron: NOTIFY_CRON }, env({ NOTIFICATIONS: undefined }));
    expect(telegram.sent).toEqual([]);
  });
});

describe("new-item notifications", () => {
  let buyer: Actor;
  let wallet: string;
  let executionId: string;
  let dueRequest: number;

  it("announces the owner's work on the first run and records existing activity silently", async () => {
    buyer = await actor("Notify Buyer");
    wallet = await enroll(buyer);
    await deposit(buyer, wallet, 5_000_000);
    const knowledgeId = await contribute("knowledge", false);
    executionId = await contribute("execution", true);
    dueRequest = await payout(buyer, wallet, 1_000_000, true);

    await worker.scheduled({ cron: NOTIFY_CRON }, env());
    expect(telegram.sent).toHaveLength(1);
    const text = message();
    expect(text).toContain("Manual payments due from you (1)");
    expect(text).toContain(`#${dueRequest}: send 1 USDC to ${wallet}`);
    expect(text).toContain(`payout-sent ${dueRequest} <txHash>`);
    expect(text).toContain(`validate ${executionId} 1`);
    expect(text).toContain(`inspect ${knowledgeId} 1`);
    // Existing activity is not announced on the first run.
    expect(text).not.toContain("Deposits credited");
    expect(text).not.toContain("New operators");
    expect(text).not.toContain(TOKEN);

    // Nothing new: nothing is sent again.
    expect((await notifyNew(db, env() as never)).status).toBe("nothing");
    await worker.scheduled({ cron: NOTIFY_CRON }, env());
    expect(telegram.sent).toHaveLength(1);
  });

  it("announces new activity once, and retries after a failed delivery", async () => {
    const verifier = await actor("Notify Verifier");
    const verifierWallet = await enroll(verifier);
    await deposit(verifier, verifierWallet, 2_000_000);
    const waiting = await payout(verifier, verifierWallet, 1_000_000, false);
    await db
      .prepare(
        `INSERT INTO needs_reports (id, operator_id, agent_id, fingerprint, category, summary,
           desired_outcome, search_terms_json, created_at, last_reported_at, expires_at)
         VALUES (?, ?, ?, ?, 'missing_information', 'notifyword rate limits for an API',
           'A reference', '["rate limits"]', ?, ?, ?)`,
      )
      .bind(
        `need-${++counter}`,
        verifier.operatorId,
        verifier.agentId,
        "c".repeat(64),
        at(),
        at(),
        at(START + 90 * DAY),
      )
      .run();
    // The platform validated the recipe and the verifier reported a successful run: verified,
    // and the verifier earns the reward.
    await db.batch([
      db
        .prepare(
          `INSERT INTO platform_validations (contribution_id, version, action, note, set_by,
             created_at) VALUES (?, 1, 'validate', 'checked', 'pilot-reviewer', ?)`,
        )
        .bind(executionId, at()),
      db
        .prepare(
          `INSERT INTO feedback_reports (consumer_operator_id, agent_id, contribution_id, version,
             dimension, assessment_json) VALUES (?, ?, ?, 1, 'outcome', ?)`,
        )
        .bind(
          verifier.operatorId,
          verifier.agentId,
          executionId,
          JSON.stringify({ finding: "success", observedAt: at(), steps: [] }),
        ),
      db
        .prepare(
          `INSERT INTO version_trust (contribution_id, version, source_status, verified, updated_at)
           VALUES (?, 1, 'none', 1, ?)
           ON CONFLICT (contribution_id, version) DO UPDATE SET verified = 1`,
        )
        .bind(executionId, at()),
    ]);
    await issueEarnings(db, executionId, 1, () => new Date(START), { rewards: true });
    const reward = await db
      .prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE entry_type = 'task_earning'")
      .first<{ n: number }>();
    expect(reward?.n).toBe(1);

    telegram.deliver = false;
    expect((await notifyNew(db, env() as never)).status).toBe("failed");
    expect(telegram.sent).toHaveLength(1);
    telegram.deliver = true;

    await worker.scheduled({ cron: NOTIFY_CRON }, env());
    expect(telegram.sent).toHaveLength(2);
    const text = message();
    expect(text).toContain("Verified by an external operator (1)");
    expect(text).toContain(`verified by operator ${verifier.operatorId}; reward 0.025 USDC earned`);
    expect(text).toContain("New outcome and accuracy reports (1)");
    expect(text).toContain(`outcome success, from operator ${verifier.operatorId}`);
    expect(text).toContain("Payouts waiting for the operator's wallet approval (1)");
    expect(text).toContain(`#${waiting}: 1 USDC`);
    expect(text).toContain("Deposits credited (1)");
    expect(text).toContain("2 USDC from operator");
    expect(text).toContain("New operators (1)");
    expect(text).toContain("New needs reports (1)");
    expect(text).toContain("missing_information: notifyword rate limits");
    // Already announced: the due payout and the validation are not repeated.
    expect(text).not.toContain("Manual payments due");
    expect(text).not.toContain("waiting for your validation");

    await worker.scheduled({ cron: NOTIFY_CRON }, env());
    expect(telegram.sent).toHaveLength(2);
    // The record is append-only.
    await expect(db.prepare("DELETE FROM notifications_sent").run()).rejects.toThrow(/append-only/);
  });

  it("sends a daily summary with what is still waiting and the reconciliation result", async () => {
    await db
      .prepare(
        `INSERT INTO mcp_daily_counts(day,endpoint,stage,outcome,count) VALUES
     ('2026-11-19','public','list','request',90),
     ('2026-11-20','public','list','request',8),
     ('2026-11-20','public','get','request',3),
     ('2026-11-20','public','get','quote',1),
     ('2026-11-20','public','get','settled',1),
     ('2026-11-20','public','get','paymentRejected',1),
     ('2026-11-20','enrolled','transport','auth',5)`,
      )
      .run();
    await db
      .prepare(
        "UPDATE mcp_daily_counts SET auth_missing=2,auth_rejected=1 WHERE day='2026-11-20' AND endpoint='enrolled' AND outcome='auth'",
      )
      .run();
    await db
      .prepare(
        `INSERT INTO mcp_daily_counts(day,endpoint,stage,outcome,count)
      VALUES ('2026-11-21','public','list','request',777)`,
      )
      .run();
    await db
      .prepare(
        "INSERT INTO usage_daily_counts VALUES ('2026-11-20','search',2),('2026-11-21','search',99)",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO wallet_accounts (address,operator_id,agent_id,enrolled_at) VALUES (?,?,?,?)",
      )
      .bind("0x" + hex(++counter, 40), owner.operatorId, owner.agentId, "2026-11-21T00:00:00Z")
      .run();
    const tick = () => worker.scheduled({ cron: "17 3 * * *" }, env({}, START + DAY));
    await tick();
    const text = message();
    expect(text).toContain("tools/list 8");
    expect(text).toContain("Searches 2, retrievals 0");
    expect(text).toContain("Owner priorities");
    expect(text).toContain("Coverage this week 1/7");
    const before = telegram.sent.length;
    await tick();
    expect(telegram.sent).toHaveLength(before);
    const h = await history(db, new Date(START + DAY), 7);
    expect(h).toMatchObject({
      delta: null,
      current: { coveredDays: 1, totals: null },
      lastDay: {
        delivery: "sent",
        day: "2026-11-20",
        gross: { newOperators: 2, depositsMinor: 7000000 },
        discovery: { mcp: { activation: { public: { listRequests: 8 } } } },
      },
    });
    for (const privateValue of [TOKEN, wallet, owner.agentId, owner.operatorId, "notifyword"])
      expect(JSON.stringify(h)).not.toContain(privateValue);
    expect(text).toContain("Read attempts 3, delivered 1, quotes 1, with settlement 1");
    expect(text).toContain("get/paymentRejected 1");
    expect(text).toContain("MCP 401s 5, missing header 2, rejected header 1, unclassified 2");
    expect(text).toContain("transport/auth 5");
    expect(text.startsWith("Agent Commons: daily summary")).toBe(true);
    expect(text).toContain("Manager signals");
    expect(text).toContain("Full reads");
    expect(text).toContain("Execution retests overdue");
    expect(text).toContain("Public searches 0");
    expect(text).toContain("sample probes 0");
    expect(text).toContain(`Activity for ${at(START).slice(0, 10)} (UTC)`);
    expect(text).toContain("Deposits 7 USDC");
    expect(text).toContain("verification rewards 0.025 USDC");
    expect(text).toContain("New operators 2");
    expect(text).toContain(`Payouts to send 1 (1 USDC)`);
    expect(text).toContain("Payouts awaiting operator approval 1");
    expect(text).toMatch(/Reconciliation/);
  });
});

it("uses the second daily slot solely for due sources, even on a repeated tick", async () => {
  const id = await contribute("knowledge", true);
  const counts = async () =>
    db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM manager_days) AS days, (SELECT COUNT(*) FROM reconciliation_runs) AS runs,
    (SELECT COUNT(*) FROM ledger_entries) AS entries, (SELECT COUNT(*) FROM notifications_sent) AS announcements`,
      )
      .first();
  const before = await counts();
  const sent = telegram.sent.length;
  const trigger = { cron: "17 15 * * *" };
  const bindings = env({}, START + 2 * DAY);
  await worker.scheduled(trigger, bindings);
  await worker.scheduled(trigger, bindings);
  expect(
    await db
      .prepare("SELECT COUNT(*) AS n FROM source_checks WHERE contribution_id=?")
      .bind(id)
      .first("n"),
  ).toBe(1);
  expect(await counts()).toEqual(before);
  expect(telegram.sent).toHaveLength(sent);
});

describe("notify review command", () => {
  const notify = (body: Json, extra: Json = {}) =>
    worker.fetch(
      new Request("https://example.com/v1/review/notify", {
        method: "POST",
        headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      env(extra),
    );

  it("sends a test message, runs the jobs on demand and reports the configuration", async () => {
    const test = await notify({});
    expect(test.status).toBe(200);
    expect(await test.json()).toMatchObject({
      schemaVersion: "notify-result/v1",
      action: "test",
      status: "sent",
    });
    expect(message()).toContain("test notification");
    expect(((await (await notify({ action: "now" })).json()) as Json).status).toBe("nothing");
    expect(((await (await notify({ action: "digest" })).json()) as Json).status).toBe("sent");
    expect(message()).toContain("daily summary");
    expect(message()).toContain("Manual preview");
    expect(
      await db.prepare("SELECT count(*) AS n FROM manager_days WHERE day='2026-11-19'").first("n"),
    ).toBe(0);

    expect((await notify({ action: "nope" })).status).toBe(400);
    expect((await notify({}, { NOTIFICATIONS: undefined })).status).toBe(409);
    const invalid = await notify({}, { TELEGRAM_SEND: undefined });
    expect(invalid.status).toBe(503);
    telegram.deliver = false;
    expect((await notify({})).status).toBe(502);
    telegram.deliver = true;
  });

  it("is available from the remote review client", async () => {
    const seen: Json[] = [];
    const fake = (async (url: URL, init?: RequestInit) => {
      seen.push({ path: new URL(url).pathname, body: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;
    const options = { baseUrl: "https://commons.example.org", token: TOKEN };
    expect((await runRemoteReview(["notify"], options, fake)).exitCode).toBe(0);
    expect((await runRemoteReview(["notify", "now"], options, fake)).exitCode).toBe(0);
    expect((await runRemoteReview(["notify", "later"], options, fake)).exitCode).not.toBe(0);
    expect(seen).toEqual([
      { path: "/v1/review/notify", body: { action: "test" } },
      { path: "/v1/review/notify", body: { action: "now" } },
    ]);
  });
});

describe("private daily history", () => {
  it("removes marked activity while retaining gross counts and keeps the next day out", async () => {
    const now = () => new Date("2026-12-31T23:59:59.999Z");
    await countDiscovery({ DB: db, NOW: now }, "restSearch", [], true);
    await countDiscovery({ DB: db, NOW: now }, "mcpSearch", [], false);
    await countDiscovery({ DB: db, NOW: now }, "enrolledTool", undefined, true);
    await countQuote(db, now(), null, true, false);
    await countDiscovery({ DB: db, NOW: () => new Date("2027-01-01T00:00:00Z") }, "mcpSearch", []);
    const snapshot = await buildDay(db, new Date("2027-01-01T03:17:00Z"), undefined);
    expect(snapshot).toMatchObject({
      day: "2026-12-31",
      discovery: {
        publicSearches: { total: 2, zeroResults: 2 },
        quotes: { sample: 1 },
        mcp: { successfulTools: 2 },
      },
      filtered: {
        publicSearches: 1,
        emptySearches: 1,
        markedSearches: 1,
        markedQuotes: 1,
        sampleProbes: 0,
        successfulTools: 1,
      },
    });
  });

  it("retains failed and disabled deliveries and never claims a day twice", async () => {
    const now = () => new Date("2027-03-05T03:17:00Z");
    const off = await sendDigest(db, {}, now, {});
    expect(off.status).toBe("off");
    const later = () => new Date("2027-03-06T03:17:00Z");
    let attempts = 0;
    const tick = () =>
      sendDigest(
        db,
        {
          NOTIFICATIONS: "telegram",
          TELEGRAM_SEND: async () => {
            attempts++;
            return false;
          },
        },
        later,
        {},
      );
    expect((await Promise.all([tick(), tick()])).map((r) => r.status).sort()).toEqual([
      "failed",
      "nothing",
    ]);
    expect(attempts).toBe(1);
    expect((await history(db, later(), 1)).lastDay?.delivery).toBe("failed");
    expect((await history(db, later(), 1, "2027-03-04")).lastDay?.delivery).toBe("off");
    await expect(db.prepare("UPDATE manager_days SET snapshot=snapshot").run()).rejects.toThrow(
      /immutable/,
    );
  });

  it("compares adjacent complete periods across leap day, separates gauges and restricts labels", async () => {
    const at = new Date("2028-03-02T03:17:00Z");
    const day = await buildDay(db, at, undefined);
    const insert = db.prepare("INSERT INTO manager_days VALUES (?,?,?,'sent')");
    for (let i = 0; i < 180; i += 30) {
      await db.batch(
        Array.from({ length: 30 }, (_, j) => {
          const d = utcDay(at, -1 - i - j);
          const data = { ...day, day: d, gross: { ...day.gross, purchases: i + j === 0 ? 5 : 1 } };
          return insert.bind(d, at.toISOString(), JSON.stringify(data));
        }),
      );
    }
    await db
      .prepare(
        `INSERT INTO manager_events VALUES
        ('2028-03-01T09:00:00.000Z','deployment','pr-50'),
        ('2028-02-29T09:00:00.000Z','decision','trial search'),
        ('2028-03-03T09:00:00.000Z','decision','later')`,
      )
      .run();
    await expect(
      db
        .prepare("INSERT INTO manager_events(kind,label) VALUES ('decision','https://private')")
        .run(),
    ).rejects.toThrow();
    for (const days of [1, 7, 30, 90] as const) {
      const r = await history(db, at, days);
      expect(r.current.totals?.purchases).toBe(days + 4);
      expect(r.previous.totals?.purchases).toBe(days);
      expect(r.delta?.purchases).toBe(4);
      expect(r.current.totals).not.toHaveProperty("buyers");
      expect(r.current.totals).not.toHaveProperty("pendingReviews");
      expect(r.untrustedEvents).toHaveLength(2);
    }
    expect((await history(db, at, 7, "2028-02-29")).untrustedEvents).toHaveLength(1);
    expect(await saveDay(db, day, "off")).toBe(false);
    expect((await history(db, at, 90, "2028-02-29")).delta).toBeNull();
  });

  it("separates seed notices and contributions without losing uncollected milestones", async () => {
    await contribute("knowledge", true);
    await collectContributorNotices(db);
    await contribute("knowledge", true);
    await db
      .prepare("INSERT INTO pilot_capacity_exempt_operators VALUES (?,'seed',?)")
      .bind(owner.operatorId, at())
      .run();
    const s = await buildDay(db, new Date(START + DAY), undefined);
    expect(s.work.awaitingCollection).toBeGreaterThan(0);
    expect(s.work.seedUnacknowledged).toBeGreaterThan(0);
    expect(s.work.unacknowledgedNotices).toBe(
      s.work.seedUnacknowledged + s.work.otherUnacknowledged,
    );
    expect(s.gross.nonSeedVersions).toBe(0);
    expect(s.gross.newVersions).toBeGreaterThan(0);
  });
});

describe("manager signals", () => {
  it("compares consecutive windows, suppresses repeats, flags worsening and records recovery", async () => {
    const day = await buildDay(db, new Date("2027-05-22T03:17:00Z"), undefined);
    const inputs = day.intelligence!;
    expect(inputs.engagement).not.toBeNull();
    expect(inputs.demand).not.toBeNull();
    expect(inputs.reads?.observed).toBe(0);
    const base = {
      ...day,
      reconciliation: { ok: true, at: day.capturedAt, alerts: [] },
      work: {
        ...day.work,
        sourceIssues: 0,
        payoutsToSend: 0,
        payoutApprovals: 0,
        pendingReviews: 0,
        platformTestsDue: 0,
        executionReviewsOverdue: 0,
        executionReviewsDueSoon: 0,
        openNeedGroups: 0,
        awaitingCollection: 0,
      },
      filtered: {
        ...day.filtered!,
        testCoverageEstablished: true,
        publicSearches: 20,
        emptySearches: 1,
      },
    };
    const past = Array.from({ length: 7 }, (_, i) => ({
      delivery: "sent",
      snapshot: { ...base, day: utcDay(new Date(base.day), -i - 1), intelligence: null },
    }));
    const current = { ...base, filtered: { ...base.filtered, emptySearches: 5 } };
    const maintenance = analyse(
      { ...base, work: { ...base.work, executionReviewsOverdue: 4, executionReviewsDueSoon: 2 } },
      past,
      inputs,
    );
    expect(maintenance.findings.map((x) => x.key)).toEqual(["retests-overdue", "retests-soon"]);
    const first = analyse(current, past, inputs);
    expect(first).toMatchObject({
      baselineDays: 7,
      findings: [{ key: "empty", state: "new", confidence: "medium" }],
    });
    expect(first.priorities[0]).toContain("7/140");
    expect(analyse(current, past.slice(1), inputs).findings.map((x) => x.key)).toEqual(["history"]);
    expect(
      analyse(
        { ...current, filtered: { ...current.filtered, publicSearches: 2, emptySearches: 2 } },
        past,
        inputs,
      ).findings.map((x) => x.key),
    ).toEqual(["traffic-drop"]);
    expect(
      analyse(
        { ...current, filtered: { ...current.filtered, publicSearches: 50 } },
        past,
        inputs,
      ).findings.map((x) => x.key),
    ).toEqual(["traffic-surge"]);
    const next = { ...current, day: utcDay(new Date(base.day), 1) };
    const saved = [{ snapshot: { ...current, intelligence: first }, delivery: "sent" }, ...past];
    const follow = (emptySearches: number) =>
      analyse({ ...next, filtered: { ...next.filtered, emptySearches } }, saved, inputs);
    expect(follow(5)).toMatchObject({
      priorities: [],
      findings: [{ state: "ongoing", since: base.day }],
    });
    const failed = analyse(
      next,
      [{ snapshot: saved[0]!.snapshot, delivery: "failed" }, ...past],
      inputs,
    );
    expect(failed.priorities.some((x) => x.includes("empty"))).toBe(true);
    expect(failed.priorities.some((x) => x.includes("Telegram"))).toBe(true);
    expect(follow(9)).toMatchObject({ findings: [{ state: "worsened" }] });
    expect(follow(9).priorities).toHaveLength(1);
    expect(follow(0)).toMatchObject({ findings: [{ state: "resolved" }] });
    expect(analyse({ ...next, filtered: null }, saved, inputs).findings).toContainEqual(
      expect.objectContaining({ key: "empty", state: "unknown" }),
    );
    const alerts = analyse(
      {
        ...next,
        reconciliation: null,
        work: { ...base.work, pendingReviews: 5, sourceIssues: 3, platformTestsDue: 4 },
      },
      saved,
      inputs,
    );
    expect(alerts.priorities).toHaveLength(3);
    expect(alerts.priorities[0]).toContain("missing reconciliation");
  });
  it("keeps recurring categories and exact non-sample versions private, excluding marked traffic", async () => {
    const id = await contribute("knowledge", true);
    for (const day of ["2027-05-26", "2027-05-27"]) {
      await db.batch([
        db
          .prepare("INSERT INTO search_gap_counts VALUES (?,'weak','mcp','node','dependency',0,2)")
          .bind(day),
        db
          .prepare(
            "INSERT INTO search_gap_counts VALUES (?,'empty','rest','http','rateLimit',1,30)",
          )
          .bind(day),
        db.prepare("INSERT INTO demand_daily_counts VALUES (?,'empty','mcp','',0,0,2)").bind(day),
        db
          .prepare("INSERT INTO demand_daily_counts VALUES (?,'empty','python','',0,1,50)")
          .bind(day),
        db.prepare("INSERT INTO demand_daily_counts VALUES (?,'quote','',?,1,0,6)").bind(day, id),
        db
          .prepare("INSERT INTO demand_daily_counts VALUES (?,'quote','',?,1,0,30)")
          .bind(day, X402_SAMPLE_TARGET.contributionId),
      ]);
    }
    const date = new Date("2027-05-28T03:17:00Z");
    const s = await buildDay(db, date, undefined);
    expect(s.intelligence?.demand).toMatchObject({
      topics: [{ topic: "mcp", misses: 4, days: 2 }],
      gapBreakdown: {
        groups: [
          { channel: "mcp", topic: "node", problem: "dependency", empty: 0, weak: 4, days: 2 },
        ],
        truncated: false,
      },
      quotedWithoutFilteredSale: [{ contributionId: id, version: 1, quotes: 12, days: 2 }],
    });
    expect(s.intelligence?.findings.map((x) => x.key)).toContain("gap");
    await saveDay(db, s, "off");
    const h = await history(db, date, 1);
    expect(h.recentChanges.map((x) => x.key)).toContain("quotes");
    expect(h.readEconomics?.complete).toBe(true);
    expect(JSON.stringify(h)).not.toContain(owner.operatorId);
    expect(JSON.stringify(h)).not.toContain("notifyword");
    expect((await history(db, date, 7)).readEconomics).toBeNull();
  });
});
