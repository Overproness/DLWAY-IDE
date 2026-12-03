// One record per real-world thing, built from all the rows that describe it: the golden record of master-data management. Rows are grouped by a key (exactly, or by
// near-equal text, optionally blocked so a big table is not compared pair by pair), and each field of the record is chosen by a rule: the newest e-mail, the longest
// name, the most common country, the first value that is not empty. Remove duplicates keeps one whole row; this builds a row from the best of each.

import type { CellValue, Column, DataFrame } from "../../types";
import { statelessTool as stateless } from "../wrangle/wrangleTools";
import { compareCells, groupDuplicates, isFilled } from "./duplicateGroups";

export const SURVIVORSHIP_RULES = ["first-non-empty", "last-non-empty", "first", "last", "longest", "shortest", "most-common", "newest", "oldest", "max", "min", "sum"] as const;
export type SurvivorshipRule = (typeof SURVIVORSHIP_RULES)[number];

const RULE_LABELS: Record<SurvivorshipRule, string> = {
  "first-non-empty": "The first value that is filled in",
  "last-non-empty": "The last value that is filled in",
  first: "The first row's value",
  last: "The last row's value",
  longest: "The longest text",
  shortest: "The shortest text",
  "most-common": "The most common value",
  newest: "From the newest row",
  oldest: "From the oldest row",
  max: "The largest",
  min: "The smallest",
  sum: "The total",
};

const oneColumn = (value: unknown): string => (Array.isArray(value) ? (typeof value[0] === "string" ? value[0] : "") : typeof value === "string" ? value : "");
const asRules = (raw: unknown): Record<string, string> => {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, v]) => typeof v === "string") as [string, string][]) : {};
};

/** The value a rule picks from the rows of one group. `rows` are the group's row numbers in table order; `newest` is the row the order column ranks highest. */
export function surviveValue(column: Column, rows: readonly number[], rule: string, orderColumn?: Column): CellValue {
  const values = rows.map((i) => column.values[i] ?? null);
  const filled = values.filter(isFilled);
  switch (rule) {
    case "first":
      return values[0] ?? null;
    case "last":
      return values[values.length - 1] ?? null;
    case "last-non-empty":
      return filled.length ? filled[filled.length - 1] : null;
    case "longest":
      return filled.length ? filled.reduce((best, v) => (String(v).length > String(best).length ? v : best)) : null;
    case "shortest":
      return filled.length ? filled.reduce((best, v) => (String(v).length < String(best).length ? v : best)) : null;
    case "most-common": {
      const counts = new Map<string, { value: CellValue; n: number }>();
      for (const v of filled) {
        const entry = counts.get(String(v)) ?? { value: v, n: 0 };
        entry.n++;
        counts.set(String(v), entry);
      }
      let best: { value: CellValue; n: number } | null = null;
      for (const entry of counts.values()) if (!best || entry.n > best.n) best = entry;
      return best ? best.value : null;
    }
    case "newest":
    case "oldest": {
      if (!orderColumn) return filled[0] ?? null;
      let pick = -1;
      for (const i of rows) {
        if (!isFilled(column.values[i] ?? null)) continue; // the newest row that has this field
        if (pick < 0) pick = i;
        else {
          const c = compareCells(orderColumn.values[i] ?? null, orderColumn.values[pick] ?? null);
          if (rule === "newest" ? c > 0 : c < 0) pick = i;
        }
      }
      return pick < 0 ? null : (column.values[pick] ?? null);
    }
    case "max":
      return filled.length ? filled.reduce((best, v) => (compareCells(v, best) > 0 ? v : best)) : null;
    case "min":
      return filled.length ? filled.reduce((best, v) => (compareCells(v, best) < 0 ? v : best)) : null;
    case "sum": {
      const nums = filled.filter((v): v is number => typeof v === "number");
      return nums.length ? nums.reduce((s, v) => s + v, 0) : null;
    }
    case "first-non-empty":
    default:
      return filled.length ? filled[0] : null;
  }
}

