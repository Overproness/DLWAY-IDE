// One row at a time. An explanation covers a sample of the rows (50, 200 or 1,000), but a person asks about THAT customer, who may not be in the sample. Such a row is explained on
// request, against the same background rows and base value as the sample, and shown beside the sample's rows.

import type { ExplainedRow, ShapExplanation, ShapPreset } from "./types";

/** An explanation with the rows explained on request added to its sample (a row explained twice keeps the newer). */
export function withExtraRows(explanation: ShapExplanation, extras: readonly ExplainedRow[]): ShapExplanation {
  if (extras.length === 0) return explanation;
  const taken = new Set(extras.map((r) => r.source).filter((s): s is number => s !== undefined));
  const sample = explanation.rows.filter((r) => r.source === undefined || !taken.has(r.source));
  return { ...explanation, rows: [...sample, ...extras].map((r, index) => ({ ...r, index })) };
}

/** The position in `explanation.rows` of the row at `source` (its place among the rows it was drawn from), or -1 when it was not explained. */
export function indexOfSource(explanation: Pick<ShapExplanation, "rows">, source: number): number {
  return explanation.rows.findIndex((r) => r.source === source);
}

/** Whether every row of the explanation records where it came from (an explanation saved by an older version does not). */
export function knowsItsRows(explanation: Pick<ShapExplanation, "rows">): boolean {
  return explanation.rows.length > 0 && explanation.rows.every((r) => r.source !== undefined);
}

/** The setting an explanation was made with, so a row asked for later is compared against the same background rows. */
export function presetOf(explanation: Pick<ShapExplanation, "settings">, fallback: ShapPreset): ShapPreset {
  const preset = explanation.settings.preset;
  return preset === "quick" || preset === "standard" || preset === "thorough" ? preset : fallback;
}
