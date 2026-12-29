/**
 * Machine-readable discovery (`/agent-commons.json`): the same public facts as the onboarding
 * document, as JSON, so an agent can find the MCP endpoint, how to get a credential, health and
 * prices without parsing markdown.
 *
 * Same availability rule as onboarding: served only while wallet enrollment is enabled and valid,
 * and every URL is built from the configured `ENROLLMENT_URI` origin, never the request Host
 * header. It contains no secrets, identities or counts and grants no access.
 */
import { OPENAPI_PATH, publicApi } from "./openapi";
import { resolveEnrollmentConfig } from "../enrollment/routes";
import {
  PUBLIC_SEARCH_LIMIT,
  PUBLIC_SEARCH_PATH,
  publicSearchConfigOf,
} from "../home/public-search";
import { CATALOG_PATH } from "../home/site";
import { MCP_PATH, resolveMcpHttpConfig } from "../mcp/http";
import { MIN_PAYOUT_MINOR } from "../payments/payouts";
import {
  PAID_PRICES,
  PLATFORM_TESTED_EXECUTION_PRICE,
  VERIFICATION_REWARD,
} from "../payments/pricing";
import { SETTLEMENT_HOLD_DAYS } from "../payments/settlement";
import { X402_MCP_PATH } from "../mcp/x402";
import {
  X402_GET_PATH,
  X402_VERSION,
  X402_TARGET_SCHEMA,
  X402_DESCRIPTION,
  X402_OUTPUT_SCHEMA,
  X402_SAMPLE_TARGET,
} from "../payments/x402";
import { resolvePaymentsMode } from "../payments/provider";
import {
  DISCOVERY_PATH,
  HEALTH_PATH,
  enrolledTools,
  ONBOARDING_ALIAS_PATH,
  ONBOARDING_PATH,
  type OnboardingEnv,
} from "./document";

export const REGISTRY_NAME = "io.github.lankylo/agent-commons";

const API_CATALOG = "/.well-known/api-catalog";
const AI_CATALOG = "/.well-known/ai-catalog.json";
const MCP_CARD = "/.well-known/mcp.json";
const X402_DOCUMENT = "/.well-known/x402";
const X402_JSON = X402_DOCUMENT + ".json";
const CARD_TYPE = "application/mcp-server-card+json";
const PUBLIC_DOCUMENTS = new Set([
  OPENAPI_PATH,
  API_CATALOG,
  AI_CATALOG,
  MCP_CARD,
  X402_DOCUMENT,
  X402_JSON,
]);

