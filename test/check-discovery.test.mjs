import { expect, it } from "vitest";
import { checkDiscovery } from "../tools/check-discovery.mjs";

it("checks GET and HEAD as a non-browser client without sending credentials", async () => {
  const seen = [];
  const origin = "https://agent-commons.dev";
  const failures = await checkDiscovery(async (url, options) => {
    seen.push([url, options.method]);
    expect(url.startsWith(origin + "/")).toBe(true);
    expect(options.redirect).toBe("error");
    expect(options.headers).toEqual({
      "User-Agent": "Python-urllib/3.12",
      "X-Agent-Commons-Test": "1",
      Accept: expect.any(String),
    });
    if (url.endsWith(".json"))
      return Response.json({
        defaultMcp: {
          url: origin + "/mcp/x402",
          auth: "none",
          firstCall: { name: "commons.search" },
        },
        mcp: { url: origin + "/mcp", auth: "bearer" },
      });
    return new Response(null, {
      headers: {
        "Content-Type": url.endsWith(".md") ? "text/markdown; charset=utf-8" : "text/html",
      },
    });
  });
  expect(failures).toEqual([]);
  expect(new Set(seen.map((row) => row.join(" "))).size).toBe(17);
});
it("flags a blocked client and stale guidance without printing remote bodies", async () => {
  const failures = await checkDiscovery(async (url) =>
    url.endsWith(".json") ? Response.json({}) : new Response("private-fixture", { status: 403 }),
  );
  expect(failures).toHaveLength(17);
  expect(failures[0]).toContain("403");
  expect(failures.at(-1)).toContain("agent-commons.json");
  expect(JSON.stringify(failures)).not.toContain("private-fixture");
});
