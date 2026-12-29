import { observeMcp, type McpActivity } from "./registry/mcp-activity";
import { CredentialService } from "./identity/credentials";
import type { AgentId, OperatorId } from "./identity/types";
import { ContributionSearch } from "./registry/search";
import { budgetDiscoveryResponse } from "./registry/discovery-budget";
import { ContributionRetriever } from "./registry/retrieval";
import {
  QualityStateStore,
  searchQualityLabel,
  versionQualityLabel,
} from "./registry/quality-state";
import {
  isPlatformTested,
  refreshTrustBestEffort,
  toTrustSummary,
  trustKey,
  TrustStore,
} from "./registry/trust";
import { SourceChecker, type SourceFetcher } from "./registry/source-check";
import { issueEarnings } from "./payments/earnings";
import { accountView } from "./payments/platform";
import { settleDue } from "./payments/settlement";
import { reconcile, recordRun, type ReconciliationReport } from "./payments/reconcile";
import { NOTIFY_CRON, notifyNew, sendDigest } from "./notify/notifications";
import { ChainReader, httpRpc, type RpcCall } from "./payments/chain";
import { depositConfigOf } from "./payments/config";
import { MIN_PAYOUT_MINOR, PayoutService } from "./payments/payouts";
import { DepositService, MIN_DEPOSIT_MINOR, TX_HASH } from "./payments/deposits";
import {
  PAID_PRICE_LIST,
  PILOT_PRICE_LIST,
  priceFor,
  versionPrice,
  type PriceList,
} from "./payments/pricing";
import {
  paymentsOn,
  REFUSING_PROVIDER,
  resolvePaymentsMode,
  SANDBOX_PROVIDER,
  type PaymentProvider,
} from "./payments/provider";
import { PurchaseService, type PaymentMethod } from "./payments/purchase";
import {
  decodePaymentSignature,
  encodeHeader,
  matchPayment,
  paymentRequiredBody,
  payerAccount,
  requirementsFor,
  X402Payments,
  X402_GET_PATH,
  X402_SAMPLE_TARGET,
  X402Provider,
  x402ConfigOf,
  type VerifyResult,
  type X402Env,
} from "./payments/x402";
import type { ConditionalRetrievalResponse } from "./registry/retrieval-conditional";
import type { RetrievalResponse } from "./registry/retrieval-response";
import { ContributionRegistry, type CreationError, type VersionError } from "./registry/creation";
import { FeedbackRegistry } from "./registry/feedback";
import { countDiscovery, countSkill, countQuote, SKILL_HEADER } from "./registry/discovery-usage";
import { observeRead } from "./registry/manager-reads";
import { recordUsage } from "./registry/usage";
import { RateLimitService, DEFAULT_RATE_LIMITS } from "./rate-limit";
import {
  DEFAULT_NEEDS_OPERATOR_DAILY_LIMIT,
  NEEDS_LIMITS,
  NeedsIntake,
  validateNeedsReport,
} from "./registry/needs";
import { handleManager, MANAGER_PATH } from "./mcp/manager";
import { handleReview, REVIEW_PATH_PREFIX, type ReviewEnv } from "./review/routes";
import {
  ENROLL_PATH_PREFIX,
  handleEnrollment,
  resolveEnrollmentConfig,
  type EnrollmentEnv,
} from "./enrollment/routes";
import { handleEnrollmentPage } from "./enrollment/page";
import { handleOperatorPage } from "./enrollment/operator-page";
import { handleMcpHttp, readBoundedText, MCP_PATH, type McpHttpEnv } from "./mcp/http";
import { handleX402McpHttp, X402_MCP_PATH } from "./mcp/x402";
import { handleDiscovery } from "./onboarding/discovery";
import { handleBoard } from "./home/board";
import { handleSkill } from "./home/skill";
import { publicPreflight, publicResponse } from "./home/public-cors";
import { handleCatalog } from "./home/catalog";
import { handleHome } from "./home/page";
import type { PublicContactEnv } from "./home/public-contact";
import { handleGuide } from "./home/guides";
import { handleRobots } from "./home/robots";
import { handlePublicSearch, PUBLIC_SEARCH_PATH, publicSearchConfigOf } from "./home/public-search";
import { handleOnboarding, withOnboardingHint } from "./onboarding/document";
import { observe, TEST_HEADER } from "./registry/demand";
import { handleSellerFile, type SellerEnv } from "./onboarding/sellers";
import { ContributorInbox, collectContributorNotices } from "./registry/contributor-inbox";
import { NeedsInbox } from "./registry/needs-inbox";
import { resolvePilotMode } from "./pilot/mode";

/**
 * Private one-shot marker set only by the `/mcp` gate on a fresh per-request bindings object after
 * it has already verified the credential and charged the shared limiter for that MCP request. The
 * first tool dispatch by the same agent consumes it instead of charging again. It is a module
 * symbol, so request data can never set it.
 */
const MCP_PRECHARGE = Symbol("mcp-precharge");
interface McpPrecharge {
  readonly agentId: string;
  used: boolean;
}

interface WorkerEnv
  extends PublicContactEnv, ReviewEnv, EnrollmentEnv, McpHttpEnv, X402Env, SellerEnv {
  readonly [MCP_PRECHARGE]?: McpPrecharge;
  readonly DB?: D1Database;
  readonly CONTENT_BUCKET?: R2Bucket;
  readonly EXECUTION_DOMAIN_POLICY_JSON?: string;
  readonly KNOWLEDGE_PERMISSION_POLICY_JSON?: string;
  readonly NEEDS_INTAKE?: string;
  readonly NEEDS_INTAKE_OPERATOR_DAILY_LIMIT?: number | string;
  readonly NOW?: () => Date;
  readonly PILOT_MODE?: string;
  readonly RATE_LIMIT_AGENT_LIMIT?: number | string;
  readonly RATE_LIMIT_OPERATOR_LIMIT?: number | string;
  readonly RATE_LIMIT_WINDOW_SECONDS?: number | string;
  /** Test injection for scheduled source re-checks; never set from configuration. */
  readonly SOURCE_FETCHER?: SourceFetcher;
  /** Purchases: "off" (default), "sandbox" (test provider) or "live" (USDC balance only). */
  readonly PAYMENTS?: string;
  /** Test injection for the payment provider; never set from configuration. */
  readonly PAYMENT_PROVIDER?: PaymentProvider;
  /** Test injection for prices; never set from configuration. */
  readonly PRICE_LIST?: PriceList;
  /** USDC deposits: "base-sepolia" (sandbox or live) or "base" (live only); see config.ts. */
  readonly DEPOSITS?: string;
  /** The platform's public deposit address (never a key). */
  readonly DEPOSIT_ADDRESS?: string;
  /** Optional JSON-RPC endpoint for the deposit network; defaults to the public one. */
  readonly BASE_RPC_URL?: string;
  /** Test injection for the chain reader; never set from configuration. */
  readonly CHAIN_RPC?: RpcCall;
}

/** Paid prices apply only while payments are on; otherwise everything is free. */
const pricesOf = (env: WorkerEnv): PriceList =>
  env.PRICE_LIST ?? (paymentsOn(env.PAYMENTS) ? PAID_PRICE_LIST : PILOT_PRICE_LIST);

function httpError(
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
  headers?: Headers,
) {
  const body: Record<string, unknown> = {
    error: {
      code,
      message,
    },
  };
  if (details !== undefined) (body.error as Record<string, unknown>).details = details;
  return Response.json(body, { status, headers });
}

function coercePositiveInteger(value: number | string | undefined, fallback: number): number {
  const candidate = typeof value === "string" ? Number(value) : value;
  if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate <= 0) {
    return fallback;
  }
  return candidate;
}

function requirePositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

async function parseJsonBody(
  request: Request,
  allowEmpty = false,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  try {
    const text = await request.text();
    if (!text.trim()) {
      if (allowEmpty) return { ok: true, value: {} };
      return {
        ok: false,
        response: httpError(400, "invalid_request", "Request body is required."),
      };
    }
    const value = JSON.parse(text) as unknown;
    return { ok: true, value };
  } catch {
    return {
      ok: false,
      response: httpError(400, "invalid_request", "Request body must be valid JSON."),
    };
  }
}

function toBearerToken(request: Request): string | null {
  const auth = request.headers.get("Authorization");
  if (!auth) return null;
  if (!auth.startsWith("Bearer ")) return null;
  const token = auth.slice("Bearer ".length).trim();
  return token.length > 0 ? token : null;
}

type AuthenticatedActor = { readonly agentId: AgentId; readonly operatorId: OperatorId };
type AuthorizationResult =
  | { readonly ok: true; readonly actor: AuthenticatedActor }
  | { readonly ok: false; readonly response: Response };

