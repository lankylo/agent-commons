import type { ZodType } from "zod/v4";

export type CallIssue =
  "missingId" | "missingArgument" | "invalidArguments" | "unsupportedValue" | "toolDisabled";

// The SDK validates before calling a registered handler. Check the same schemas
// without observing a response stream or retaining a Zod error or tool payload.
// The SDK remains responsible for protocol validation and dispatch.
export function callIssue(
  message: object,
  schemas: ReadonlyMap<string, ZodType>,
): CallIssue | undefined {
  const { method, params, id } = message as {
    method?: unknown;
    params?: { name?: unknown; arguments?: unknown };
    id?: unknown;
  };
  if (method !== "tools/call" || typeof params?.name !== "string") return;
  if (id == null) return "missingId";
  const schema = schemas.get(params.name);
  if (!schema) return "toolDisabled";
  const args = params.arguments;
  if (args === undefined) return schema.safeParse({}).success ? undefined : "missingArgument";
  if (!args || typeof args !== "object" || Array.isArray(args)) return "invalidArguments";
  const result = schema.safeParse(args);
  if (result.success) return;
  const first = result.error.issues[0];
  if (first?.path.length === 1 && !Object.hasOwn(args, first.path[0]!)) return "missingArgument";
  if (
    first?.code === "invalid_value" ||
    first?.code === "too_small" ||
    first?.code === "too_big" ||
    first?.code === "invalid_format"
  )
    return "unsupportedValue";
  return "invalidArguments";
}
