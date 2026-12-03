// "Selection drives the ribbon": with a column selected in the grid, a tool that needs nothing else is applied at once (Remove duplicates, Trim, Sort), and any other tool opens with
// that column already filled in. With nothing selected the tool opens with its full form, as before. Pure, so the rules can be tested without a screen.

import type { Transform } from "../../ml/preprocessing/types";

/** Tools that, given the columns, have everything they need: the rest of their settings have a default nobody has to think about. */
export const INSTANT_ON_SELECTION: ReadonlySet<string> = new Set(["deduplicate-rows", "keep-duplicates", "trim-whitespace", "sort-rows", "drop-missing-rows", "duplicate-column"]);

export interface FilledFromSelection {
  params: Record<string, unknown>;
  /** True when the tool can be applied now, without opening its form. */
  instant: boolean;
  /** Whether a column was put into the settings at all. */
  filled: boolean;
}

/** The tool's settings with the selected columns put in the first setting that takes input columns. */
export function fillFromSelection(transform: Transform | undefined, params: Record<string, unknown>, selected: readonly string[]): FilledFromSelection {
  if (!transform || selected.length === 0) return { params, instant: false, filled: false };
  const next = { ...params };
  for (const [key, field] of Object.entries(transform.paramsSchema.properties)) {
    if (field.type === "sortKeys") {
      next[key] = selected.map((column) => ({ column, direction: "asc" }));
      return { params: next, instant: INSTANT_ON_SELECTION.has(transform.id), filled: true };
    }
    if (field.columnRole !== "input" && field.columnRole !== undefined) continue;
    if (field.type === "columns") {
      if (field.columnRole !== "input") continue;
      next[key] = selected[0];
      return { params: next, instant: INSTANT_ON_SELECTION.has(transform.id), filled: true };
    }
    if (field.type === "multiselect" && field.columnRole === "input") {
      next[key] = field.maxColumns ? selected.slice(0, field.maxColumns) : [...selected];
      return { params: next, instant: INSTANT_ON_SELECTION.has(transform.id), filled: true };
    }
  }
  return { params, instant: false, filled: false };
}
