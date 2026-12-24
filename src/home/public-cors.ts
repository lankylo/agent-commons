import { X402_GET_PATH } from "../payments/x402";
import { SKILL_HEADER } from "../registry/discovery-usage";
import { isContributionIdFormat } from "../registry/references";
import { PUBLIC_SEARCH_PATH } from "./public-search";
import { CATALOG_PATH } from "./site";

const reads = { methods: ["GET"], headers: ["Content-Type", "If-None-Match"] };
const preview = { ...reads, methods: ["GET", "HEAD"] };
const purchase = {
  methods: ["POST"],
  headers: ["Content-Type", "PAYMENT-SIGNATURE", SKILL_HEADER],
};

// Only public, credential-free REST routes. Never authorize a browser origin on MCP,
// enrollment, account or reviewer routes. A payment still requires its own signature.
function policy(path: string) {
  if (path === X402_GET_PATH) return purchase;
  if (path === PUBLIC_SEARCH_PATH) return reads;
  if (
    path.startsWith(CATALOG_PATH + "/") &&
    path.endsWith(".json") &&
    isContributionIdFormat(path.slice(CATALOG_PATH.length + 1, -5))
  )
    return preview;
  return null;
}

export function publicPreflight(request: Request, path: string): Response | null {
  if (request.method !== "OPTIONS") return null;
  const rule = policy(path);
  if (!rule) return null;
  const method = request.headers.get("Access-Control-Request-Method");
  const fields = request.headers.get("Access-Control-Request-Headers")?.split(",") ?? [];
  if (
    (method && !rule.methods.includes(method)) ||
    fields.some(
      (field) =>
        !rule.headers.some((allowed) => allowed.toLowerCase() === field.trim().toLowerCase()),
    )
  ) {
    return new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": rule.methods.join(", "),
      "Access-Control-Allow-Headers": rule.headers.join(", "),
      "Access-Control-Max-Age": "600",
      "Cache-Control": "no-store",
    },
  });
}

export function publicResponse(request: Request, path: string, response: Response): Response {
  const rule = policy(path);
  if (!rule?.methods.includes(request.method)) return response;
  const out = new Response(response.body, response);
  out.headers.set("Access-Control-Allow-Origin", "*");
  if (rule === purchase) {
    out.headers.set("Cache-Control", "private, no-store");
    out.headers.set(
      "Access-Control-Expose-Headers",
      "PAYMENT-REQUIRED, PAYMENT-RESPONSE, Retry-After, Server-Timing",
    );
  }
  return out;
}