async function authenticateAndRateLimit(
  request: Request,
  env: WorkerEnv,
  operation:
    | "Search"
    | "Retrieval"
    | "Contribution"
    | "Feedback"
    | "Needs intake"
    | "Agent inbox"
    | "Preview"
    | "Purchase"
    | "Account"
    | "Deposit"
    | "Payout"
    | "MCP access",
): Promise<AuthorizationResult> {
  if (!env.DB) {
    return {
      ok: false,
      response: httpError(500, "internal_error", `${operation} is unavailable.`),
    };
  }

  const token = toBearerToken(request);
  if (!token) {
    return { ok: false, response: httpError(401, "unauthorized", "Authentication required.") };
  }

  const now = env.NOW ?? (() => new Date());
  const verification = await new CredentialService(env.DB, { now }).verifyCredential(token);
  if (!verification.ok) {
    return { ok: false, response: httpError(401, "unauthorized", "Authentication required.") };
  }

  const precharge = env[MCP_PRECHARGE];
  if (precharge && !precharge.used && precharge.agentId === verification.agentId) {
    precharge.used = true;
    return {
      ok: true,
      actor: { agentId: verification.agentId, operatorId: verification.operatorId },
    };
  }

  const limiter = new RateLimitService(env.DB, {
    agentLimit: coercePositiveInteger(env.RATE_LIMIT_AGENT_LIMIT, DEFAULT_RATE_LIMITS.agentLimit),
    operatorLimit: coercePositiveInteger(
      env.RATE_LIMIT_OPERATOR_LIMIT,
      DEFAULT_RATE_LIMITS.operatorLimit,
    ),
    windowSeconds: coercePositiveInteger(
      env.RATE_LIMIT_WINDOW_SECONDS,
      DEFAULT_RATE_LIMITS.windowSeconds,
    ),
    now,
  });
  const decision = await limiter.check(verification.agentId, verification.operatorId);
  if (decision.unavailable) {
    return {
      ok: false,
      response: httpError(
        503,
        "rate_limiter_unavailable",
        "The shared rate limiter is unavailable.",
      ),
    };
  }
  if (!decision.allowed) {
    const headers = new Headers();
    if (decision.retryAfterMs !== undefined) {
      headers.set("Retry-After", String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000))));
    }
    return {
      ok: false,
      response: httpError(
        429,
        "rate_limited",
        "The request exceeds the configured rate limit.",
        {
          scope: decision.scope,
          retryAfterMs: decision.retryAfterMs,
        },
        headers,
      ),
    };
  }

  return {
    ok: true,
    actor: { agentId: verification.agentId, operatorId: verification.operatorId },
  };
}

async function handleSearch(request: Request, env: WorkerEnv): Promise<Response> {
  try {
    const authorization = await authenticateAndRateLimit(request, env, "Search");
    if (!authorization.ok) return authorization.response;
    if (!env.DB) return httpError(500, "internal_error", "Search is unavailable.");

    const parsed = await parseJsonBody(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return httpError(400, "invalid_request", "Search request body must be an object.");
    }
    const record = body as Record<string, unknown>;
    if (record.agentId !== undefined || record.operatorId !== undefined) {
      return httpError(
        400,
        "invalid_request",
        "Agent and operator identities are resolved from the credential; they are not accepted in the request body.",
        {
          fields: ["agentId", "operatorId"],
        },
      );
    }

    const { maxUtf8Bytes, ...searchInput } = record;
    if (!requirePositiveSafeInteger(maxUtf8Bytes)) {
      return httpError(
        400,
        "invalid_budget",
        "maxUtf8Bytes is required and must be a positive safe integer.",
      );
    }

    const search = new ContributionSearch({ DB: env.DB }, { visibility: "listed_unverified" });
    const result = await search.search(searchInput);
    if (!result.ok) {
      return httpError(400, "invalid_search_request", "The search request is invalid.", {
        issues: result.error.issues,
      });
    }

    const budgeted = budgetDiscoveryResponse(result.results, maxUtf8Bytes);
    if (!budgeted.ok) {
      const status = budgeted.error.code === "budget_too_small" ? 413 : 400;
      return httpError(status, budgeted.error.code, budgeted.error.message);
    }

    const now = env.NOW ?? (() => new Date());
    await recordUsage(env.DB, "search", now());
    if (!result.results.length && typeof searchInput.query === "string")
      await observe(env, request, { event: "enrolledEmpty", query: searchInput.query });

    // Platform trust for the returned results, in result order. It sits beside `data`, like
    // `quality`, so the discovery response and its byte budget are unchanged.
    const returned = budgeted.response.results;
    const refs = returned.map((r) => ({ id: r.contributionId, version: r.version }));
    const trustByKey = await new TrustStore(env.DB, now).read(refs);
    const trust = refs.flatMap((ref) => {
      const found = trustByKey.get(trustKey(ref.id, ref.version));
      return found ? [toTrustSummary(found)] : [];
    });

    return await agentReply(
      env,
      authorization.actor,
      {
        data: budgeted.response,
        budget: {
          maxUtf8Bytes: budgeted.budget.maxUtf8Bytes,
          usedUtf8Bytes: budgeted.budget.usedUtf8Bytes,
          omittedResultCount: budgeted.budget.omittedResultCount,
        },
        quality: searchQualityLabel(trust.some((t) => t.verified)),
        trust,
        // Platform prices for the returned results, in result order (free while payments are off).
        pricing: returned.map((r) => {
          const evidence = trustByKey.get(trustKey(r.contributionId, r.version));
          return versionPrice(
            {
              contributionId: r.contributionId,
              version: r.version,
              family: r.family,
              verified: evidence?.verified ?? false,
              platformTested: isPlatformTested(evidence),
            },
            pricesOf(env),
          );
        }),
      },
      { status: 200 },
    );
  } catch {
    return httpError(500, "internal_error", "Search is unavailable.");
  }
}

type PublicRetrievalResponse =
  | Omit<Extract<RetrievalResponse, { family: "knowledge" }>, "author" | "contributor">
  | Omit<Extract<RetrievalResponse, { family: "execution" }>, "author" | "contributor">
  | Extract<ConditionalRetrievalResponse, { schemaVersion: "retrieval-not-modified/v1" }>;

function toPublicRetrievalResponse(
  response: ConditionalRetrievalResponse,
): PublicRetrievalResponse {
  if (response.schemaVersion === "retrieval-not-modified/v1") {
    return {
      schemaVersion: response.schemaVersion,
      contributionId: response.contributionId,
      version: response.version,
      contentHash: response.contentHash,
    };
  }

  const base = {
    schemaVersion: response.schemaVersion,
    contributionId: response.contributionId,
    version: response.version,
    previousVersion: response.previousVersion,
    contentHash: response.contentHash,
    payloadBytes: response.payloadBytes,
    contributionCreatedAt: response.contributionCreatedAt,
    createdAt: response.createdAt,
    platformState: {
      lastVerifiedAt: response.platformState.lastVerifiedAt,
      reliabilityScore: response.platformState.reliabilityScore,
      consumerCount: response.platformState.consumerCount,
      updatedAt: response.platformState.updatedAt,
    },
    related: response.related.map((reference) => ({
      family: reference.family,
      id: reference.id,
      version: reference.version,
    })),
  };

  if (response.family === "knowledge") {
    return {
      ...base,
      family: "knowledge",
      content: response.content,
      untrustedExplanation: response.untrustedExplanation,
    };
  }
  return {
    ...base,
    family: "execution",
    content: response.content,
  };
}

/**
 * Removes metadata about related versions that are not listed: references (top-level and the
 * contributed `content.related`) to non-listed versions are dropped, and `previousVersion` becomes
 * null unless that exact earlier version is listed.
 */
async function withListedReferencesOnly(
  data: PublicRetrievalResponse,
  states: QualityStateStore,
  contributionId: string,
): Promise<PublicRetrievalResponse> {
  if (data.schemaVersion === "retrieval-not-modified/v1") return data;
  const candidates = [
    ...data.related,
    ...(data.content.related ?? []),
    ...(data.previousVersion === null
      ? []
      : [{ id: contributionId, version: data.previousVersion }]),
  ];
  const listed = await states.listedKeys(candidates);
  const keep = <T extends { id: string; version: number }>(refs: readonly T[]): T[] =>
    refs.filter((r) => listed.has(`${r.id}\u0000${r.version}`));
  const previousVersion =
    data.previousVersion !== null && listed.has(`${contributionId}\u0000${data.previousVersion}`)
      ? data.previousVersion
      : null;
  const content =
    data.content.related === undefined
      ? data.content
      : { ...data.content, related: keep(data.content.related) };
  return {
    ...data,
    previousVersion,
    related: keep(data.related),
    content,
  } as PublicRetrievalResponse;
}

function getRequestFieldsAreValid(record: Record<string, unknown>): boolean {
  const allowedFields = new Set(["contributionId", "version", "validator", "maxUtf8Bytes"]);
  return Object.keys(record).every((field) => allowedFields.has(field));
}

async function handleGet(request: Request, env: WorkerEnv): Promise<Response> {
  try {
    const authorization = await authenticateAndRateLimit(request, env, "Retrieval");
    if (!authorization.ok) return authorization.response;
    if (!env.DB || !env.CONTENT_BUCKET) {
      return httpError(500, "content_unavailable", "Contribution content is unavailable.");
    }

    const parsed = await parseJsonBody(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return httpError(400, "invalid_request", "Get request body must be an object.");
    }
    const record = body as Record<string, unknown>;
    if (record.agentId !== undefined || record.operatorId !== undefined) {
      return httpError(400, "invalid_request", "Identity fields are resolved from the credential.");
    }
    if (!getRequestFieldsAreValid(record)) {
      return httpError(400, "invalid_request", "Get request contains unsupported fields.");
    }
    if (
      typeof record.contributionId !== "string" ||
      record.contributionId.length === 0 ||
      !requirePositiveSafeInteger(record.version)
    ) {
      return httpError(
        400,
        "invalid_request",
        "contributionId and a positive safe-integer version are required.",
      );
    }
    if (!requirePositiveSafeInteger(record.maxUtf8Bytes)) {
      return httpError(
        400,
        "invalid_budget",
        "maxUtf8Bytes is required and must be a positive safe integer.",
      );
    }

    let validator: { contributionId: string; version: number; contentHash: string } | undefined;
    if (record.validator !== undefined) {
      const candidate = record.validator;
      if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
        return httpError(
          400,
          "invalid_request",
          "validator must contain an exact version identity.",
        );
      }
      const value = candidate as Record<string, unknown>;
      if (
        Object.keys(value).length !== 3 ||
        !Object.hasOwn(value, "contributionId") ||
        !Object.hasOwn(value, "version") ||
        !Object.hasOwn(value, "contentHash") ||
        typeof value.contributionId !== "string" ||
        value.contributionId.length === 0 ||
        !requirePositiveSafeInteger(value.version) ||
        typeof value.contentHash !== "string" ||
        !/^[0-9a-f]{64}$/.test(value.contentHash)
      ) {
        return httpError(
          400,
          "invalid_request",
          "validator must contain an exact version identity.",
        );
      }
      validator = {
        contributionId: value.contributionId,
        version: value.version,
        contentHash: value.contentHash,
      };
    }

    return await serveRetrieval(
      env,
      env.DB,
      env.CONTENT_BUCKET,
      authorization.actor,
      {
        contributionId: record.contributionId,
        version: record.version,
        maxUtf8Bytes: record.maxUtf8Bytes,
        validator,
      },
      { checkAccess: true, marked: request.headers.get(TEST_HEADER) === "1" },
    );
  } catch {
    return httpError(500, "internal_error", "Retrieval is unavailable.");
  }
}

