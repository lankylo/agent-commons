type PilotMode = "off" | "read-only";

/** Unset and empty mean unrestricted. Unknown values fail closed. */
export function resolvePilotMode(value: unknown): PilotMode | undefined {
  if (value === undefined || value === "" || value === "off") return "off";
  if (value === "read-only") return "read-only";
  return undefined;
}
