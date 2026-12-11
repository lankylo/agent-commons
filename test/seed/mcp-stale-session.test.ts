import { McpServer, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { expect, it } from "vitest";

async function start(sessionId: string) {
  const server = new McpServer({ name: "session-recovery-fixture", version: "1.0.0" });
  server.registerTool("read_status", { description: "Returns a read-only result" }, async () => ({
    content: [{ type: "text", text: "ready" }],
  }));
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    sessionIdGenerator: () => sessionId,
  });
  await server.connect(transport);
  return { server, transport };
}

function post(
  transport: WebStandardStreamableHTTPServerTransport,
  message: Record<string, unknown>,
  sessionId?: string,
) {
  return transport.handleRequest(
    new Request("https://example.test/mcp", {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-11-25",
        ...(sessionId && { "Mcp-Session-Id": sessionId }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
    }),
  );
}

async function initialize(transport: WebStandardStreamableHTTPServerTransport): Promise<string> {
  const response = await post(transport, {
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "fixture", version: "1.0.0" },
    },
  });
  expect(response.status).toBe(200);
  const sessionId = response.headers.get("Mcp-Session-Id");
  if (sessionId === null) throw new Error("Expected a stateful session ID");
  expect((await post(transport, { method: "notifications/initialized" }, sessionId)).status).toBe(
    202,
  );
  return sessionId;
}

it("recovers a stale MCP session with a fresh initialize and a read-only call", async () => {
  const original = await start("original-session");
  const active = await start("active-session");
  const replacement = await start("replacement-session");
  try {
    const old = await initialize(original.transport);
    expect((await post(original.transport, { id: 2, method: "tools/list" }, old)).status).toBe(200);
    await original.server.close();

    await initialize(active.transport);
    const stale = await post(active.transport, { id: 3, method: "tools/list" }, old);
    expect(stale.status).toBe(404);
    expect(await stale.json()).toMatchObject({ error: { message: "Session not found" } });

    const current = await initialize(replacement.transport);
    expect(current).toBe("replacement-session");
    const result = await post(
      replacement.transport,
      {
        id: 4,
        method: "tools/call",
        params: { name: "read_status", arguments: {} },
      },
      current,
    );
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      result: { content: [{ type: "text", text: "ready" }] },
    });
  } finally {
    await Promise.all([original.server.close(), active.server.close(), replacement.server.close()]);
  }
});