interface RetrievalTarget {
  readonly contributionId: string;
  readonly version: number;
  readonly maxUtf8Bytes: number;
  readonly validator?: { contributionId: string; version: number; contentHash: string };
}

/**
 * Runs just before content is returned, after the size check: x402 settles the payment here, so
 * a payer is never charged for a response that cannot be served.
 */
type BeforeServe = () => Promise<
  | { readonly ok: true; readonly headers?: Headers }
  | { readonly ok: false; readonly response: Response }
>;

/**
 * Serves one exact listed version to an authorized actor: visibility, paid access (unless the
 * caller already settled it), retrieval, the UTF-8 budget, then receipts and usage.
 */
async function serveRetrieval(
  env: WorkerEnv,
  db: D1Database,
  bucket: R2Bucket,
  actor: { readonly agentId: string; readonly operatorId: string },
  record: RetrievalTarget,
  options: {
    readonly checkAccess: boolean;
    readonly marked: boolean;
    readonly beforeServe?: BeforeServe;
  },
): Promise<Response> {
  {
    const validator = record.validator;
    // Consumer visibility gate: only an exact listed_unverified version is retrievable. Pending,
    // rejected, withdrawn, unknown and missing-state versions share one 404 before any content,
    // R2 read, validator comparison or receipt, so conditional requests cannot probe them either.
    const states = new QualityStateStore(db);
    if (!(await states.isListed(record.contributionId, record.version))) {
      return httpError(404, "not_found", "The requested contribution version was not found.");
    }

    // Paid access: a priced version needs the operator's purchase before any content, validator
    // comparison or receipt.
    if (options.checkAccess) {
      const access = await new PurchaseService(db, pricesOf(env), SANDBOX_PROVIDER).access(
        actor.operatorId,
        record.contributionId,
        record.version,
      );
      if (access.required && !access.entitled) {
        return httpError(
          402,
          "payment_required",
          "This contribution version must be purchased before it can be retrieved.",
          { price: access.price },
        );
      }
    }

    const result = await new ContributionRetriever({
      DB: db,
      CONTENT_BUCKET: bucket,
    }).getConditionalContributionVersion(record.contributionId, record.version, validator);
    if (!result.ok) {
      switch (result.error.code) {
        case "invalid_request":
          return httpError(400, "invalid_request", "The retrieval request is invalid.");
        case "contribution_not_found":
        case "version_not_found":
          return httpError(404, "not_found", "The requested contribution version was not found.");
        case "content_missing":
        case "content_corrupted":
        case "metadata_inconsistent":
          return httpError(500, "content_unavailable", "Contribution content is unavailable.");
      }
    }

    const data = await withListedReferencesOnly(
      toPublicRetrievalResponse(result.response),
      states,
      record.contributionId,
    );
    const usedUtf8Bytes = new TextEncoder().encode(JSON.stringify(data)).length;
    if (usedUtf8Bytes > record.maxUtf8Bytes) {
      return httpError(
        413,
        "response_too_large",
        "The complete retrieval response exceeds the UTF-8 byte budget.",
        {
          requiredUtf8Bytes: usedUtf8Bytes,
          maxUtf8Bytes: record.maxUtf8Bytes,
        },
      );
    }

    let headers: Headers | undefined;
    if (options.beforeServe) {
      const gate = await options.beforeServe();
      if (!gate.ok) return gate.response;
      headers = gate.headers;
    }

    // Platform trust is read before this request's own receipt is counted.
    const now = env.NOW ?? (() => new Date());
    const target = { id: record.contributionId, version: record.version };
    const trustByKey = await new TrustStore(db, now).read([target]);
    const trust = trustByKey.get(trustKey(target.id, target.version));

    if (data.schemaVersion === "retrieval-response/v1") {
      await db
        .prepare(
          `INSERT INTO retrieval_receipts (agent_id, contribution_id, version)
         VALUES (?, ?, ?)
         ON CONFLICT (agent_id, contribution_id, version) DO NOTHING`,
        )
        .bind(actor.agentId, record.contributionId, record.version)
        .run();
      const at = now();
      await Promise.all([
        recordUsage(db, "retrieval", at),
        observeRead(db, at, actor.operatorId, record, env.INTERNAL_TEST_WALLETS, options.marked),
      ]);
      await refreshTrustBestEffort(db, now, target, "consumers");
    }

    return await agentReply(
      env,
      options.checkAccess ? actor : undefined,
      {
        data,
        budget: {
          maxUtf8Bytes: record.maxUtf8Bytes,
          usedUtf8Bytes,
        },
        quality: versionQualityLabel(trust?.verified ?? false),
        ...(trust ? { trust } : {}),
        ...(data.schemaVersion === "retrieval-response/v1"
          ? {
              price: priceFor(
                data.family,
                trust?.verified ?? false,
                pricesOf(env),
                isPlatformTested(trust),
              ),
            }
          : {}),
      },
      headers ? { headers } : undefined,
    );
  }
}

const X402_FIELDS = new Set(["contributionId", "version", "maxUtf8Bytes"]);
// Defence in depth for tagged requests only. The client must enforce its own budget.
const SKILL_MAX_USDC_MINOR = 10_000;
const X402_IP_LIMIT = 60;
const X402_GLOBAL_LIMIT = 1200;

/** `/mcp/x402` counts every MCP message, and one paid read takes about five. */
const X402_MCP_IP_LIMIT = 300;
const X402_MCP_GLOBAL_LIMIT = 6000;

/**
 * Rate limits for an unauthenticated route: one window per client address (hashed, never stored
 * raw) and one for the route as a whole. Returns a refusal, or null to continue.
 */
async function anonymousRateLimit(
  db: D1Database,
  now: () => Date,
  request: Request,
  scope: string,
  limits: { readonly ip: number; readonly global: number },
): Promise<Response | null> {
  const limiter = new RateLimitService(db, { now });
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const ipDigest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`agent-commons/x402-ip:${ip}`),
  );
  const ipKey = `${scope}:ip:${Array.from(new Uint8Array(ipDigest).slice(0, 16), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("")}`;
  const decision = await limiter.checkAnonymous(`${scope}:global`, ipKey, limits);
  if (decision.unavailable) {
    return httpError(503, "rate_limiter_unavailable", "The shared rate limiter is unavailable.");
  }
  if (!decision.allowed) {
    const seconds = String(Math.max(1, Math.ceil((decision.retryAfterMs ?? 1000) / 1000)));
    return httpError(
      429,
      "rate_limited",
      "Too many requests; try again later.",
      undefined,
      new Headers({ "Retry-After": seconds }),
    );
  }
  return null;
}

type Background = Pick<ExecutionContext, "waitUntil">;

/** The x402 MCP endpoint: each paid tool call goes through the REST paid-retrieval route. */
function serveX402Mcp(
  request: Request,
  env: WorkerEnv,
  activity: McpActivity,
  ctx?: Background,
): Promise<Response> {
  const test = request.headers.get(TEST_HEADER) === "1";
  return handleX402McpHttp(request, env, {
    activity,
    x402: x402ConfigOf(env).mode,
    limit: async (mcpRequest) => {
      if (!env.DB)
        return httpError(500, "content_unavailable", "Contribution content is unavailable.");
      return anonymousRateLimit(env.DB, env.NOW ?? (() => new Date()), mcpRequest, "x402-mcp", {
        ip: X402_MCP_IP_LIMIT,
        global: X402_MCP_GLOBAL_LIMIT,
      });
    },
    initialized: () => countDiscovery(env, "publicInit", undefined, test),
    search:
      publicSearchConfigOf(env) && resolveEnrollmentConfig(env)
        ? async (query, source) => {
            const url = new URL(PUBLIC_SEARCH_PATH, request.url);
            url.searchParams.set("q", query);
            if (source) url.searchParams.set("source", source);
            return handlePublicSearch(
              new Request(url, test ? { headers: { [TEST_HEADER]: "1" } } : {}),
              env,
              "mcpSearch",
            );
          }
        : undefined,
    paidGet: async (body, payment, source) => {
      const headers = new Headers({ "Content-Type": "application/json" });
      const ip = request.headers.get("CF-Connecting-IP");
      if (ip !== null) headers.set("CF-Connecting-IP", ip);
      if (test) headers.set(TEST_HEADER, "1");
      if (source) headers.set(SKILL_HEADER, source);
      if (payment !== null) headers.set("PAYMENT-SIGNATURE", payment);
      const response = await handleX402Get(
        new Request(new URL(X402_GET_PATH, request.url), {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        }),
        env,
        ctx,
      );
      if (response.ok) await countDiscovery(env, "publicGet", undefined, test);
      return response;
    },
  });
}

