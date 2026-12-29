import type { CallIssue } from "../mcp/call-issues";
import { TEST_HEADER } from "./demand";

type Endpoint = "public" | "enrolled";
type Stage =
  | "transport"
  | "initialize"
  | "initialized"
  | "discover"
  | "list"
  | "search"
  | "get"
  | "other"
  | "unknown";
type Success = "success" | "empty" | "unchanged" | "quote" | "settled";
type Failure =
  | CallIssue
  | "internalError"
  | "paymentRequired"
  | "paymentRejected"
  | "auth"
  | "forbidden"
  | "headers"
  | "invalid"
  | "notFound"
  | "tooLarge"
  | "limited"
  | "unavailable"
  | "refused"
  | "unknownTool";
type Outcome = "request" | Success | Failure;
type Row = {
  endpoint: Endpoint;
  stage: Stage;
  outcome: Outcome;
  total: number;
  missing: number;
  rejected: number;
};

function failure(status: number, endpoint: Endpoint): Failure {
  switch (status) {
    case 400:
    case 422:
      return "invalid";
    case 401:
      return "auth";
    case 402:
      return endpoint === "public" ? "paymentRejected" : "paymentRequired";
    case 403:
      return "forbidden";
    case 404:
      return "notFound";
    case 406:
    case 415:
      return "headers";
    case 413:
      return "tooLarge";
    case 429:
      return "limited";
    default:
      return status >= 500 ? "unavailable" : "refused";
  }
}

// Reduce the already bounded, parsed frame immediately. Never retain the frame or arbitrary names.
function stageOf(message: object, endpoint: Endpoint): Stage {
  const { method, params } = message as { method?: unknown; params?: { name?: unknown } };
  switch (method) {
    case "initialize":
      return "initialize";
    case "notifications/initialized":
      return "initialized";
    case "server/discover":
      return "discover";
    case "tools/list":
      return "list";
    case "tools/call":
      switch (params?.name) {
        case "commons.search":
          return "search";
        case "commons.get":
          return "get";
        case "commons.contribute":
        case "commons.feedback":
        case "commons.purchase":
        case "commons.inbox":
          return endpoint === "enrolled" ? "other" : "unknown";
        default:
          return "unknown";
      }
    default:
      return "transport";
  }
}

export interface McpActivity {
  frame(message: object, issue?: CallIssue): void;
  tool(status: number, success?: Success | "internalError"): Promise<void>;
}

/**
 * One observer per remote request. SSE headers may precede tool execution, so record the
 * HTTP request and tool outcome independently. Never clone or consume an SDK stream here.
 */
export async function observeMcp(
  request: Request,
  endpoint: Endpoint,
  env: { DB?: D1Database; NOW?: () => Date },
  ctx: Pick<ExecutionContext, "waitUntil"> | undefined,
  handle: (activity: McpActivity) => Promise<Response>,
) {
  const db = env.DB;
  const enabled = request.method === "POST" && request.headers.get(TEST_HEADER) !== "1";
  const started = env.NOW?.() ?? new Date();
  let stage: Stage = "transport";
  let issue: CallIssue | undefined;
  let finished = false;
  async function finish(outcome: Outcome, issueTable = false) {
    if (finished) return;
    finished = true;
    return write(outcome, stage, issueTable);
  }
  async function write(outcome: Outcome, operation: Stage = stage, issueTable = false) {
    if (!db || !enabled) return;
    try {
      const day = started.toISOString().slice(0, 10);
      // Header presence only. Never inspect the scheme or token for reporting.
      const auth = endpoint === "enrolled" && operation === "transport" && outcome === "auth";
      const supplied = auth && request.headers.has("Authorization");
      const statement = auth
        ? db
            .prepare(
              `INSERT INTO mcp_daily_counts(day,endpoint,stage,outcome,count,auth_missing,auth_rejected)
           VALUES (?,?,?,?,1,?,?) ON CONFLICT(day,endpoint,stage,outcome) DO UPDATE SET
             count=count+1, auth_missing=auth_missing+excluded.auth_missing,
             auth_rejected=auth_rejected+excluded.auth_rejected`,
            )
            .bind(day, endpoint, operation, outcome, supplied ? 0 : 1, supplied ? 1 : 0)
        : db
            .prepare(
              `INSERT INTO ${issueTable ? "mcp_call_issues" : "mcp_daily_counts"}(day,endpoint,stage,outcome,count)
           VALUES (?,?,?,?,1) ON CONFLICT(day,endpoint,stage,outcome) DO UPDATE SET count=count+1`,
            )
            .bind(day, endpoint, operation, outcome);
      const pending = statement.run().catch(() => undefined);
      if (ctx) ctx.waitUntil(pending);
      else await pending;
    } catch {
      // Reporting must never affect a tool result, a charge or protocol handling.
    }
  }
  const response = await handle({
    frame(message, problem) {
      stage = stageOf(message, endpoint);
      if (stage === "search" || stage === "get" || stage === "other") issue = problem;
    },
    tool(status, success = "success") {
      if (status === 402 && success === "quote") return finish("quote");
      if (success === "internalError") return finish("internalError", true);
      return finish(status >= 200 && status < 300 ? success : failure(status, endpoint));
    },
  });
  // Disabled endpoints, auxiliary GET/DELETE probes and unrelated successful messages are excluded.
  if (!response.ok && response.status !== 404)
    await write(failure(response.status, endpoint), "transport");
  else if (response.ok && stage !== "transport") {
    await write(stage === "unknown" ? "unknownTool" : "request");
    // Only a known pre-dispatch refusal is terminal. A valid SSE handler
    // can still finish after the HTTP response has started.
    if (issue) await finish(issue, true);
  }
  return response;
}

