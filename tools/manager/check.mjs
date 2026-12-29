// Run from a trusted checkout. Never follow redirects or print remote content.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const endpoint = "https://agent-commons.dev/mcp/manager";
const expected = ["manager.overview", "manager.queue", "manager.record", "manager.traction"];

export async function checkManager(token, send = fetch) {
  if (!/^acm\.[a-f0-9]{64}$/.test(token ?? "")) throw new Error("Invalid manager token format");
  const client = new Client({ name: "agent-commons-manager-check", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers: { Authorization: "Bearer " + token } },
    fetch: (url, init) => {
      if (String(url) !== endpoint) throw new Error("Unexpected URL");
      return send(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15000) });
    },
  });
  try {
    await client.connect(transport);
    if (client.getServerVersion()?.version !== "1.4.0")
      throw new Error("Check the Manager deployment");
    const { tools, nextCursor } = await client.listTools();
    if (
      nextCursor ||
      tools.length !== expected.length ||
      !expected.every((name) =>
        tools.some(
          (t) =>
            t.name === name &&
            t.annotations?.readOnlyHint === true &&
            t.annotations.destructiveHint === false &&
            t.annotations.openWorldHint === false,
        ),
      )
    )
      throw new Error("Unexpected manager inventory");
    const result = await client.callTool({ name: "manager.overview", arguments: {} });
    if (
      result.isError ||
      result.structuredContent?.schemaVersion !== "manager-report/v1" ||
      typeof result.structuredContent?.historyHealth?.overdue !== "boolean" ||
      !Number.isInteger(result.structuredContent?.work?.pendingReviews) ||
      !Number.isInteger(result.structuredContent?.work?.executionReviewsOverdue) ||
      !Number.isInteger(result.structuredContent?.work?.executionReviewsDueSoon)
    )
      throw new Error("Overview unavailable");
    const queue = await client.callTool({ name: "manager.queue", arguments: {} });
    const reviews = queue.structuredContent?.executionReviews;
    if (
      queue.isError ||
      reviews?.windowDays !== 7 ||
      !Array.isArray(reviews.overdue) ||
      !Array.isArray(reviews.dueSoon) ||
      reviews.overdue.length > 10 ||
      reviews.dueSoon.length > 10
    )
      throw new Error("Execution review queue unavailable");
    const history = await client.callTool({
      name: "manager.traction",
      arguments: { historyDays: 7 },
    });
    const current = history.structuredContent?.current;
    if (
      history.isError ||
      history.structuredContent?.days !== 7 ||
      !Array.isArray(history.structuredContent?.recentChanges) ||
      !Number.isInteger(history.structuredContent?.readCoverageDays) ||
      !Number.isInteger(current?.coveredDays) ||
      current.coveredDays < 0 ||
      current.coveredDays > 7
    )
      throw new Error("Daily history unavailable");
  } finally {
    await client.close();
  }
}

if (import.meta.main) {
  try {
    await checkManager(process.env.AGENT_COMMONS_MANAGER_TOKEN);
    console.log(
      "Manager connected. Four read-only tools, overview, history and Execution retest queue passed.",
    );
  } catch {
    console.error(
      "Manager check failed. Check deployment, MCP host, manager secret and connectivity. Keep secrets private.",
    );
    process.exitCode = 1;
  }
}