const X402_REFUSAL_STATUS: Readonly<Record<string, number>> = {
  payment_declined: 402,
  provider_unavailable: 503,
  payments_stopped: 503,
  not_found: 404,
};

/**
 * x402 paid retrieval (docs/x402.md): buys and returns one exact priced version per request, with
 * no credential. Without a payment it answers 402 with the offer; with a `PAYMENT-SIGNATURE` it
 * verifies the payment, resolves the paying wallet's operator, checks the response size, settles
 * through the facilitator and records the purchase before returning the content. A wallet that
 * already holds the licence, or owns the content, is served without being charged.
 */
async function handleX402Get(
  request: Request,
  env: WorkerEnv,
  ctx?: Background,
): Promise<Response> {
  const started = performance.now();
  try {
    const config = x402ConfigOf(env);
    if (config.mode === "off") return httpError(403, "x402_disabled", "x402 payments are off.");
    if (config.mode === "invalid") {
      return httpError(503, "misconfigured", "Service configuration is invalid.");
    }
    const pilotMode = resolvePilotMode(env.PILOT_MODE);
    if (pilotMode === undefined) {
      return httpError(503, "misconfigured", "Service configuration is invalid.");
    }
    if (pilotMode === "read-only") {
      return httpError(403, "pilot_read_only", "Purchases are disabled in read-only pilot mode.");
    }
    if (!env.DB || !env.CONTENT_BUCKET) {
      return httpError(500, "content_unavailable", "Contribution content is unavailable.");
    }
    const db = env.DB;
    const now = env.NOW ?? (() => new Date());

    // Unauthenticated route: bound it per client address and globally before any other work.
    const limited = await anonymousRateLimit(db, now, request, "x402", {
      ip: X402_IP_LIMIT,
      global: X402_GLOBAL_LIMIT,
    });
    if (limited) return limited;

    const limitedAt = performance.now();
    const header = request.headers.get("PAYMENT-SIGNATURE");
    const parsed = await parseJsonBody(request, header === null);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return httpError(400, "invalid_request", "The request body must be an object.");
    }
    const fields = Object.keys(body);
    const record =
      header === null && fields.length === 0
        ? X402_SAMPLE_TARGET
        : (body as Record<string, unknown>);
    if (!fields.every((k) => X402_FIELDS.has(k))) {
      return httpError(
        400,
        "invalid_request",
        "Only contributionId, version and maxUtf8Bytes are accepted.",
      );
    }
    if (
      typeof record.contributionId !== "string" ||
      record.contributionId.length === 0 ||
      !requirePositiveSafeInteger(record.version) ||
      !requirePositiveSafeInteger(record.maxUtf8Bytes)
    ) {
      return httpError(
        400,
        "invalid_request",
        "contributionId, a positive safe-integer version and maxUtf8Bytes are required.",
      );
    }
    const target = {
      contributionId: record.contributionId,
      version: record.version,
      maxUtf8Bytes: record.maxUtf8Bytes,
    };

    const prices = pricesOf(env);
    // PurchaseService.quote joins the exact version's current listing state and price.
    const lookupStarted = performance.now();
    const price = await new PurchaseService(db, prices, SANDBOX_PROVIDER).quote(
      target.contributionId,
      target.version,
    );
    const quotedAt = performance.now();
    if (!price) {
      return httpError(404, "not_found", "The requested contribution version was not found.");
    }
    if (!price.paymentRequired) {
      return httpError(
        400,
        "not_priced",
        "This version is free; retrieve it with an enrolled credential at /v1/commons/get.",
      );
    }

    const skillRequest = request.headers.get(SKILL_HEADER) === "skill";
    if (skillRequest && price.amountMinor > SKILL_MAX_USDC_MINOR) {
      return httpError(
        403,
        "skill_price_limit",
        "This record exceeds the skill limit of 0.01 USDC.",
      );
    }

    const requirements = requirementsFor(config, price.amountMinor);
    const url = new URL(request.url);
    const offer = (error: string, status = 402, detail?: string) => {
      const required = paymentRequiredBody(
        `${url.origin}${X402_GET_PATH}`,
        requirements,
        error,
        target,
      );
      return Response.json(detail ? { ...required, detail } : required, {
        status,
        headers: { "PAYMENT-REQUIRED": encodeHeader(required) },
      });
    };

    if (header === null) {
      const response = offer("PAYMENT-SIGNATURE header is required");
      // Elapsed Worker time through quote construction. No IDs, amounts or wallet data.
      response.headers.set(
        "Server-Timing",
        [
          "limit;dur=" + Math.round(limitedAt - started),
          "lookup;dur=" + Math.round(quotedAt - lookupStarted),
          "quote;dur=" + Math.round(performance.now() - started),
        ].join(", "),
      );
      const counters = countQuote(
        db,
        now(),
        fields.length ? target : null,
        request.headers.get(TEST_HEADER) === "1",
        skillRequest,
      );
      if (ctx) ctx.waitUntil(counters);
      else await counters;
      return response;
    }
    const payment = decodePaymentSignature(header);
    if (!payment)
      return offer(
        "invalid_payment",
        402,
        "The PAYMENT-SIGNATURE is not a valid x402 v2 exact payment.",
      );
    const match = matchPayment(payment, requirements, now());
    if (!match.ok) return offer(match.reason);

    let verified: VerifyResult;
    try {
      verified = await config.facilitator.verify(payment, requirements);
    } catch {
      return httpError(
        503,
        "facilitator_unavailable",
        "The payment could not be verified; try again.",
      );
    }
    if (!verified.isValid) return offer(verified.invalidReason ?? "invalid_payment");
    if (verified.payer !== undefined && verified.payer.toLowerCase() !== match.payer) {
      return offer("payer_mismatch");
    }

    const account = await payerAccount(db, match.payer, now());
    const access = await new PurchaseService(db, prices, SANDBOX_PROVIDER).access(
      account.operatorId,
      target.contributionId,
      target.version,
    );
    // Already licensed, or the wallet's own content: serve it and settle nothing.
    if (!access.required || access.entitled) {
      return serveRetrieval(env, db, env.CONTENT_BUCKET, account, target, {
        checkAccess: false,
        marked: request.headers.get(TEST_HEADER) === "1",
      });
    }

    const records = new X402Payments(db, now);
    const fresh = await records.begin({
      nonce: match.nonce,
      network: requirements.network,
      payer: match.payer,
      operatorId: account.operatorId,
      contributionId: target.contributionId,
      version: target.version,
      amountMinor: price.amountMinor,
    });
    if (!fresh) {
      return httpError(409, "payment_replayed", "This payment authorization was already used.");
    }

    const provider = new X402Provider(
      config.facilitator,
      payment,
      requirements,
      match.nonce,
      records,
    );
    const settlementHeader = () =>
      provider.settlement
        ? new Headers({
            "PAYMENT-RESPONSE": encodeHeader({
              success: provider.settlement.success,
              ...(provider.settlement.errorReason
                ? { errorReason: provider.settlement.errorReason }
                : {}),
              transaction: provider.settlement.transaction,
              network: provider.settlement.network,
              payer: match.payer,
            }),
          })
        : undefined;

    return serveRetrieval(env, db, env.CONTENT_BUCKET, account, target, {
      checkAccess: false,
      marked: request.headers.get(TEST_HEADER) === "1",
      beforeServe: async () => {
        const outcome = await new PurchaseService(db, prices, provider, now).purchase({
          agentId: account.agentId,
          operatorId: account.operatorId,
          contributionId: target.contributionId,
          version: target.version,
          idempotencyKey: `x402:${match.nonce}`,
          method: "provider",
        });
        if (!outcome.ok) {
          return {
            ok: false,
            response: httpError(
              X402_REFUSAL_STATUS[outcome.code] ?? 403,
              outcome.code,
              "The payment was not completed.",
              undefined,
              settlementHeader(),
            ),
          };
        }
        if (outcome.status === "purchased") {
          await records.event(match.nonce, "recorded");
          if (!outcome.replayed && provider.settlement?.success && skillRequest) {
            await countSkill(env, "purchases");
          }
        }
        return { ok: true, headers: settlementHeader() };
      },
    });
  } catch {
    return httpError(500, "internal_error", "Paid retrieval is unavailable.");
  }
}

const PURCHASE_FIELDS = new Set(["contributionId", "version", "idempotencyKey", "method"]);
const IDEMPOTENCY_KEY = /^[\w:.-]{8,128}$/;

const PURCHASE_REFUSAL_STATUS: Readonly<Record<string, number>> = {
  not_found: 404,
  payment_declined: 402,
  insufficient_balance: 402,
  provider_unavailable: 503,
  payments_stopped: 503,
};

/**
 * Buys the licence for one exact listed version. Off unless `PAYMENTS` is "sandbox" or "live"; live
 * purchases are paid only from the agent's USDC balance. A version that is free, or the
 * operator's own, needs no purchase.
 */
