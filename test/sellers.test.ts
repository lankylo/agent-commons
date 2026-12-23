import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { sellers } from "../scripts/sellers";
import { X402_DESCRIPTION, X402_SAMPLE_TARGET } from "../src/payments/x402";
import { paycheckDeclaration } from "../src/onboarding/sellers";

const domain = "agent-commons.dev";
const token = "c".repeat(64);
const hash = createHash("sha256").update(token).digest("hex");
const line = "alalanet-proof=test";
const payTo = "0x" + "ab".repeat(20);
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "ac-seller-"));
  dirs.push(dir);
  const calls: string[] = [];
  const files = { hash, line, liveLine: line, receiver: payTo, verified: 1, deny: false };
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    expect(init?.redirect).toBe("error");
    const key = init?.method + " " + url.host + path;
    calls.push(key);
    const body = String(init?.body ?? "");
    if (init?.method === "PATCH") {
      expect(key).toBe("PATCH 402index.io/api/v1/services/1ee4375d-7180-44c0-bde8-9584e9cc181f");
      expect(JSON.parse(body)).toEqual({
        domain,
        verification_token: token,
        category: "developer-tools",
        name: expect.stringContaining("Agent Commons"),
        description: expect.stringContaining(X402_DESCRIPTION),
      });
      return Response.json({ ok: true });
    }
    expect(body).not.toContain(token);
    if (path === "/api/v1/claim")
      return Response.json({ domain, verification_token: token, verification_hash: files.hash });
    if (path === "/v1/claims")
      return Response.json({ claim_id: "test-id", line: files.line }, { status: 201 });
    if (path.endsWith("402index-verify.txt")) return new Response(hash);
    if (path.endsWith("alalanet.txt")) return new Response(files.liveLine);
    if (path.endsWith("paycheck.json")) return Response.json(paycheckDeclaration(files.receiver));
    if (path === "/v1/x402/get") {
      expect(JSON.parse(body)).toEqual(X402_SAMPLE_TARGET);
      expect(init?.headers).toHaveProperty("X-Agent-Commons-Test", "1");
      const offer = {
        resource: { description: X402_DESCRIPTION },
        accepts: [{ payTo, network: "eip155:8453" }],
        extensions: { bazaar: { info: { input: { body: X402_SAMPLE_TARGET } } } },
      };
      return new Response(null, {
        status: 402,
        headers: { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(offer)).toString("base64") },
      });
    }
    if (path === "/api/v1/claim/verify") return Response.json({ domain, status: "verified" });
    if (path === "/v1/claims/test-id/verify")
      return files.deny ? new Response(token, { status: 403 }) : Response.json({ verified: true });
    if (path.startsWith("/api/v1/services/"))
      return Response.json({
        url: "https://agent-commons.dev/v1/x402/get",
        protocol: "x402",
        domain_verified: files.verified,
      });
    throw new Error("Unexpected test request");
  };
  return { run: (action: string) => sellers(action, dir, request), dir, files, calls };
}
it("keeps editing authority local, reuses claims and limits the listing patch", async () => {
  const { run, calls, dir, files } = setup();
  const vars = await run("prepare");
  expect(vars).toContain("sha256:" + hash);
  expect(vars).toContain("line:" + line);
  expect(vars).not.toContain(token);
  expect(statSync(join(dir, "402index.json")).mode & 0o777).toBe(0o600);
  expect(await run("prepare")).toBe(vars);
  expect(calls).toHaveLength(2);
  await run("check");
  expect(calls.some((c) => c.endsWith("/verify"))).toBe(false);
  files.deny = true;
  await expect(run("verify")).rejects.toThrow(/HTTP 403/);
  files.deny = false;
  await run("verify");
  expect(calls.filter((c) => c.endsWith("/claim/verify"))).toHaveLength(1);
  files.verified = 0;
  await expect(run("update-index")).rejects.toThrow(/domain verification/);
  files.verified = 1;
  expect(await run("update-index")).not.toContain(token);
  expect(calls.filter((c) => c.startsWith("PATCH"))).toHaveLength(1);
});
it("refuses mismatched hashes, handles a manual public line and stops before verification on stale files", async () => {
  const bad = setup();
  bad.files.hash = token;
  await expect(bad.run("prepare")).rejects.toThrow(/proof mismatch/);
  const { run, calls, dir, files } = setup();
  files.line = token;
  await expect(run("prepare")).rejects.toThrow(/public Alalanet/);
  writeFileSync(join(dir, "alalanet-line.txt"), line + "\n");
  await run("prepare");
  files.liveLine = "wrong";
  await expect(run("verify")).rejects.toThrow(/proof mismatch/);
  files.liveLine = line;
  files.receiver = "0x" + "ef".repeat(20);
  await expect(run("verify")).rejects.toThrow(/PayCheck/);
  expect(calls.some((c) => c.endsWith("/verify"))).toBe(false);
});
