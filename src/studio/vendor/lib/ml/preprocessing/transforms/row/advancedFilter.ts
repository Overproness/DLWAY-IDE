// A filter written as a table of criteria, the way a spreadsheet's Advanced Filter reads one: each line is a group of conditions that must all hold (separated by ;), and a row is kept when it
// meets any line. A condition is a column, an operator (= <> > >= < <=) and a value, with * and ? as wildcards in text. It can also keep only the first of each set of identical rows, and keep
// only some of the columns — the filtered copy, as when the result is copied to another place.

import type { CellValue, Column, DataFrame, TransformResult } from "../../types";
import { parseCriteria } from "../../../../dataHub/series/criteria";
import { statelessTool } from "../wrangle/wrangleTools";

type Params = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);

export const advancedFilter = statelessTool({
  id: "advanced-filter",
  name: "Advanced filter",
  category: "row",
  description: "Keep the rows that meet a table of criteria: one line for each alternative, conditions on a line joined with ; (region = East; sales > 1000). Optionally keep only the first of identical rows and only some columns.",
  paramsSchema: {
    properties: {
      criteria: { type: "string", label: "Criteria (one alternative on each line)", default: "", required: true, description: "region = East; sales > 1000 — a row that meets this line or any other line is kept. = alone means empty, <> alone means not empty." },
      uniqueOnly: { type: "boolean", label: "Unique records only", default: false },
      keepColumns: { type: "multiselect", label: "Keep only these columns (empty: all)", default: [], columnRole: "input" },
    },
    required: ["criteria"],
  },
  validateParams: (p: { criteria?: unknown }) => (text(p.criteria).trim() === "" ? "Write at least one line of criteria, like region = East." : null),
  transform: (df: DataFrame, p: Params): TransformResult => {
    const { groups, errors } = parseCriteria(text(p.criteria), df.columns.map((c) => c.name));
    if (errors.length > 0) return { df, diagnostics: errors, assertionPassed: false };
    const byName = new Map(df.columns.map((c) => [c.name, c]));
    const keep: number[] = [];
    for (let r = 0; r < df.rowCount; r++) {
      if (groups.some((g) => g.conditions.every((c) => c.test(byName.get(c.column)!.values[r])))) keep.push(r);
    }
    let rows = keep;
    if (p.uniqueOnly) {
      const seen = new Set<string>();
      rows = keep.filter((r) => {
        const key = JSON.stringify(df.columns.map((c) => c.values[r]));
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    const wanted = names(p.keepColumns);
    const columns: Column[] = df.columns.filter((c) => wanted.length === 0 || wanted.includes(c.name)).map((c) => ({ ...c, values: rows.map((r): CellValue => c.values[r]) }));
    return { df: { ...df, columns, rowCount: rows.length }, diagnostics: [`Kept ${rows.length} of ${df.rowCount} rows${p.uniqueOnly ? " (unique)" : ""}`] };
  },
});
