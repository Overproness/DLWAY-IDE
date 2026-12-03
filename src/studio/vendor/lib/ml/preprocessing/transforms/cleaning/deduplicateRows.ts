import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { compareCells, groupDuplicates, isFilled } from "./duplicateGroups";

interface Params { columns?: string[]; keepFirst: boolean; fuzzy?: boolean; fuzzyThreshold?: number; keepBy?: "position" | "largest" | "smallest" | "most-filled"; orderColumn?: string | string[]; blockColumn?: string | string[]; blockLength?: number; }
type State = object;

/** A "columns" field holds one name as text (or a one-name list); the name, or "" for none. */
function oneColumn(value: unknown): string {
  if (Array.isArray(value)) return typeof value[0] === "string" ? value[0] : "";
  return typeof value === "string" ? value : "";
}

/** A value as the example line writes it: in quotes, cut when long, "(empty)" for nothing. */
function exampleValue(v: unknown): string {
  if (v === null || v === undefined || v === "") return "(empty)";
  const text = String(v);
  return `\u201c${text.length > 24 ? `${text.slice(0, 23)}\u2026` : text}\u201d`;
}

const deduplicateRows: Transform<Params, State> = {
  id: "deduplicate-rows",
  name: "Record Deduplication",
  category: "cleaning",
  priority: 10,
  description: "Remove duplicate rows based on selected columns, exact match, or fuzzy (near-duplicate) match.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns to check (empty = all)", default: [], columnRole: "input" },
      keepFirst: { type: "boolean", label: "Keep first occurrence", default: true, visibleWhen: { field: "keepBy", in: ["position"] } },
      keepBy: {
        type: "select",
        label: "Which row of each group to keep",
        enum: ["position", "largest", "smallest", "most-filled"],
        options: [
          { value: "position", label: "The first or last one", hint: "As the table is ordered" },
          { value: "largest", label: "The one with the largest value of a column", hint: "The latest date, the highest score" },
          { value: "smallest", label: "The one with the smallest value of a column", hint: "The earliest date, the lowest price" },
          { value: "most-filled", label: "The one with the most fields filled in", hint: "The most complete record" },
        ],
        default: "position",
      },
      orderColumn: { type: "columns", label: "Column that decides", default: "", columnRole: "input", minColumns: 0, maxColumns: 1, visibleWhen: { field: "keepBy", in: ["largest", "smallest"] } },
      fuzzy: { type: "boolean", label: "Also treat near-identical text as duplicates", default: false, description: "Rows whose chosen columns differ by only a few characters count as the same. Above 2,000 different values it falls back to exact matching, and the result says so." },
      fuzzyThreshold: { type: "number", label: "How many characters may differ", minimum: 1, maximum: 10, default: 2, visibleWhen: { field: "fuzzy", in: [true] } },
      blockColumn: { type: "columns", label: "Only compare rows that share the start of this column", default: "", columnRole: "input", minColumns: 0, maxColumns: 1, advanced: true, visibleWhen: { field: "fuzzy", in: [true] }, description: "Blocking: rows are compared only with rows whose value in this column starts the same way (a postcode, a surname's first letters), so a big table is not compared pair by pair." },
      blockLength: { type: "number", label: "Characters of that column that must match", minimum: 0, maximum: 20, default: 3, advanced: true, visibleWhen: { field: "fuzzy", in: [true] }, description: "0 means the whole value." },
    },
  },

  fit(_df: DataFrame, _params: Params): State { return {}; },

  validateParams(params: Params): string | null {
    const by = params.keepBy ?? "position";
    if ((by === "largest" || by === "smallest") && !oneColumn(params.orderColumn)) return "Pick the column that decides which row to keep.";
    return null;
  },

  transform(df: DataFrame, params: Params, _state: State): TransformResult {
    const keyColumns = params.columns?.length ? params.columns.filter((n) => df.columns.some((c) => c.name === n)) : [];
    const grouping = groupDuplicates(df, keyColumns, { fuzzy: !!params.fuzzy, threshold: params.fuzzyThreshold ?? 2, blockColumn: oneColumn(params.blockColumn), blockLength: params.blockLength ?? 3 });
    const { groupOf } = grouping;
    const by = params.keepBy ?? "position";
    const decider = by === "largest" || by === "smallest" ? df.columns.find((c) => c.name === oneColumn(params.orderColumn)) : undefined;
    const filled = by === "most-filled" ? Array.from({ length: df.rowCount }, (_, i) => df.columns.reduce((n, c) => n + (isFilled(c.values[i]) ? 1 : 0), 0)) : [];
    // The row that stays from each group, by the rule chosen; a tie keeps the earlier row.
    const survivor = new Array<number>(grouping.groupCount).fill(-1);
    for (let i = 0; i < df.rowCount; i++) {
      const g = groupOf[i];
      const current = survivor[g];
      if (current < 0) {
        survivor[g] = i;
        continue;
      }
      let better: boolean;
      if (by === "largest" && decider) better = compareCells(decider.values[i], decider.values[current]) > 0;
      else if (by === "smallest" && decider) better = isFilled(decider.values[i]) && (!isFilled(decider.values[current]) || compareCells(decider.values[i], decider.values[current]) < 0);
      else if (by === "most-filled") better = filled[i] > filled[current];
      else better = params.keepFirst === false;
      if (better) survivor[g] = i;
    }
    const mask: boolean[] = new Array(df.rowCount).fill(false);
    for (const i of survivor) if (i >= 0) mask[i] = true;
    const kept = mask.filter(Boolean).length;
    const columns = df.columns.map(c => ({ ...c, values: c.values.filter((_, i) => mask[i]) }));
    const diagnostics = [`Removed ${df.rowCount - kept} duplicate rows${params.fuzzy ? " (fuzzy)" : ""}`];
    // One real example, so the form says WHICH rows go: the first group that has a row removed, how many times it appears, and which one stays.
    const firstRemoved = mask.indexOf(false);
    if (firstRemoved >= 0) {
      const g = groupOf[firstRemoved];
      const members: number[] = [];
      for (let i = 0; i < df.rowCount; i++) if (groupOf[i] === g) members.push(i);
      const stays = survivor[g];
      const shown = (keyColumns.length ? keyColumns.map((n) => df.columns.find((c) => c.name === n)!) : df.columns).map((c) => exampleValue(c.values[stays ?? firstRemoved])).join(" \u00b7 ");
      const which = by === "largest" ? `the one with the largest ${oneColumn(params.orderColumn)}` : by === "smallest" ? `the one with the smallest ${oneColumn(params.orderColumn)}` : by === "most-filled" ? "the most complete" : params.keepFirst ? "the first" : "the last";
      diagnostics.push(`For example ${shown} appears ${members.length.toLocaleString()} times; ${which} is kept.`);
    }
    if (grouping.windowedBlocks > 0) diagnostics.push(`${grouping.windowedBlocks} block${grouping.windowedBlocks === 1 ? " was" : "s were"} too large to compare pair by pair: each value was compared with its neighbours in sorted order instead. Pairs that sort far apart can be missed; add a blocking column to narrow it.`);
    if (params.fuzzy && oneColumn(params.blockColumn)) diagnostics.push(`Compared ${grouping.comparisons.toLocaleString()} pairs of rows within blocks of ${oneColumn(params.blockColumn)}`);
    return { df: { ...df, columns, rowCount: kept }, diagnostics };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(deduplicateRows);
export { deduplicateRows };