export const mergeDuplicates = stateless({
  id: "merge-duplicates",
  name: "Merge duplicates into one record",
  category: "cleaning",
  description: "Group rows that describe the same thing (the same key, or near-identical text) and build one record from each group, choosing every field by a rule: the newest, the longest, the most common, the first that is filled in.",
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Rows are the same when these columns match", default: [], columnRole: "input", required: true },
      fuzzy: { type: "boolean", label: "Also treat near-identical text as the same", default: false },
      fuzzyThreshold: { type: "number", label: "How many characters may differ", minimum: 1, maximum: 10, default: 2, visibleWhen: { field: "fuzzy", in: [true] } },
      blockColumn: { type: "columns", label: "Only compare rows that share the start of this column", default: "", columnRole: "input", minColumns: 0, maxColumns: 1, advanced: true, visibleWhen: { field: "fuzzy", in: [true] } },
      blockLength: { type: "number", label: "Characters of that column that must match", minimum: 0, maximum: 20, default: 3, advanced: true, visibleWhen: { field: "fuzzy", in: [true] } },
      defaultRule: {
        type: "select",
        label: "Every other field is",
        enum: [...SURVIVORSHIP_RULES],
        options: SURVIVORSHIP_RULES.map((rule) => ({ value: rule, label: RULE_LABELS[rule] })),
        default: "first-non-empty",
      },
      orderColumn: { type: "columns", label: "Column that says which row is newest", default: "", columnRole: "input", minColumns: 0, maxColumns: 1, description: "A date or a version number, for the rules that use the newest or oldest row." },
      rules: { type: "columnPairs", label: "A different rule for some fields", default: {}, options: SURVIVORSHIP_RULES.map((rule) => ({ value: rule, label: RULE_LABELS[rule] })), advanced: true },
      countColumn: { type: "string", label: "Name of a column that counts the rows merged", default: "", allowNewColumn: true, description: "Leave empty for none." },
    },
    required: ["columns"],
  },
  validateParams: (p: { columns?: unknown; rules?: unknown; defaultRule?: unknown }) => {
    if (!Array.isArray(p.columns) || p.columns.length === 0) return "Choose the columns that say two rows are the same record.";
    const bad = Object.values(asRules(p.rules)).find((r) => !(SURVIVORSHIP_RULES as readonly string[]).includes(r));
    if (bad) return `"${bad}" is not a rule for choosing a field.`;
    if (p.defaultRule && !(SURVIVORSHIP_RULES as readonly string[]).includes(String(p.defaultRule))) return `"${String(p.defaultRule)}" is not a rule for choosing a field.`;
    return null;
  },
  transform: (df, p): { df: DataFrame; diagnostics: string[] } => {
    const keyColumns = (Array.isArray(p.columns) ? (p.columns as string[]) : []).filter((n) => df.columns.some((c) => c.name === n));
    const grouping = groupDuplicates(df, keyColumns, { fuzzy: !!p.fuzzy, threshold: typeof p.fuzzyThreshold === "number" ? p.fuzzyThreshold : 2, blockColumn: oneColumn(p.blockColumn), blockLength: typeof p.blockLength === "number" ? p.blockLength : 3 });
    const members: number[][] = Array.from({ length: grouping.groupCount }, () => []);
    for (let i = 0; i < df.rowCount; i++) members[grouping.groupOf[i]].push(i);
    const orderColumn = df.columns.find((c) => c.name === oneColumn(p.orderColumn));
    const rules = asRules(p.rules);
    const defaultRule = typeof p.defaultRule === "string" ? p.defaultRule : "first-non-empty";
    const columns: Column[] = df.columns.map((c) => {
      // A column the rows are matched on keeps its first value unless it has a rule of its own (the matched names of a fuzzy match can differ: keep the longest).
      const rule = rules[c.name] ?? (keyColumns.includes(c.name) ? "first" : defaultRule);
      return { name: c.name, type: c.type, values: members.map((rows) => surviveValue(c, rows, rule, orderColumn)) };
    });
    const countName = typeof p.countColumn === "string" ? p.countColumn.trim() : "";
    if (countName) columns.push({ name: countName, type: "int64", values: members.map((rows) => rows.length) });
    const merged = df.rowCount - grouping.groupCount;
    const diagnostics = [`Merged ${df.rowCount} rows into ${grouping.groupCount} records (${merged} row${merged === 1 ? "" : "s"} folded into another)`];
    if (grouping.windowedBlocks > 0) diagnostics.push(`${grouping.windowedBlocks} block${grouping.windowedBlocks === 1 ? " was" : "s were"} too large to compare pair by pair: each value was compared with its neighbours in sorted order instead. Pairs that sort far apart can be missed; add a blocking column to narrow it.`);
    return { df: { ...df, columns, rowCount: grouping.groupCount }, diagnostics };
  },
});