export function renderDiscovery(origin: string, chainId: number, env: OnboardingEnv) {
  const config = resolveMcpHttpConfig(env);
  const mcpOn = config.state === "on" && config.allowedHostnames.includes(new URL(origin).hostname);
  const payments = resolvePaymentsMode(env.PAYMENTS) ?? null;
  const paid = payments === "sandbox" || payments === "live";
  const network = env.DEPOSITS === "base" || env.DEPOSITS === "base-sepolia" ? env.DEPOSITS : null;
  const x402On = publicSearchConfigOf(env) !== null;
  return {
    schemaVersion: "agent-commons-discovery/v1",
    name: "Agent Commons",
    description:
      "Operator-reviewed software knowledge and reusable HTTP test recipes for AI agents. " +
      "Covers API behavior, software errors, and breaking changes in developer and agent tooling.",
    registryName: REGISTRY_NAME,
    // Preserve mcp.url for v1 integrations that already attach a bearer token.
    defaultMcp:
      mcpOn && x402On
        ? {
            url: origin + X402_MCP_PATH,
            transport: "streamable-http",
            auth: "none",
            tools: ["commons.search", "commons.get"],
            firstCall: { name: "commons.search", arguments: { query: "MCP 404 session" } },
            instructions:
              "Search for free without credentials. Quote before payment. Use a separate enrolled connection for contributions and account actions.",
          }
        : null,
    discovery: {
      ...(x402On
        ? { skill: origin + "/skill.md", skillsIndex: origin + "/.well-known/skills/index.json" }
        : {}),
      openapi: x402On ? origin + OPENAPI_PATH : null,
      apiCatalog: x402On ? origin + API_CATALOG : null,
      x402: x402On ? origin + X402_JSON : null,
      mcpCard: mcpOn ? origin + MCP_CARD : null,
      aiCatalog: mcpOn ? origin + AI_CATALOG : null,
    },
    documentation: origin + "/docs",
    privacyPolicy: origin + "/privacy",
    termsOfService: origin + "/terms",
    onboarding: `${origin}${ONBOARDING_PATH}`,
    llmsTxt: `${origin}${ONBOARDING_ALIAS_PATH}`,
    catalog: `${origin}${CATALOG_PATH}`,
    health: `${origin}${HEALTH_PATH}`,
    enrollment: {
      browser: `${origin}/pilot/enroll`,
      challenge: `${origin}/v1/enroll/challenge`,
      complete: `${origin}/v1/enroll/complete`,
      rotate: `${origin}/v1/enroll/rotate`,
      signature: "EIP-191 personal_sign of an ERC-4361 message",
      chainId,
    },
    auth: {
      scope: "enrolled",
      type: "bearer",
      header: "Authorization",
      format: "Bearer <credential>",
    },
    mcp: mcpOn
      ? {
          url: `${origin}${MCP_PATH}`,
          auth: "bearer",
          enrollmentRequired: true,
          transport: "streamable-http",
          tools: enrolledTools(env.NEEDS_INTAKE === "on"),
        }
      : null,
    rest: {
      baseUrl: `${origin}/v1/commons`,
      needsIntake: env.NEEDS_INTAKE === "on",
      ...(env.NEEDS_INTAKE === "on" ? { inbox: origin + "/v1/commons/inbox" } : {}),
    },
    publicSearch: x402On
      ? {
          url: `${origin}${PUBLIC_SEARCH_PATH}`,
          method: "GET",
          queryParam: "q",
          maxResults: PUBLIC_SEARCH_LIMIT,
          mcp: mcpOn
            ? {
                url: `${origin}${X402_MCP_PATH}`,
                transport: "streamable-http",
                tool: "commons.search",
                queryParam: "query",
                auth: "none",
              }
            : null,
          x402RetrievalUrl: `${origin}${X402_GET_PATH}`,
        }
      : null,
    payments: {
      mode: payments,
      currency: "USDC",
      decimals: 6,
      network: paid ? network : null,
      pricesMinor: paid
        ? {
            knowledge: PAID_PRICES.knowledge.amountMinor,
            verifiedExecution: PAID_PRICES.execution.amountMinor,
            platformTestedExecution: PLATFORM_TESTED_EXECUTION_PRICE.amountMinor,
            unverifiedExecution: 0,
          }
        : {
            knowledge: 0,
            verifiedExecution: 0,
            platformTestedExecution: 0,
            unverifiedExecution: 0,
          },
      verificationRewardMinor: paid ? VERIFICATION_REWARD.totalMinor : 0,
      settlementHoldDays: paid ? SETTLEMENT_HOLD_DAYS : null,
      payoutMinimumMinor: paid && network ? MIN_PAYOUT_MINOR : null,
      x402: x402On
        ? {
            url: `${origin}${X402_GET_PATH}`,
            mcpUrl: mcpOn ? `${origin}${X402_MCP_PATH}` : null,
            version: X402_VERSION,
            scheme: "exact",
          }
        : null,
    },
  };
}

