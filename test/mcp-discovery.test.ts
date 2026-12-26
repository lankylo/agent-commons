import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("benchmarks both public tool titles offline and reports misses separately from ranks", () => {
  const output = execFileSync(
    process.execPath,
    ["--import", "tsx", "scripts/mcp-discovery.ts", "--json"],
    { encoding: "utf8" },
  );
  const rows = JSON.parse(output);
  expect(rows).toContainEqual({
    query: "CI failure",
    target: "commons.search",
    withoutTitle: null,
    withTitle: expect.any(Number),
  });
  expect(rows).toContainEqual({
    query: "retrieve diagnostic recipe",
    target: "commons.get",
    withoutTitle: null,
    withTitle: expect.any(Number),
  });
  expect(rows).toContainEqual({
    query: "MCP 404 session",
    target: "commons.search",
    withoutTitle: expect.any(Number),
    withTitle: expect.any(Number),
  });
});
