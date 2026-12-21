import { scanContributionContent } from "./content-scan";
import { scanMaliciousContent } from "./malicious-content";

/** Public copy is opt-in and never inferred from the paid object. */
export interface PublicPreview {
  readonly environment: string;
  readonly summary: string;
}

function plain(value: unknown, min: number, max: number): value is string {
  return (
    typeof value === "string" &&
    value.length >= min &&
    value.length <= max &&
    value.trim() === value &&
    /[\p{L}\p{N}]/u.test(value) &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>\x60[\]\\]|:\/\/|www\.|mailto:/iu.test(value)
  );
}

/** Catch accidental copies of paid prose. Human review still decides what is safe to publish. */
function copiesProse(value: unknown, copy: string): boolean {
  if (typeof value === "string") {
    const text = value.trim().replace(/\s+/g, " ").toLowerCase();
    return text.length >= 24 && (copy.includes(text) || (copy.length >= 24 && text.includes(copy)));
  }
  return (
    value !== null &&
    typeof value === "object" &&
    Object.values(value).some((item) => copiesProse(item, copy))
  );
}

/** Call only after family validation. Return a fresh allow-listed object or fail closed. */
export function parsePublicPreview(input: unknown, contribution: unknown): PublicPreview | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { environment, summary } = input as Record<string, unknown>;
  if (
    Object.keys(input).length !== 2 ||
    !Object.hasOwn(input, "environment") ||
    !Object.hasOwn(input, "summary") ||
    !plain(environment, 2, 80) ||
    !plain(summary, 24, 240)
  )
    return null;
  const preview = { environment, summary };
  if (!scanContributionContent(preview).ok || !scanMaliciousContent(preview).ok) return null;
  for (const field of [environment, summary]) {
    if (copiesProse(contribution, field.replace(/\s+/g, " ").toLowerCase())) return null;
  }
  return preview;
}