function summarize(rows: Row[]) {
  const n = (stage: Stage, outcome: Outcome = "request") =>
    rows.find((r) => r.stage === stage && r.outcome === outcome)?.total ?? 0;
  const failures = rows
    .filter(
      (r) => !["request", "success", "empty", "unchanged", "quote", "settled"].includes(r.outcome),
    )
    .map(({ stage, outcome, total }) => ({ stage, reason: outcome, count: total }));
  function tools(stage: "search" | "get" | "other") {
    const attempts = n(stage);
    const completed = rows
      .filter((r) => r.stage === stage && r.outcome !== "request")
      .reduce((sum, r) => sum + r.total, 0);
    return { attempts, withoutOutcome: Math.max(0, attempts - completed) };
  }
  return {
    initializeRequests: n("initialize"),
    initialized: n("initialized"),
    discoverRequests: n("discover"),
    listRequests: n("list"),
    searchDiagnostics: {
      matched: n("search", "success"),
      missingId: n("search", "missingId"),
      missingArgument: n("search", "missingArgument"),
      invalidArguments: n("search", "invalidArguments"),
      unsupportedValue: n("search", "unsupportedValue"),
      invalidQuery: n("search", "invalid"),
      internalErrors: n("search", "internalError"),
      disabled: n("search", "toolDisabled"),
    },
    searches: {
      ...tools("search"),
      successful: n("search", "success") + n("search", "empty"),
      empty: n("search", "empty"),
    },
    retrievals: {
      ...tools("get"),
      quotes: n("get", "quote"),
      delivered: n("get", "success") + n("get", "settled"),
      withSettlement: n("get", "settled"),
      unchanged: n("get", "unchanged"),
    },
    otherTools: { ...tools("other"), successful: n("other", "success") },
    failures,
  };
}

export async function mcpActivitySummary(
  db: D1Database,
  sinceDay: string,
  untilDay = "9999-12-31",
) {
  const { results } = await db
    .prepare(
      `SELECT endpoint, stage, outcome, SUM(count) AS total,
    SUM(auth_missing) AS missing, SUM(auth_rejected) AS rejected
  FROM mcp_daily_counts WHERE day >= ?1 AND day < ?2 GROUP BY endpoint,stage,outcome
  UNION ALL
  SELECT endpoint,stage,outcome,SUM(count) AS total,0 AS missing,0 AS rejected
  FROM mcp_call_issues WHERE day >= ?1 AND day < ?2 GROUP BY endpoint,stage,outcome
  ORDER BY total DESC,stage,outcome`,
    )
    .bind(sinceDay, untilDay)
    .all<Row>();
  const enrolled = results.filter((r) => r.endpoint === "enrolled");
  const auth = enrolled.find((r) => r.stage === "transport" && r.outcome === "auth");
  const { total, missing, rejected } = auth ?? { total: 0, missing: 0, rejected: 0 };
  return {
    public: summarize(results.filter((r) => r.endpoint === "public")),
    enrolled: {
      ...summarize(enrolled),
      authentication: { total, missing, rejected, unclassified: total - missing - rejected },
    },
  };
}