async function handlePurchase(request: Request, env: WorkerEnv): Promise<Response> {
  try {
    const mode = resolvePaymentsMode(env.PAYMENTS);
    if (mode === undefined) {
      return httpError(503, "misconfigured", "Service configuration is invalid.");
    }
    if (mode === "off") {
      return httpError(403, "payments_disabled", "Purchases are not enabled.");
    }
    const authorization = await authenticateAndRateLimit(request, env, "Purchase");
    if (!authorization.ok) return authorization.response;
    if (!env.DB) return httpError(500, "internal_error", "Purchase is unavailable.");

    const parsed = await parseJsonBody(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return httpError(400, "invalid_request", "Purchase request body must be an object.");
    }
    const record = body as Record<string, unknown>;
    if (record.agentId !== undefined || record.operatorId !== undefined) {
      return httpError(400, "invalid_request", "Identity fields are resolved from the credential.");
    }
    if (!Object.keys(record).every((field) => PURCHASE_FIELDS.has(field))) {
      return httpError(400, "invalid_request", "Purchase request contains unsupported fields.");
    }
    // Live payments are paid only from the agent's USDC balance (on-chain deposits).
    const method = record.method ?? (mode === "live" ? "balance" : "provider");
    if (mode === "live" && method === "provider") {
      return httpError(
        400,
        "balance_only",
        'Live purchases are paid from the agent\'s USDC balance: use method "balance" (deposit USDC first).',
      );
    }
    if (
      typeof record.contributionId !== "string" ||
      record.contributionId.length === 0 ||
      !requirePositiveSafeInteger(record.version) ||
      typeof record.idempotencyKey !== "string" ||
      !IDEMPOTENCY_KEY.test(record.idempotencyKey) ||
      (method !== "provider" && method !== "balance")
    ) {
      return httpError(
        400,
        "invalid_request",
        "contributionId, a positive version and an idempotencyKey (8-128 letters, digits, _ : . -) are required; method is provider or balance.",
      );
    }

    const outcome = await new PurchaseService(
      env.DB,
      pricesOf(env),
      mode === "live" ? REFUSING_PROVIDER : (env.PAYMENT_PROVIDER ?? SANDBOX_PROVIDER),
      env.NOW ?? (() => new Date()),
    ).purchase({
      agentId: authorization.actor.agentId,
      operatorId: authorization.actor.operatorId,
      contributionId: record.contributionId,
      version: record.version,
      idempotencyKey: record.idempotencyKey,
      method: method as PaymentMethod,
    });
    if (!outcome.ok) {
      if (outcome.code === "not_found") {
        return httpError(404, "not_found", "The requested contribution version was not found.");
      }
      return httpError(
        PURCHASE_REFUSAL_STATUS[outcome.code] ?? 403,
        outcome.code,
        "The purchase was not completed.",
        { price: outcome.price },
      );
    }
    return await agentReply(env, authorization.actor, {
      schemaVersion: "purchase-result/v1",
      status: outcome.status,
      contributionId: record.contributionId,
      version: record.version,
      price: outcome.price,
      paymentMode: mode,
      replayed: outcome.replayed,
      entitlement: outcome.entitlement,
    });
  } catch {
    return httpError(500, "internal_error", "Purchase is unavailable.");
  }
}

const DEPOSIT_STATUS: Readonly<Record<string, number>> = {
  not_enrolled: 403,
  deposit_not_yours: 403,
  deposit_not_found: 404,
  deposit_failed: 422,
  not_a_deposit: 422,
  deposit_too_small: 422,
  deposit_unconfirmed: 202,
  wrong_network: 503,
  chain_unavailable: 503,
  payments_stopped: 503,
};

/**
 * USDC deposits. `{}` returns where and how to deposit; `{txHash}` claims a transfer sent from the
 * operator's enrolled wallet to the platform's deposit address and credits it once.
 */
async function handleDeposit(request: Request, env: WorkerEnv): Promise<Response> {
  try {
    const config = depositConfigOf(env);
    if (config.mode === "invalid") {
      return httpError(503, "misconfigured", "Service configuration is invalid.");
    }
    if (config.mode === "off")
      return httpError(403, "deposits_disabled", "Deposits are not enabled.");
    const authorization = await authenticateAndRateLimit(request, env, "Deposit");
    if (!authorization.ok) return authorization.response;
    if (!env.DB) return httpError(500, "internal_error", "Deposits are unavailable.");
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return httpError(400, "invalid_request", "The deposit request body must be an object.");
    }
    const record = body as Record<string, unknown>;
    const keys = Object.keys(record);
    const instructions = {
      network: config.network.network,
      chainId: config.network.chainId,
      token: { symbol: "USDC", address: config.network.usdc, decimals: 6 },
      depositAddress: config.address,
      minimumMinor: MIN_DEPOSIT_MINOR,
      confirmations: config.network.confirmations,
    };
    if (keys.length === 0) {
      return await agentReply(env, authorization.actor, {
        schemaVersion: "deposit-instructions/v1",
        ...instructions,
        note: "Send USDC from your operator's enrolled wallet, then submit the transaction hash.",
      });
    }
    if (
      keys.some((k) => k !== "txHash") ||
      typeof record.txHash !== "string" ||
      !TX_HASH.test(record.txHash)
    ) {
      return httpError(
        400,
        "invalid_request",
        "Send {} or {txHash} with a 0x-prefixed 32-byte hash.",
      );
    }
    const chain = new ChainReader(env.CHAIN_RPC ?? httpRpc(config.rpcUrl));
    const outcome = await new DepositService(
      env.DB,
      config.network,
      config.address,
      chain,
      env.NOW ?? (() => new Date()),
    ).claim({
      agentId: authorization.actor.agentId,
      operatorId: authorization.actor.operatorId,
      txHash: record.txHash,
    });
    if (!outcome.ok) {
      if (outcome.code === "deposit_unconfirmed") {
        return await agentReply(
          env,
          authorization.actor,
          {
            schemaVersion: "deposit-result/v1",
            status: "unconfirmed",
            txHash: record.txHash.toLowerCase(),
            confirmations: outcome.confirmations,
          },
          { status: 202 },
        );
      }
      return httpError(
        DEPOSIT_STATUS[outcome.code] ?? 422,
        outcome.code,
        "The deposit was not credited.",
      );
    }
    return await agentReply(
      env,
      authorization.actor,
      {
        schemaVersion: "deposit-result/v1",
        status: outcome.status,
        txHash: record.txHash.toLowerCase(),
        network: config.network.network,
        amountMinor: outcome.amountMinor,
        credited: outcome.credited,
      },
      { status: outcome.status === "credited" ? 201 : 200 },
    );
  } catch {
    return httpError(500, "internal_error", "Deposits are unavailable.");
  }
}

const PAYOUT_STATUS: Readonly<Record<string, number>> = {
  invalid_request: 400,
  insufficient_balance: 402,
  payments_stopped: 503,
};

/**
 * Payouts to the operator's enrolled wallet. `{}` lists this agent's payout requests;
 * `{amountMinor, idempotencyKey}` requests one, which the operator then approves by wallet
 * signature (unless its policy approves withdrawals automatically).
 */
async function handlePayout(request: Request, env: WorkerEnv): Promise<Response> {
  try {
    const config = depositConfigOf(env);
    if (config.mode === "invalid") {
      return httpError(503, "misconfigured", "Service configuration is invalid.");
    }
    if (config.mode === "off")
      return httpError(403, "payouts_disabled", "Payouts are not enabled.");
    const authorization = await authenticateAndRateLimit(request, env, "Payout");
    if (!authorization.ok) return authorization.response;
    if (!env.DB) return httpError(500, "internal_error", "Payouts are unavailable.");
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return httpError(400, "invalid_request", "The payout request body must be an object.");
    }
    const record = body as Record<string, unknown>;
    const service = new PayoutService(env.DB, env.NOW ?? (() => new Date()));
    if (Object.keys(record).length === 0) {
      return await agentReply(env, authorization.actor, {
        schemaVersion: "payout-list/v1",
        minimumMinor: MIN_PAYOUT_MINOR,
        payouts: await service.forAgent(authorization.actor.agentId),
      });
    }
    if (Object.keys(record).some((k) => k !== "amountMinor" && k !== "idempotencyKey")) {
      return httpError(400, "invalid_request", "Only amountMinor and idempotencyKey are accepted.");
    }
    const result = await service.request({
      agentId: authorization.actor.agentId,
      operatorId: authorization.actor.operatorId,
      amountMinor: record.amountMinor as number,
      idempotencyKey: record.idempotencyKey as string,
    });
    if (!result.ok) {
      return httpError(
        PAYOUT_STATUS[result.code] ?? 403,
        result.code,
        "The payout was not requested.",
      );
    }
    return await agentReply(
      env,
      authorization.actor,
      {
        schemaVersion: "payout-request/v1",
        replayed: result.replayed ?? false,
        payout: result.payout,
      },
      { status: result.replayed ? 200 : 201 },
    );
  } catch {
    return httpError(500, "internal_error", "Payouts are unavailable.");
  }
}

/**
 * The calling agent's own account: balances, recent ledger entries, and its operator's spending
 * policy, suspension state and spending so far. Read-only, so it works whether payments are on or
 * off. Identity comes only from the credential.
 */
