// Operator-only tooling. No imports from the Worker into this module's callers at runtime in production.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  INDEX_PROOF_PATH,
  ALALANET_PROOF_PATH,
  PAYCHECK_PATH,
  alalanetLine,
  paycheckDeclaration,
} from "../src/onboarding/sellers";
import {
  X402_DESCRIPTION,
  X402_GET_PATH,
  X402_SAMPLE_TARGET,
  decodeHeader,
} from "../src/payments/x402";

const domain = "agent-commons.dev";
const site = "https://" + domain;
const endpoint = site + X402_GET_PATH;
const index = "https://402index.io/api/v1";
const listing = index + "/services/1ee4375d-7180-44c0-bde8-9584e9cc181f";
const claims = "https://alalanet.com/v1/claims";

export class SellerError extends Error {}
function requireCheck(condition: unknown, message: string): asserts condition {
  if (!condition) throw new SellerError(message);
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export async function sellers(action: string, dir: string, request: typeof fetch) {
  requireCheck(
    ["prepare", "check", "verify", "update-index"].includes(action),
    "Usage: npm run sellers -- prepare | check | verify | update-index",
  );
  const call = async (
    url: string,
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
    status?: number,
  ) => {
    const res = await request(url, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(url.startsWith(site + "/") ? { "X-Agent-Commons-Test": "1" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    requireCheck(
      status === undefined ? res.ok : res.status === status,
      new URL(url).hostname +
        " returned HTTP " +
        res.status +
        " during " +
        action +
        ". Check the seller guide before retrying.",
    );
    return res;
  };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  async function claim(name: string, url: string, body: unknown) {
    const path = join(dir, name + ".json");
    if (!existsSync(path)) {
      requireCheck(
        action === "prepare",
        "Missing local claim. Run prepare first in the original Codespace.",
      );
      const reply = await (await call(url, body)).json();
      writeFileSync(path, JSON.stringify(reply, null, 2), { flag: "wx", mode: 0o600 });
    }
    return object(JSON.parse(readFileSync(path, "utf8")));
  }
  const owner = await claim("402index", index + "/claim", { domain });
  const token = owner.verification_token;
  requireCheck(
    owner.domain === domain && typeof token === "string" && /^[a-f0-9]{64}$/i.test(token),
    "Unexpected 402 Index claim. Check the private file locally.",
  );
  const hash = createHash("sha256").update(token).digest("hex");
  requireCheck(
    owner.verification_hash === hash &&
      token !== hash &&
      (!owner.verification_url || owner.verification_url === site + INDEX_PROOF_PATH),
    "402 Index proof mismatch. Stop before publishing.",
  );
  if (action === "update-index") {
    const service = object(await (await call(listing)).json());
    requireCheck(
      service.url === endpoint &&
        service.protocol === "x402" &&
        (service.domain_verified === 1 || service.domain_verified === true),
      "Check the listing URL and domain verification before editing.",
    );
    await call(
      listing,
      {
        domain,
        verification_token: token,
        name: "Agent Commons — Software troubleshooting and HTTP test recipes for AI agents",
        category: "developer-tools",
        description:
          X402_DESCRIPTION + " Browse https://agent-commons.dev/catalog for free previews.",
      },
      "PATCH",
    );
    return "402 Index accepted the listing update. Check " + listing;
  }
  const proof = await claim("alalanet", claims, { host: domain });
  const id = proof.claim_id;
  requireCheck(
    typeof id === "string" &&
      /^[a-zA-Z0-9_-]{1,160}$/.test(id) &&
      (!proof.host || proof.host === domain),
    "Check the Alalanet claim ID and host locally.",
  );
  // The public API specifies a line but does not prescribe its response key.
  const override = join(dir, "alalanet-line.txt");
  const line = existsSync(override)
    ? readFileSync(override, "utf8").trimEnd()
    : (proof.line ?? proof.file_content ?? proof.verification_line ?? object(proof.file).content);
  const labelled = "line:" + line;
  requireCheck(
    typeof line === "string" && alalanetLine(labelled) === line && !line.includes(token),
    "Check the public Alalanet line locally. See docs/seller-discovery.md for the fallback.",
  );
  if (action === "prepare") {
    const vars = {
      INDEX402_PUBLIC_PROOF: "sha256:" + hash,
      ALALANET_PUBLIC_PROOF: labelled,
      PAYCHECK_DECLARATION: "on",
    };
    return (
      "Public entries for the top of vars in wrangler.pilot.local.jsonc (keep all other settings):\n" +
      JSON.stringify(vars, null, 2).split("\n").slice(1, -1).join("\n") +
      ","
    );
  }
  for (const [path, expected] of [
    [INDEX_PROOF_PATH, hash],
    [ALALANET_PROOF_PATH, line],
  ]) {
    requireCheck(
      (await (await call(site + path, undefined, "GET", 200)).text()) === expected,
      "Public proof mismatch at " + path,
    );
  }
  const quote = await call(endpoint, X402_SAMPLE_TARGET, "POST", 402);
  const offer = object(decodeHeader(quote.headers.get("PAYMENT-REQUIRED") ?? ""));
  const first = object(Array.isArray(offer.accepts) ? offer.accepts[0] : null);
  const recipient = first.payTo;
  const bazaar = object(object(offer.extensions).bazaar);
  requireCheck(
    typeof recipient === "string" &&
      /^0x[a-f0-9]{40}$/i.test(recipient) &&
      first.network === "eip155:8453" &&
      object(offer.resource).description === X402_DESCRIPTION &&
      isDeepStrictEqual(object(object(bazaar.info).input).body, X402_SAMPLE_TARGET),
    "Live Bazaar quote does not match this release.",
  );
  requireCheck(
    isDeepStrictEqual(
      await (await call(site + PAYCHECK_PATH)).json(),
      paycheckDeclaration(recipient),
    ),
    "PayCheck declaration differs from the live quote.",
  );
  if (action === "check")
    return "Both ownership files, the Base quote and PayCheck declaration match. No payment sent.";
  // Save each success separately so a partial retry skips a completed claim.
  async function verify(name: string, url: string, body: unknown) {
    const marker = join(dir, name + ".verified");
    if (existsSync(marker)) return;
    const result = object(await (await call(url, body, "POST", 200)).json());
    requireCheck(
      name === "402index"
        ? result.status === "verified" && result.domain === domain
        : result.verified !== false &&
            result.success !== false &&
            !result.error &&
            (!result.status || result.status === "verified" || result.status === "ok"),
      name + " did not confirm verification.",
    );
    writeFileSync(marker, "ok", { flag: "wx", mode: 0o600 });
  }
  await verify("402index", index + "/claim/verify", { domain });
  await verify("alalanet", claims + "/" + id + "/verify", {});
  return "402 Index and Alalanet verification completed for these saved claims.";
}
