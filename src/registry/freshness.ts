// Shared SQL for search, trust (including references) and operator reports.
// All expressions are fixed by the application. Only dates and IDs are bound.
export const DAY_MS = 86_400_000;
export const epochMs = (expr: string) =>
  `CAST(ROUND((julianday(${expr}) - 2440587.5) * ${DAY_MS}) AS INTEGER)`;

// The last action for this exact version wins, even when timestamps tie.
// Filtering to successful rows before LIMIT would resurrect withdrawn tests.
export const activeValidationAt = (v: "v" | "dv") =>
  `(SELECT CASE WHEN pv.action='validate' THEN pv.created_at END
      FROM platform_validations pv
     WHERE pv.contribution_id=${v}.contribution_id AND pv.version=${v}.version
     ORDER BY pv.validation_id DESC LIMIT 1)`;

// Never promote contributor-supplied testedAt or ordinary activity to a platform check.
// Knowledge retains the timestamp of its last fully matched source check.
export function reviewDueMs(v: "v" | "dv", p: "p" | "dp") {
  const checked = `CASE WHEN ${v}.family='execution' THEN ${activeValidationAt(v)}
                    ELSE ${p}.last_verified_at END`;
  return dueFromCheckMs(v, checked);
}

export function dueFromCheckMs(v: "v" | "dv", checked: string) {
  const asOf = epochMs(v + ".as_of");
  return `(MAX(${asOf}, COALESCE(${epochMs(checked)}, ${asOf}))
      + ${v}.review_interval_days * ${DAY_MS})`;
}
