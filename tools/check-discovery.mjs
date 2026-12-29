// Public GET and HEAD checks only. Confirm that non-browser clients reach the
// docs and receive the new endpoint guidance. Never follow redirects.
const origin = "https://agent-commons.dev";
const pages = [
  "/",
  "/index.md",
  "/docs",
  "/docs.md",
  "/privacy",
  "/privacy.md",
  "/terms",
  "/terms.md",
];
export async function checkDiscovery(send = fetch) {
  const failures = [];
  async function check(path, method, type) {
    try {
      const response = await send(origin + path, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: { "User-Agent": "Python-urllib/3.12", Accept: type, "X-Agent-Commons-Test": "1" },
      });
      if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0] !== type) {
        failures.push(
          method + " " + path + " returned HTTP " + response.status + " or unexpected content type",
        );
      } else if (type === "application/json") {
        const { defaultMcp, mcp } = await response.json();
        if (
          defaultMcp?.url !== origin + "/mcp/x402" ||
          defaultMcp.auth !== "none" ||
          defaultMcp.firstCall?.name !== "commons.search" ||
          mcp?.url !== origin + "/mcp" ||
          mcp.auth !== "bearer"
        ) {
          failures.push("Check the deployed Worker and agent-commons.json cache");
        }
      }
      if (!response.bodyUsed) await response.body?.cancel();
    } catch {
      failures.push(method + " " + path + " could not be verified");
    }
  }
  for (const path of pages)
    for (const method of ["GET", "HEAD"])
      await check(path, method, path.endsWith(".md") ? "text/markdown" : "text/html");
  await check("/agent-commons.json", "GET", "application/json");
  return failures;
}
if (import.meta.main) {
  const failures = await checkDiscovery();
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
  } else
    console.log(
      "All eight public pages passed GET and HEAD. Public and enrolled MCP guidance matched.",
    );
}
