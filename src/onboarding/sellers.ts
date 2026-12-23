import { resolveEnrollmentConfig, type EnrollmentEnv } from "../enrollment/routes";
import { publicSearchConfigOf } from "../home/public-search";
import { X402_GET_PATH, X402_SAMPLE_TARGET, type X402Env } from "../payments/x402";

export const INDEX_PROOF_PATH = "/.well-known/402index-verify.txt";
export const ALALANET_PROOF_PATH = "/.well-known/alalanet.txt";
export const PAYCHECK_PATH = "/.well-known/paycheck.json";

export interface SellerEnv extends EnrollmentEnv, X402Env {
  readonly INDEX402_PUBLIC_PROOF?: string;
  readonly ALALANET_PUBLIC_PROOF?: string;
  readonly PAYCHECK_DECLARATION?: string;
  readonly PILOT_MODE?: string;
}

// Require a typed public value from the setup tool. A bare editing token must
// never work as a verification file. No credentials are needed at runtime.
export function indexHash(value: unknown) {
  return typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value) ? value.slice(7) : null;
}

export function alalanetLine(value: unknown) {
  if (typeof value !== "string" || !/^line:[A-Za-z0-9][A-Za-z0-9._:/=+ -]{0,254}$/.test(value))
    return null;
  const line = value.slice(5);
  if (/^(?:bearer |ac1_|0x[a-f0-9]{64}$|[a-f0-9]{64}$)/i.test(line)) return null;
  return line;
}

export function paycheckDeclaration(payTo: string) {
  return {
    payTo: [payTo],
    requests: { [X402_GET_PATH]: { method: "POST", body: X402_SAMPLE_TARGET } },
  };
}

export function handleSellerFile(request: Request, env: SellerEnv): Response | null {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path !== INDEX_PROOF_PATH && path !== ALALANET_PROOF_PATH && path !== PAYCHECK_PATH)
    return null;
  const headers = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
  };
  const missing = () => new Response(null, { status: 404, headers });
  const site = resolveEnrollmentConfig(env);
  if (!site || url.protocol !== "https:" || url.origin !== new URL(site.uri).origin)
    return missing();
  let body: string | null;
  if (path === PAYCHECK_PATH) {
    const paid = publicSearchConfigOf(env);
    if (env.PAYCHECK_DECLARATION !== "on" || paid?.network !== "eip155:8453") return missing();
    body = JSON.stringify(paycheckDeclaration(paid.payTo));
  } else {
    body =
      path === INDEX_PROOF_PATH
        ? indexHash(env.INDEX402_PUBLIC_PROOF)
        : alalanetLine(env.ALALANET_PUBLIC_PROOF);
  }
  if (!body) return missing();
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405, headers: { ...headers, Allow: "GET, HEAD" } });
  const type = path === PAYCHECK_PATH ? "application/json" : "text/plain";
  return new Response(request.method === "HEAD" ? null : body, {
    headers: { ...headers, "Content-Type": type + "; charset=utf-8" },
  });
}
