// What changed between two versions of a table: the rows only the newer one has (added), the rows only the older one has (removed), and the rows of both whose values differ (changed),
// each changed row with the columns that differ and the value before and after. Rows are matched by a key. The first table is the older one and the second the newer, unless
// the setting says the other way round.

import type { CellValue, Column, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

type Params = Record<string, unknown>;
interface State {
  other: { columns: Column[]; rowCount: number };
}

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);
const same = (a: CellValue | undefined, b: CellValue | undefined): boolean => {
  const empty = (v: CellValue | undefined) => v === null || v === undefined || v === "";
  if (empty(a) || empty(b)) return empty(a) && empty(b);
  if (typeof a === "number" && typeof b === "number") return a === b;
  return String(a) === String(b) || (!Number.isNaN(Number(a)) && !Number.isNaN(Number(b)) && Number(a) === Number(b));
};

export const compareTables: Transform<Params, State> = {
  id: "compare-tables",
  name: "Compare two tables",
  category: "combine",
  priority: 9,
  description: "Show what changed between two tables: the rows added, the rows removed, and the rows whose values changed, with the columns that differ and the values before and after. Rows are matched by a key.",
  workerRequired: false,
  trainingOnly: false,
  multiInput: true,
  paramsSchema: {
    properties: {
      keyColumns: { type: "multiselect", label: "Key (columns that say two rows are the same row)", default: [], columnRole: "input", required: true },
      compareColumns: { type: "multiselect", label: "Columns to compare (empty = every column both tables have)", default: [], columnRole: "input" },
      secondIsNewer: { type: "boolean", label: "The second table is the newer one", default: true, description: "A row only in the newer table is added; a row only in the older one is removed." },
      show: {
        type: "select",
        label: "Show",
        enum: ["differences", "all"],
        options: [{ value: "differences", label: "Only the rows that differ" }, { value: "all", label: "Every row, with the ones that did not change" }],
        default: "differences",
      },
    },
    required: ["keyColumns"],
  },
  validateParams: (p: { keyColumns?: unknown }) => (names(p.keyColumns).length === 0 ? "Choose the key: the columns that say two rows are the same row." : null),

  // Not invoked at runtime: multiInput routes execution through fitMulti / transformMulti.
  fit(): State {
    return { other: { columns: [], rowCount: 0 } };
  },
  transform(df: DataFrame): TransformResult {
    return { df, diagnostics: ["skipped, multiInput transform, use fitMulti/transformMulti"] };
  },
  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
  fitMulti(inputs: DataFrame[]): State {
    const other = inputs[1] ?? { columns: [], rowCount: 0 };
    return { other: { columns: other.columns, rowCount: other.rowCount } };
  },
  fitTransformMulti(inputs: DataFrame[], params: Params) {
    const state = this.fitMulti!(inputs, params);
    return { result: this.transformMulti!(inputs, params, state), state };
  },

  transformMulti(inputs: DataFrame[], params: Params, state: State): TransformResult {
    const first = inputs[0];
    const second: DataFrame = { columns: state.other.columns, rowCount: state.other.rowCount };
    const [older, newer] = params.secondIsNewer === false ? [second, first] : [first, second];
    const keys = names(params.keyColumns);
    const missing = keys.find((k) => !older.columns.some((c) => c.name === k) || !newer.columns.some((c) => c.name === k));
    if (missing) return { df: first, diagnostics: [`The key column "${missing}" is not in both tables`], assertionPassed: false };
    const common = older.columns.map((c) => c.name).filter((n) => newer.columns.some((c) => c.name === n) && !keys.includes(n));
    const wanted = names(params.compareColumns);
    const compared = wanted.length ? common.filter((n) => wanted.includes(n)) : common;
    const colOf = (df: DataFrame, name: string) => df.columns.find((c) => c.name === name)!;
    const keyOf = (df: DataFrame, row: number) => JSON.stringify(keys.map((k) => colOf(df, k).values[row] ?? null));
    const index = (df: DataFrame) => {
      const map = new Map<string, number>();
      let repeated = 0;
      for (let i = 0; i < df.rowCount; i++) {
        const k = keyOf(df, i);
        if (map.has(k)) repeated++;
        else map.set(k, i);
      }
      return { map, repeated };
    };
    const olderIndex = index(older);
    const newerIndex = index(newer);
    type Out = { keySource: DataFrame; keyRow: number; change: string; changed: string[]; oldRow: number | null; newRow: number | null };
    const out: Out[] = [];
    for (const [k, newRow] of newerIndex.map) {
      const oldRow = olderIndex.map.get(k);
      if (oldRow === undefined) {
        out.push({ keySource: newer, keyRow: newRow, change: "added", changed: [], oldRow: null, newRow });
        continue;
      }
      const changed = compared.filter((n) => !same(colOf(older, n).values[oldRow], colOf(newer, n).values[newRow]));
      out.push({ keySource: newer, keyRow: newRow, change: changed.length ? "changed" : "unchanged", changed, oldRow, newRow });
    }
    for (const [k, oldRow] of olderIndex.map) if (!newerIndex.map.has(k)) out.push({ keySource: older, keyRow: oldRow, change: "removed", changed: [], oldRow, newRow: null });
    const shown = params.show === "all" ? out : out.filter((o) => o.change !== "unchanged");
    const columns: Column[] = [
      ...keys.map((k) => ({ name: k, type: colOf(first, k).type, values: shown.map((o) => colOf(o.keySource, k).values[o.keyRow] ?? null) })),
      { name: "change", type: "string" as const, values: shown.map((o) => o.change) },
      { name: "changed columns", type: "string" as const, values: shown.map((o) => (o.changed.length ? o.changed.join(", ") : null)) },
    ];
    for (const n of compared) {
      const type = colOf(newer, n).type;
      columns.push({ name: `${n} (before)`, type, values: shown.map((o) => (o.oldRow === null ? null : (colOf(older, n).values[o.oldRow] ?? null))) });
      columns.push({ name: `${n} (after)`, type, values: shown.map((o) => (o.newRow === null ? null : (colOf(newer, n).values[o.newRow] ?? null))) });
    }
    const count = (change: string) => out.filter((o) => o.change === change).length;
    const diagnostics = [`${count("added")} added, ${count("removed")} removed, ${count("changed")} changed, ${count("unchanged")} unchanged`];
    const repeated = olderIndex.repeated + newerIndex.repeated;
    if (repeated > 0) diagnostics.push(`${repeated} row${repeated === 1 ? "" : "s"} repeat${repeated === 1 ? "s" : ""} a key already seen and ${repeated === 1 ? "was" : "were"} left out: the key does not identify one row`);
    return { df: { columns, rowCount: shown.length }, diagnostics };
  },

  describeFit: () => "Compares the table with the second one by key",
};

registerTransform(compareTables);
