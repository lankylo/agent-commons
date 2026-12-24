import { expect, it } from "vitest";
import { checkQuotes, type Probe } from "../scripts/check-quotes";
import { X402_SAMPLE_TARGET } from "../src/payments/x402";

function fake(baseline: boolean, omit = "") {
  const calls: string[] = [];
  const request: Probe = async (url, init) => {
    expect(url).toBe("https://agent-commons.dev/v1/x402/get");
    expect(init.redirect).toBe("error");
    expect(init.credentials).toBe("omit");
    const headers = new Headers(init.headers);
    expect(headers.has("Authorization") || headers.has("Payment-Signature")).toBe(false);
    const options = init.method === "OPTIONS";
    calls.push(init.method!);
    if (!options) {
      expect(headers.get("X-Agent-Commons-Test")).toBe("1");
      expect(init.body).toBe(JSON.stringify(X402_SAMPLE_TARGET));
    }
    const reply = new Headers();
    if (!options) reply.set("payment-required", "unprinted");
    if (!baseline) {
      reply.set("Access-Control-Allow-Origin", "*");
      reply.set("Access-Control-Allow-Methods", "POST");
      reply.set("Access-Control-Allow-Headers", "Content-Type, PAYMENT-SIGNATURE");
      reply.set(
        "Access-Control-Expose-Headers",
        "PAYMENT-REQUIRED, PAYMENT-RESPONSE, Server-Timing",
      );
      reply.set("Cache-Control", "private, no-store");
      reply.set("server-timing", "limit;dur=23, lookup;dur=10, quote;dur=34");
    }
    if (omit) reply.delete(omit);
    return new Response(null, { status: options ? 204 : 402, headers: reply });
  };
  return { request, calls };
}

it.each([false, true])("measures only three unsigned quotes (baseline=%s)", async (baseline) => {
  const { request, calls } = fake(baseline);
  const report = await checkQuotes(request, baseline);
  expect(calls).toEqual([...(baseline ? [] : ["OPTIONS"]), "POST", "POST", "POST"]);
  expect(report).toContain("Median");
  expect(report.includes("lookup=10 ms")).toBe(!baseline);
  expect(report).not.toContain("unprinted");
});
it.each([
  "access-control-allow-headers",
  "access-control-expose-headers",
  "server-timing",
  "payment-required",
])("stops on missing %s", async (name) => {
  const { request, calls } = fake(false, name);
  await expect(checkQuotes(request, false)).rejects.toThrow();
  expect(calls.length).toBeLessThanOrEqual(2);
});