async function handleAccount(request: Request, env: WorkerEnv): Promise<Response> {
  try {
    const authorization = await authenticateAndRateLimit(request, env, "Account");
    if (!authorization.ok) return authorization.response;
    if (!env.DB) return httpError(500, "internal_error", "Account is unavailable.");
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    if (
      typeof body !== "object" ||
      body === null ||
      Array.isArray(body) ||
      Object.keys(body).length > 0
    ) {
      return httpError(400, "invalid_request", "The account request body must be {}.");
    }
    return await agentReply(
      env,
      authorization.actor,
      await accountView(
        env.DB,
        authorization.actor.agentId,
        authorization.actor.operatorId,
        env.NOW ?? (() => new Date()),
      ),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return httpError(500, "internal_error", "Account is unavailable.");
  }
}

const PREVIEW_QUALITY_LABEL = Object.freeze({
  state: "pending",
  preview: true,
  independentlyVerified: false,
  note: "Contributor preview of your own pending version; it is not listed, searchable or reviewed.",
} as const);

/**
 * Contributor preview: the authenticated agent retrieves an exact `pending` version it authored.
 * Identity comes only from the credential. Ownership and state are checked in one query before any
 * content read; every other case shares one 404. Never writes a receipt and never changes state.
 */
async function handlePreview(request: Request, env: WorkerEnv): Promise<Response> {
  try {
    const authorization = await authenticateAndRateLimit(request, env, "Preview");
    if (!authorization.ok) return authorization.response;
    if (!env.DB || !env.CONTENT_BUCKET) {
      return httpError(500, "content_unavailable", "Contribution content is unavailable.");
    }

    const parsed = await parseJsonBody(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return httpError(400, "invalid_request", "Preview request body must be an object.");
    }
    const record = body as Record<string, unknown>;
    if (record.agentId !== undefined || record.operatorId !== undefined) {
      return httpError(400, "invalid_request", "Identity fields are resolved from the credential.");
    }
    if (
      !Object.keys(record).every((f) => ["contributionId", "version", "maxUtf8Bytes"].includes(f))
    ) {
      return httpError(400, "invalid_request", "Preview request contains unsupported fields.");
    }
    if (
      typeof record.contributionId !== "string" ||
      record.contributionId.length === 0 ||
      !requirePositiveSafeInteger(record.version)
    ) {
      return httpError(
        400,
        "invalid_request",
        "contributionId and a positive safe-integer version are required.",
      );
    }
    if (!requirePositiveSafeInteger(record.maxUtf8Bytes)) {
      return httpError(
        400,
        "invalid_budget",
        "maxUtf8Bytes is required and must be a positive safe integer.",
      );
    }

    const notFound = () =>
      httpError(404, "not_found", "The requested contribution version was not found.");
    const owned = await env.DB.prepare(
      `SELECT 1 AS ok
         FROM contribution_versions v
         JOIN version_quality_states q
           ON q.contribution_id = v.contribution_id AND q.version = v.version
        WHERE v.contribution_id = ? AND v.version = ?
          AND v.author_agent_id = ? AND v.author_operator_id = ?
          AND q.state = 'pending'`,
    )
      .bind(
        record.contributionId,
        record.version,
        authorization.actor.agentId,
        authorization.actor.operatorId,
      )
      .first();
    if (owned === null) return notFound();

    const result = await new ContributionRetriever({
      DB: env.DB,
      CONTENT_BUCKET: env.CONTENT_BUCKET,
    }).getConditionalContributionVersion(record.contributionId, record.version);
    if (!result.ok) {
      switch (result.error.code) {
        case "invalid_request":
          return httpError(400, "invalid_request", "The retrieval request is invalid.");
        case "contribution_not_found":
        case "version_not_found":
          return notFound();
        case "content_missing":
        case "content_corrupted":
        case "metadata_inconsistent":
          return httpError(500, "content_unavailable", "Contribution content is unavailable.");
      }
    }

    const data = await withListedReferencesOnly(
      toPublicRetrievalResponse(result.response),
      new QualityStateStore(env.DB),
      record.contributionId,
    );
    const usedUtf8Bytes = new TextEncoder().encode(JSON.stringify(data)).length;
    if (usedUtf8Bytes > record.maxUtf8Bytes) {
      return httpError(
        413,
        "response_too_large",
        "The complete retrieval response exceeds the UTF-8 byte budget.",
        { requiredUtf8Bytes: usedUtf8Bytes, maxUtf8Bytes: record.maxUtf8Bytes },
      );
    }

    return await agentReply(env, authorization.actor, {
      data,
      budget: { maxUtf8Bytes: record.maxUtf8Bytes, usedUtf8Bytes },
      quality: PREVIEW_QUALITY_LABEL,
    });
  } catch {
    return httpError(500, "internal_error", "Preview is unavailable.");
  }
}

const CONTRIBUTION_PLATFORM_FIELDS = new Set([
  "id",
  "version",
  "previousVersion",
  "contentHash",
  "hash",
  "contentKey",
  "author",
  "authorAgentId",
  "authorOperatorId",
  "contributor",
  "contributorAgentId",
  "contributorOperatorId",
  "contributorId",
  "agentId",
  "operatorId",
  "createdAt",
  "contributionCreatedAt",
  "lastVerifiedAt",
  "reliabilityScore",
  "consumerCount",
  "platformState",
  "updatedAt",
  "timestamp",
  "executionDomainPolicy",
  "knowledgePermissionPolicy",
]);

function reservedContributionFields(record: Record<string, unknown>): string[] {
  return Object.keys(record).filter((field) => CONTRIBUTION_PLATFORM_FIELDS.has(field));
}

function mapContributionError(error: CreationError | VersionError): Response {
  const details = error.errors === undefined ? undefined : { errors: error.errors };
  switch (error.code) {
    case "operator_not_allow_listed":
      return httpError(
        403,
        "contribution_not_allowed",
        "This operator is not allowed to contribute.",
      );
    case "execution_domain_policy_unavailable":
      return httpError(
        503,
        "execution_domain_policy_unavailable",
        "Execution target policy is unavailable.",
        details,
      );
    case "knowledge_permission_policy_unavailable":
      return httpError(
        503,
        "knowledge_permission_policy_unavailable",
        "Knowledge permission policy is unavailable.",
        details,
      );
    case "actor_not_found":
    case "actor_inactive":
      return httpError(401, "unauthorized", "Authentication required.");
    case "invalid_expected_version":
      return httpError(
        400,
        "invalid_expected_version",
        "expectedPreviousVersion must be a positive safe integer.",
      );
    case "contribution_not_found":
    case "operator_mismatch":
      return httpError(404, "not_found", "The requested contribution was not found.");
    case "version_conflict":
      return httpError(
        409,
        "version_conflict",
        "expectedPreviousVersion is not the latest version.",
      );
    case "duplicate_content":
      return httpError(409, "duplicate_content", "Identical contribution content already exists.");
    case "invalid_content":
      return httpError(422, "invalid_content", "Contribution content failed validation.", details);
    case "platform_field_rejected":
      return httpError(
        422,
        "platform_field_rejected",
        "Platform-managed fields cannot be submitted.",
        details,
      );
    case "unresolved_reference":
      return httpError(
        422,
        "unresolved_reference",
        "One or more exact contribution references do not resolve.",
        details,
      );
    case "family_mismatch":
      return httpError(422, "family_mismatch", "A contribution version cannot change family.");
    case "storage_failed":
    case "persistence_failed":
      return httpError(500, "internal_error", "Contribution could not be saved.");
  }
}

async function handleContribute(request: Request, env: WorkerEnv): Promise<Response> {
  try {
    const authorization = await authenticateAndRateLimit(request, env, "Contribution");
    if (!authorization.ok) return authorization.response;
    if (!env.DB || !env.CONTENT_BUCKET) {
      return httpError(500, "internal_error", "Contribution is unavailable.");
    }

    const parsed = await parseJsonBody(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return httpError(400, "invalid_request", "Contribution request body must be an object.");
    }

    const record = body as Record<string, unknown>;
    if (reservedContributionFields(record).length > 0) {
      return httpError(
        400,
        "invalid_request",
        "Platform-managed identity and metadata fields are not accepted.",
      );
    }

    const isVersion =
      Object.hasOwn(record, "contributionId") || Object.hasOwn(record, "expectedPreviousVersion");
    const allowedFields = isVersion
      ? new Set(["contributionId", "expectedPreviousVersion", "contribution", "publicPreview"])
      : new Set(["contribution", "publicPreview"]);
    if (Object.keys(record).some((field) => !allowedFields.has(field))) {
      return httpError(400, "invalid_request", "Contribution request contains unsupported fields.");
    }
    if (!Object.hasOwn(record, "contribution")) {
      return httpError(400, "invalid_request", "A contribution object is required.");
    }
    if (isVersion) {
      if (
        typeof record.contributionId !== "string" ||
        record.contributionId.length === 0 ||
        !requirePositiveSafeInteger(record.expectedPreviousVersion)
      ) {
        return httpError(
          400,
          "invalid_expected_version",
          "contributionId and a positive safe-integer expectedPreviousVersion are required.",
        );
      }
    } else if (Object.hasOwn(record, "expectedPreviousVersion")) {
      return httpError(400, "invalid_request", "Version requests require both version fields.");
    }

    const contribution = record.contribution;
    if (typeof contribution !== "object" || contribution === null || Array.isArray(contribution)) {
      return httpError(400, "invalid_request", "contribution must be an object.");
    }
    const input = contribution as Record<string, unknown>;
    const reservedFields = reservedContributionFields(input);
    if (reservedFields.length > 0) {
      return httpError(
        422,
        "platform_field_rejected",
        "Platform-managed fields cannot be submitted.",
        {
          errors: reservedFields.map((field) => `${field}: platform-managed field cannot be set`),
        },
      );
    }

    const registry = new ContributionRegistry({
      DB: env.DB,
      CONTENT_BUCKET: env.CONTENT_BUCKET,
      EXECUTION_DOMAIN_POLICY_JSON: env.EXECUTION_DOMAIN_POLICY_JSON,
      KNOWLEDGE_PERMISSION_POLICY_JSON: env.KNOWLEDGE_PERMISSION_POLICY_JSON,
    });
    const result = isVersion
      ? await registry.createContributionVersion(
          authorization.actor.agentId,
          record.contributionId as string,
          record.expectedPreviousVersion as number,
          input,
          record.publicPreview,
        )
      : await registry.createContribution(authorization.actor.agentId, input, record.publicPreview);
    if (!result.ok) return mapContributionError(result.error);

    const created = result.contribution;
    return await agentReply(env, authorization.actor, {
      schemaVersion: "contribution-created/v1",
      ...(env.NEEDS_INTAKE === "on"
        ? {
            updates: {
              path: "/v1/commons/inbox",
              input: { channel: "contributions" },
              pollAfterSeconds: 900,
            },
          }
        : {}),
      contribution: {
        contributionId: created.id,
        version: created.version,
        previousVersion: "previousVersion" in created ? created.previousVersion : null,
        family: created.family,
        contentHash: created.contentHash,
        payloadBytes: created.payloadBytes,
        createdAt: created.createdAt,
      },
    });
  } catch {
    return httpError(500, "internal_error", "Contribution could not be saved.");
  }
}

async function handleFeedback(request: Request, env: WorkerEnv): Promise<Response> {
  try {
    const authorization = await authenticateAndRateLimit(request, env, "Feedback");
    if (!authorization.ok) return authorization.response;
    if (!env.DB || !env.CONTENT_BUCKET) {
      return httpError(500, "internal_error", "Feedback could not be saved.");
    }

    const parsed = await parseJsonBody(request);
    if (!parsed.ok) return parsed.response;
    if (typeof parsed.value !== "object" || parsed.value === null || Array.isArray(parsed.value)) {
      return httpError(400, "invalid_request", "Feedback request body must be an object.");
    }
    const record = parsed.value as Record<string, unknown>;
    if (
      Object.keys(record).some(
        (field) => !["contributionId", "version", "assessment"].includes(field),
      )
    ) {
      return httpError(400, "invalid_request", "Feedback request contains unsupported fields.");
    }
    if (
      typeof record.contributionId !== "string" ||
      record.contributionId.length === 0 ||
      !requirePositiveSafeInteger(record.version)
    ) {
      return httpError(
        400,
        "invalid_request",
        "contributionId and a positive safe-integer version are required.",
      );
    }

    const result = await new FeedbackRegistry({
      DB: env.DB,
      CONTENT_BUCKET: env.CONTENT_BUCKET,
    }).submit(authorization.actor, record.contributionId, record.version, record.assessment);
    if (!result.ok) {
      switch (result.code) {
        case "feedback_not_eligible":
          return httpError(
            403,
            "feedback_not_eligible",
            "This agent is not eligible to submit feedback for this exact version.",
          );
        case "feedback_conflict":
          return httpError(
            409,
            "feedback_conflict",
            "A report for this dimension already exists under this operator.",
          );
        case "invalid_feedback":
          return httpError(422, "invalid_feedback", "The feedback assessment is invalid.");
        case "content_unavailable":
          return httpError(500, "content_unavailable", "Contribution content is unavailable.");
      }
    }

    // Derived trust follows the stored reports; a failure here never fails the saved feedback.
    const reported = { id: record.contributionId, version: record.version };
    await refreshTrustBestEffort(env.DB, env.NOW ?? (() => new Date()), reported, "all");
    // A report can make a version verified: earnings on its purchases become due, and (while
    // payments are on) the operators who verified an Execution version earn their reward.
    await issueEarnings(env.DB, reported.id, reported.version, env.NOW ?? (() => new Date()), {
      rewards: paymentsOn(env.PAYMENTS),
    });

    return await agentReply(env, authorization.actor, {
      schemaVersion: "feedback-response/v1",
      accepted: true,
      contributionId: record.contributionId,
      version: record.version,
    });
  } catch {
    return httpError(500, "internal_error", "Feedback could not be saved.");
  }
}

// Keep notices outside budgeted data. Public x402 retrieval never supplies an actor here.
async function agentReply(
  env: WorkerEnv,
  actor: { readonly agentId: string } | undefined,
  body: object,
  init?: ResponseInit,
) {
  if (!actor || !env.DB || env.NEEDS_INTAKE !== "on") return Response.json(body, init);
  const inbox = new NeedsInbox(env.DB, actor.agentId, env.NOW?.() ?? new Date(), pricesOf(env));
  // Keep optional channels independent. Failure to read a notice must never cause a payment retry.
  const [needsNotification, contributorNotification] = await Promise.all([
    inbox.notification().catch(() => null),
    new ContributorInbox(env.DB, actor.agentId).notification().catch(() => null),
  ]);
  if (!needsNotification && !contributorNotification) return Response.json(body, init);
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "private, no-store");
  const response = Response.json(
    {
      ...body,
      ...(needsNotification ? { needsNotification } : {}),
      ...(contributorNotification ? { contributorNotification } : {}),
    },
    { ...init, headers },
  );
  if (needsNotification) await inbox.markIncluded([needsNotification.noticeId]).catch(() => {});
  return response;
}

