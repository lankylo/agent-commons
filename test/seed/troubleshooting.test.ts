import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateKnowledgeContribution } from "../../src/registry/knowledge";
import { sourceFetchTarget } from "../../src/registry/source-check";

describe("paid troubleshooting seeds", () => {
  it.each([
    "cloudflare-d1-sql-variables",
    "mcp-http-not-acceptable",
    "pnpm-outdated-lockfile",
    "pydantic-basesettings-migration",
    "mcp-http-session-not-found",
    "npm-ci-rollup-native-module",
    "github-actions-pr-comment-403",
  ])("%s is valid Knowledge linked to pinned source lines", (slug) => {
    const payload = JSON.parse(readFileSync(`seed/knowledge/${slug}.json`, "utf8"));
    const result = validateKnowledgeContribution(payload.contribution);
    expect(result.ok).toBe(true);
    expect(payload.contribution.verification).toEqual({ method: "source-checked" });
    for (const source of payload.contribution.sources) {
      expect(sourceFetchTarget(source.uri)).toMatchObject({
        url: expect.stringMatching(
          /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[\da-f]{40}\//,
        ),
        lines: [expect.any(Number), expect.any(Number)],
      });
      expect(source.hash.digest).toMatch(/^[\da-f]{64}$/);
    }
  });
});
