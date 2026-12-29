import { it, expect } from "vitest";
import { checkManager } from "../tools/manager/check.mjs";
import worker from "../src/index";

const manager = "acm." + "0123456789abcdef".repeat(4);
const DB = {
  prepare(sql) {
    return {
      bind() {
        return this;
      },
      async all() {
        if (
          [
            "manager_days",
            "manager_events",
            "WITH tasks",
            "FROM needs_reports",
            "FROM ranked",
          ].some((table) => sql.includes(table))
        )
          return { results: [] };
        throw new Error("Unexpected query");
      },
      async first() {
        if (sql.includes("pendingReviews"))
          return { pendingReviews: 0, executionReviewsOverdue: 0, executionReviewsDueSoon: 0 };
        if (sql.includes("reconciliation_runs")) return null;
        if (sql.includes("knowledge_sources")) return { n: 0 };
        throw new Error("Unexpected query");
      },
    };
  },
};

it("checks the real manager protocol at the pinned origin without following redirects", async () => {
  const requests = [];
  const send = async (url, init) => {
    expect(String(url)).toBe("https://agent-commons.dev/mcp/manager");
    expect(init.redirect).toBe("error");
    const request = new Request(url, init);
    if (request.method === "POST") {
      expect(request.headers.get("Authorization")).toBe("Bearer " + manager);
      const body = await request.clone().json();
      expect(JSON.stringify(body)).not.toContain(manager);
      if (body.method === "tools/call") requests.push(body.params.name);
    }
    return worker.fetch(request, {
      DB,
      MCP_HTTP: "on",
      MCP_ALLOWED_HOSTNAMES: "agent-commons.dev",
      MANAGER_TOKEN: manager,
    });
  };
  await checkManager(manager, send);
  expect(requests).toEqual(["manager.overview", "manager.queue", "manager.traction"]);
});

it("rejects non-manager credentials before making a request", async () => {
  let sent = false;
  await expect(
    checkManager("test-only-reviewer-token", async () => {
      sent = true;
    }),
  ).rejects.toThrow("Invalid manager token format");
  expect(sent).toBe(false);
});