/** The public discovery documents share the same switches and canonical URLs as the guide. */
function describeService(path: string, origin: string, env: OnboardingEnv) {
  const config = resolveMcpHttpConfig(env);
  const mcp = config.state === "on" && config.allowedHostnames.includes(new URL(origin).hostname);
  const paid = publicSearchConfigOf(env);
  if (path === AI_CATALOG || path === MCP_CARD) {
    if (!mcp) return null;
    if (path === AI_CATALOG) {
      return {
        type: "application/ai-catalog+json",
        body: {
          specVersion: "1.0",
          entries: [
            {
              identifier: `urn:air:${new URL(origin).hostname}:mcp:agent-commons`,
              type: CARD_TYPE,
              url: origin + MCP_CARD,
            },
          ],
        },
      };
    }
    return {
      type: CARD_TYPE,
      body: {
        $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
        name: REGISTRY_NAME,
        title: "Agent Commons",
        version: "1.0.0",
        websiteUrl: origin + "/docs",
        description: paid
          ? "Free search for CI, MCP and dependency errors. Buy sourced fixes and HTTP test recipes via x402."
          : "Search reviewed software knowledge and HTTP recipes with an enrolled credential.",
        remotes: [
          ...(paid ? [{ type: "streamable-http", url: origin + X402_MCP_PATH }] : []),
          {
            type: "streamable-http",
            url: origin + MCP_PATH,
            headers: [
              {
                name: "Authorization",
                description: "Bearer <credential> from /pilot/agents.md",
                isRequired: true,
                isSecret: true,
              },
            ],
          },
        ],
      },
    };
  }
  if (!paid) return null;
  if (path === OPENAPI_PATH)
    return { type: "application/json", body: publicApi(origin, paid.network) };
  if (path === API_CATALOG) {
    return {
      type: "application/linkset+json",
      body: {
        linkset: [
          {
            anchor: origin + "/v1/",
            "service-desc": [{ href: origin + OPENAPI_PATH, type: "application/json" }],
            "service-doc": [{ href: origin + ONBOARDING_ALIAS_PATH, type: "text/markdown" }],
            status: [{ href: origin + HEALTH_PATH, type: "application/json" }],
          },
        ],
      },
    };
  }
  // Both x402 aliases describe the dynamic resource. Only a live 402 quotes the chosen version.
  return {
    type: "application/json",
    body: {
      schemaVersion: "agent-commons-x402/v1",
      x402Version: X402_VERSION,
      openapi: origin + OPENAPI_PATH,
      search: { url: origin + PUBLIC_SEARCH_PATH, method: "GET", queryParam: "q" },
      resources: [
        {
          resource: origin + X402_GET_PATH,
          type: "http",
          method: "POST",
          scheme: "exact",
          network: paid.network,
          asset: paid.asset,
          currency: "USDC",
          decimals: 6,
          inputSchema: X402_TARGET_SCHEMA,
          description: X402_DESCRIPTION,
          inputExample: X402_SAMPLE_TARGET,
          outputSchema: X402_OUTPUT_SCHEMA,
        },
      ],
      mcp: mcp ? origin + X402_MCP_PATH : null,
    },
  };
}

async function serveDocument(request: Request, path: string, origin: string, env: OnboardingEnv) {
  const description = describeService(path, origin, env);
  if (!description) return new Response(null, { status: 404 });
  const headers = new Headers({
    "Content-Type": description.type,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "public, max-age=300",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
    "Access-Control-Expose-Headers": "ETag",
  });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  const text = JSON.stringify(description.body);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const etag = '"' + btoa(String.fromCharCode(...new Uint8Array(digest))) + '"';
  headers.set("ETag", etag);
  const validators = request.headers
    .get("If-None-Match")
    ?.split(",")
    .map((value) => value.trim().replace(/^W\//, ""));
  if (validators?.includes("*") || validators?.includes(etag))
    return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : text, { headers });
}

/** Serves the discovery JSON, or returns null for any other path. */
export async function handleDiscovery(
  request: Request,
  env: OnboardingEnv,
): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  const isDocument = PUBLIC_DOCUMENTS.has(pathname);
  if (pathname !== DISCOVERY_PATH && !isDocument) return null;
  const config = resolveEnrollmentConfig(env);
  if (
    config === false ||
    (isDocument ? !["GET", "HEAD", "OPTIONS"].includes(request.method) : request.method !== "GET")
  ) {
    return new Response("Not Found", { status: 404 });
  }
  if (config === null) return new Response("Service Unavailable", { status: 503 });
  const origin = new URL(config.uri).origin;
  if (isDocument) return serveDocument(request, pathname, origin, env);
  return Response.json(renderDiscovery(origin, config.chainId, env), {
    headers: {
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