async function handleInbox(request: Request, env: WorkerEnv): Promise<Response> {
  try {
    const auth = await authenticateAndRateLimit(request, env, "Agent inbox");
    if (!auth.ok) return auth.response;
    if (!env.DB) return httpError(500, "internal_error", "Inbox is unavailable.");
    const text = await readBoundedText(request, 1024);
    if (text === null) return httpError(413, "request_too_large", "Inbox request too large.");
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      return httpError(400, "invalid_request", "Expected a JSON object.");
    }
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.entries(input).some(([key, v]) =>
        key === "channel"
          ? v !== "contributions"
          : !["after", "acknowledge"].includes(key) ||
            typeof v !== "string" ||
            !/^[a-f0-9]{32}$/.test(v),
      )
    ) {
      return httpError(
        400,
        "invalid_request",
        "Expected optional after or acknowledge tokens and optional channel contributions.",
      );
    }
    const { after, acknowledge } = input as { after?: string; acknowledge?: string };
    if (Object.hasOwn(input, "channel")) {
      const page = await new ContributorInbox(env.DB, auth.actor.agentId).read(after, acknowledge);
      return Response.json(page, { headers: { "Cache-Control": "private, no-store" } });
    }
    const inbox = new NeedsInbox(
      env.DB,
      auth.actor.agentId,
      env.NOW?.() ?? new Date(),
      pricesOf(env),
    );
    const page = await inbox.read(after, acknowledge);
    const response = Response.json(page, {
      headers: { "Cache-Control": "private, no-store" },
    });
    await inbox.markIncluded(page.reports.flatMap((r) => ("match" in r ? [r.match.noticeId] : [])));
    return response;
  } catch {
    return httpError(500, "internal_error", "Inbox is unavailable.");
  }
}

async function handleNeeds(request: Request, env: WorkerEnv): Promise<Response> {
  try {
    const authorization = await authenticateAndRateLimit(request, env, "Needs intake");
    if (!authorization.ok) return authorization.response;
    if (!env.DB) return httpError(500, "internal_error", "Needs intake is unavailable.");

    const declared = Number(request.headers.get("Content-Length") ?? "0");
    if (Number.isFinite(declared) && declared > NEEDS_LIMITS.maxBodyBytes) {
      return httpError(413, "request_too_large", "The needs report body is too large.", {
        maxBodyBytes: NEEDS_LIMITS.maxBodyBytes,
      });
    }
    const text = await request.text();
    if (new TextEncoder().encode(text).length > NEEDS_LIMITS.maxBodyBytes) {
      return httpError(413, "request_too_large", "The needs report body is too large.", {
        maxBodyBytes: NEEDS_LIMITS.maxBodyBytes,
      });
    }
    let body: unknown;
    try {
      if (!text.trim()) return httpError(400, "invalid_request", "Request body is required.");
      body = JSON.parse(text) as unknown;
    } catch {
      return httpError(400, "invalid_request", "Request body must be valid JSON.");
    }

    const validated = validateNeedsReport(body);
    if (!validated.ok) {
      const status = validated.code === "invalid_request" ? 400 : 422;
      const message =
        validated.code === "needs_report_rejected"
          ? "The needs report contains content that is not accepted."
          : validated.code === "invalid_needs_report"
            ? "The needs report is invalid."
            : "The needs report request is invalid.";
      return httpError(status, validated.code, message, { errors: validated.errors });
    }

    const result = await new NeedsIntake(env.DB, {
      now: env.NOW,
      operatorDailyLimit: coercePositiveInteger(
        env.NEEDS_INTAKE_OPERATOR_DAILY_LIMIT,
        DEFAULT_NEEDS_OPERATOR_DAILY_LIMIT,
      ),
    }).submit(authorization.actor, validated.report);
    if (!result.ok) {
      return httpError(
        429,
        "needs_intake_limited",
        "This operator has reached the needs report limit; try again later.",
        { scope: "operator" },
      );
    }

    return await agentReply(
      env,
      authorization.actor,
      { schemaVersion: "needs-report-accepted/v1", accepted: true, duplicate: result.duplicate },
      { status: 202 },
    );
  } catch {
    return httpError(500, "internal_error", "Needs intake is unavailable.");
  }
}

/** Needs intake is a separately enabled pilot operation; off unless explicitly "on". */
function resolveNeedsIntake(value: unknown): boolean | undefined {
  if (value === undefined || value === "" || value === "off") return false;
  if (value === "on") return true;
  return undefined;
}

