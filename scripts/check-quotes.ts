import { X402_GET_PATH, X402_SAMPLE_TARGET } from "../src/payments/x402";
import { TEST_HEADER } from "../src/registry/demand";

const endpoint = "https://agent-commons.dev" + X402_GET_PATH;
const origin = "https://client.example.org";

function tokens(response: Response, name: string) {
  return (response.headers.get(name) ?? "")
    .toLowerCase()
    .split(",")
    .map((value) => value.trim());
}

function checkCors(response: Response) {
  if (
    response.headers.get("Access-Control-Allow-Origin") !== "*" ||
    response.headers.has("Access-Control-Allow-Credentials")
  )
    throw Error("Check the public CORS policy.");
}

export type Probe = (url: string, init: RequestInit & { credentials: "omit" }) => Promise<Response>;

/** Fixed public endpoint, no redirects, no wallet or credentials. */
export async function checkQuotes(request: Probe, baseline: boolean) {
  const call = (init: RequestInit) =>
    request(endpoint, {
      ...init,
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(15000),
    });
  if (!baseline) {
    const preflight = await call({
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,payment-signature",
      },
    });
    if (preflight.status !== 204)
      throw Error("Preflight returned HTTP " + preflight.status + ". Expected 204.");
    checkCors(preflight);
    const allowed = tokens(preflight, "Access-Control-Allow-Headers");
    if (
      !tokens(preflight, "Access-Control-Allow-Methods").includes("post") ||
      !allowed.includes("content-type") ||
      !allowed.includes("payment-signature") ||
      allowed.includes("authorization")
    )
      throw Error("Check the allowed preflight method and headers.");
  }
  const timings: number[] = [];
  const report: string[] = [];
  for (let n = 0; n < 3; n++) {
    const started = performance.now();
    const quote = await call({
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", [TEST_HEADER]: "1" },
      body: JSON.stringify(X402_SAMPLE_TARGET),
    });
    const ms = Math.round(performance.now() - started);
    await quote.arrayBuffer();
    if (quote.status !== 402 || !quote.headers.get("payment-required"))
      throw Error("Expected HTTP 402 with PAYMENT-REQUIRED. Received HTTP " + quote.status + ".");
    let stages = "";
    if (!baseline) {
      checkCors(quote);
      const exposed = tokens(quote, "Access-Control-Expose-Headers");
      if (
        !["payment-required", "payment-response", "server-timing"].every((field) =>
          exposed.includes(field),
        ) ||
        !tokens(quote, "Cache-Control").includes("no-store")
      )
        throw Error("Check exposed payment headers and cache policy.");
      const metrics = tokens(quote, "Server-Timing");
      stages = ["limit", "lookup", "quote"]
        .map((name) => {
          const match = metrics.find((item) => item.startsWith(name + ";dur="));
          if (!match || !/^(limit|lookup|quote);dur=\d+$/.test(match))
            throw Error("Missing or invalid quote timing.");
          return match.replace(";dur=", "=") + " ms";
        })
        .join(", ");
    }
    timings.push(ms);
    report.push("HTTP 402 in " + ms + " ms" + (stages ? " | " + stages : ""));
  }
  report.push(
    "Median time to response headers: " +
      timings.sort((a, b) => a - b)[1] +
      " ms. No payment sent.",
  );
  return report.join("\n");
}