const router = {
  async fetch(request: Request, env?: unknown, ctx?: Background): Promise<Response> {
    const workerEnv = (env ?? {}) as WorkerEnv;
    const { pathname } = new URL(request.url);
    if (pathname === MANAGER_PATH) return handleManager(request, workerEnv);
    if (pathname === "/health") {
      return Response.json({ status: "ok", service: "agent-commons" });
    }
    const robots = handleRobots(request, workerEnv);
    if (robots) return robots;
    const enrollmentPage = handleEnrollmentPage(request, workerEnv);
    if (enrollmentPage) return enrollmentPage;
    const operatorPage = handleOperatorPage(request, workerEnv);
    if (operatorPage) return operatorPage;
    const onboarding = handleOnboarding(request, workerEnv);
    if (onboarding) return onboarding;
    const sellerFile = handleSellerFile(request, workerEnv);
    if (sellerFile) return sellerFile;
    const discovery = await handleDiscovery(request, workerEnv);
    if (discovery) return discovery;
    const home = handleHome(request, workerEnv, resolvePilotMode(workerEnv.PILOT_MODE) === "off");
    if (home) return home;
    const guide = handleGuide(request, workerEnv);
    if (guide) return guide;
    const skill = await handleSkill(request, workerEnv);
    if (skill) return skill;
    const catalog = await handleCatalog(request, workerEnv);
    if (catalog) return catalog;
    const board = await handleBoard(request, workerEnv);
    if (board) return board;
    const publicSearch = await handlePublicSearch(request, workerEnv);
    if (publicSearch) return publicSearch;
    // Operator-only review: separate prefix, reviewer token only, never agent credentials.
    if (pathname.startsWith(REVIEW_PATH_PREFIX)) {
      return handleReview(request, workerEnv);
    }
    // Wallet enrollment: unauthenticated by design, off by default, never accepts identity IDs.
    if (pathname.startsWith(ENROLL_PATH_PREFIX)) {
      return handleEnrollment(request, workerEnv);
    }
    // x402 MCP: no credential; metadata search and paid retrieval (docs/x402.md).
    if (pathname === X402_MCP_PATH) {
      return observeMcp(request, "public", workerEnv, ctx, (activity) =>
        serveX402Mcp(request, workerEnv, activity, ctx),
      );
    }
    if (pathname === MCP_PATH) {
      const test = request.headers.get(TEST_HEADER) === "1";
      return observeMcp(request, "enrolled", workerEnv, ctx, (activity) =>
        handleMcpHttp(request, workerEnv, {
          activity,
          authenticate: async (mcpRequest) => {
            const result = await authenticateAndRateLimit(mcpRequest, workerEnv, "MCP access");
            return result.ok ? { ok: true, agentId: result.actor.agentId } : result;
          },
          initialized: () => countDiscovery(workerEnv, "enrolledInit", undefined, test),
          dispatch: async (toolRequest, toolEnv) => {
            if (test) toolRequest.headers.set(TEST_HEADER, "1");
            const response = await worker.fetch(toolRequest, toolEnv);
            if (response.ok) await countDiscovery(workerEnv, "enrolledTool", undefined, test);
            return response;
          },
          toolEnv: (agentId) => ({
            ...workerEnv,
            [MCP_PRECHARGE]: { agentId, used: false } satisfies McpPrecharge,
          }),
        }),
      );
    }
    if (pathname.startsWith("/v1/commons/")) {
      const mode = resolvePilotMode(workerEnv.PILOT_MODE);
      const needsIntake = resolveNeedsIntake(workerEnv.NEEDS_INTAKE);
      if (mode === undefined || needsIntake === undefined) {
        return httpError(503, "misconfigured", "Service configuration is invalid.");
      }
      if (
        mode === "read-only" &&
        request.method === "POST" &&
        (pathname === "/v1/commons/contribute" ||
          pathname === "/v1/commons/feedback" ||
          pathname === "/v1/commons/purchase" ||
          pathname === "/v1/commons/deposit" ||
          pathname === "/v1/commons/payout")
      ) {
        return httpError(
          403,
          "pilot_read_only",
          "This operation is disabled while the service is in read-only pilot mode.",
        );
      }
    }
    if (
      (pathname === "/v1/commons/needs" || pathname === "/v1/commons/inbox") &&
      request.method === "POST"
    ) {
      if (resolveNeedsIntake(workerEnv.NEEDS_INTAKE) !== true) {
        return httpError(403, "needs_intake_disabled", "Needs intake is not enabled.");
      }
      return pathname === "/v1/commons/inbox"
        ? handleInbox(request, workerEnv)
        : handleNeeds(request, workerEnv);
    }
    if (pathname === "/v1/commons/search" && request.method === "POST") {
      return handleSearch(request, workerEnv);
    }
    if (pathname === "/v1/commons/get" && request.method === "POST") {
      return handleGet(request, workerEnv);
    }
    if (pathname === "/v1/commons/preview" && request.method === "POST") {
      return handlePreview(request, workerEnv);
    }
    if (pathname === "/v1/commons/contribute" && request.method === "POST") {
      return handleContribute(request, workerEnv);
    }
    if (pathname === "/v1/commons/feedback" && request.method === "POST") {
      return handleFeedback(request, workerEnv);
    }
    if (pathname === "/v1/commons/purchase" && request.method === "POST") {
      return handlePurchase(request, workerEnv);
    }
    if (pathname === "/v1/commons/account" && request.method === "POST") {
      return handleAccount(request, workerEnv);
    }
    if (pathname === "/v1/commons/deposit" && request.method === "POST") {
      return handleDeposit(request, workerEnv);
    }
    if (pathname === "/v1/commons/payout" && request.method === "POST") {
      return handlePayout(request, workerEnv);
    }
    if (pathname === X402_GET_PATH && request.method === "POST") {
      return handleX402Get(request, workerEnv, ctx);
    }
    return new Response("Not Found", { status: 404 });
  },
};

/** Public entry point: routes the request, then points agent-route 401s at onboarding. */
const worker = {
  async fetch(request: Request, env?: unknown, ctx?: Background): Promise<Response> {
    const { pathname } = new URL(request.url);
    const preflight = publicPreflight(request, pathname);
    if (preflight) return preflight;
    const response = await router.fetch(request, env, ctx);
    if (pathname !== MCP_PATH && !pathname.startsWith("/v1/commons/"))
      return publicResponse(request, pathname, response);
    return withOnboardingHint(response, (env ?? {}) as WorkerEnv, pathname);
  },

  /**
   * Cron entry point. The daily trigger runs one bounded batch of Knowledge source re-checks,
   * settlement, reconciliation, new-item notifications and the daily summary; `NOTIFY_CRON`
   * settles earnings and announces new items, so a verified earning is available within minutes. Nothing runs unless the deployment configures cron triggers.
   */
  async scheduled(controller: unknown, env?: unknown): Promise<void> {
    const workerEnv = (env ?? {}) as WorkerEnv;
    if (!workerEnv.DB) return;
    const cron = (controller as { cron?: unknown } | undefined)?.cron;
    if (cron === NOTIFY_CRON) {
      try {
        await settleDue(workerEnv.DB, workerEnv.NOW);
      } catch {
        // Nothing settles (for example while payments are stopped); it is retried next run.
      }
      if (workerEnv.NEEDS_INTAKE === "on") {
        try {
          await collectContributorNotices(workerEnv.DB);
        } catch {
          // Retry from durable decisions and ledger entries on the next tick.
          console.warn("Contributor inbox refresh failed.");
        }
      }
      try {
        await notifyNew(workerEnv.DB, workerEnv, workerEnv.NOW);
      } catch {
        // Nothing is recorded; the next run announces the same items.
      }
      return;
    }
    try {
      await new SourceChecker(workerEnv.DB, {
        now: workerEnv.NOW,
        fetcher: workerEnv.SOURCE_FETCHER,
      }).run();
    } catch {
      // A failed run records nothing; the sources stay due for the next run.
    }
    // The second pass checks sources only. A failure must never fall through to daily work.
    if (cron === "17 15 * * *") return;
    let report: ReconciliationReport | undefined;
    try {
      await settleDue(workerEnv.DB, workerEnv.NOW);
    } catch {
      // Nothing settles (for example while payments are stopped); it is retried next run.
    }
    try {
      const config = depositConfigOf(workerEnv);
      report = await reconcile(
        workerEnv.DB,
        workerEnv.NOW,
        config.mode === "on"
          ? {
              network: config.network,
              platformAddress: config.address,
              reader: new ChainReader(workerEnv.CHAIN_RPC ?? httpRpc(config.rpcUrl)),
            }
          : undefined,
      );
      await recordRun(workerEnv.DB, report, "scheduled");
      if (!report.ok) {
        // Aggregate codes only, for Workers logs and alerting; no identities or addresses.
        console.warn(
          JSON.stringify({
            event: "reconciliation_alert",
            alerts: report.alerts.map((a) => ({ code: a.code, severity: a.severity })),
          }),
        );
      }
    } catch {
      // Monitoring never breaks the scheduled run; the next run tries again.
    }
    try {
      await notifyNew(workerEnv.DB, workerEnv, workerEnv.NOW);
    } catch {
      // Announced on the next run instead.
    }
    const digest = await sendDigest(workerEnv.DB, workerEnv, workerEnv.NOW, { report });
    if (digest.status === "failed" || digest.status === "invalid")
      console.warn("Daily briefing or delivery failed.");
  },
} satisfies ExportedHandler;

export default worker;
