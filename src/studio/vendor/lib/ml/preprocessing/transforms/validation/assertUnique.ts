import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; compoundKey: boolean; }
interface State { columns: string[]; compoundKey: boolean; }

const assertUnique: Transform<Params, State> = {
  id: "assert-unique",
  name: "Assert Unique Values",
  category: "validation",
  priority: 10,
  description: "Check that each chosen column (or, with the combined key, the combination of them) has no value twice. Empty cells are not counted as repeats, as in a database unique key.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns to check (empty = all)", default: [], columnRole: "input" },
      compoundKey: { type: "boolean", label: "Check uniqueness of combined key tuple", default: false },
    },
  },

  fit(df: DataFrame, params: Params): State {
    const cols = params.columns?.length ? params.columns : df.columns.map(c => c.name);
    return { columns: cols, compoundKey: params.compoundKey ?? false };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const diagnostics: string[] = [];
    let passed = true;
    // The rows that repeat a value (or key) an earlier row has, counted once each.
    const breaking = new Set<number>();

    const missing = state.columns.filter((c) => !df.columns.some((col) => col.name === c));
    for (const name of missing) {
      diagnostics.push(`FAIL: column "${name}" is not in the table, so it cannot be checked`);
      passed = false;
    }
    const present = state.columns.filter((c) => !missing.includes(c));
    const blank = (v: unknown) => v === null || v === undefined || v === "";

    if (state.compoundKey) {
      if (present.length > 0) {
        const cols = present.map((c) => df.columns.find((col) => col.name === c)!);
        const seen = new Set<string>();
        let dups = 0;
        for (let i = 0; i < df.rowCount; i++) {
          const parts = cols.map((col) => col.values[i] ?? null);
          // A row with an empty part is not a repeat of anything (nothing is known to match).
          if (parts.some(blank)) continue;
          const key = JSON.stringify(parts);
          if (seen.has(key)) { dups++; breaking.add(i); }
          else seen.add(key);
        }
        if (dups > 0) { diagnostics.push(`FAIL: ${dups} repeated key${dups === 1 ? "" : "s"} across [${present.join(", ")}]`); passed = false; }
        else diagnostics.push(`PASS: the combination of [${present.join(", ")}] never repeats`);
      }
    } else {
      for (const colName of present) {
        const col = df.columns.find(c => c.name === colName)!;
        const seen = new Set<unknown>();
        let dups = 0;
        col.values.forEach((v, row) => {
          if (blank(v)) return;
          if (seen.has(v)) { dups++; breaking.add(row); }
          else seen.add(v);
        });
        if (dups > 0) { diagnostics.push(`FAIL: "${colName}" has ${dups} repeated value${dups === 1 ? "" : "s"}`); passed = false; }
        else diagnostics.push(`PASS: "${colName}" has no value twice`);
      }
    }

    diagnostics.push(`${breaking.size.toLocaleString()} row${breaking.size === 1 ? "" : "s"} break${breaking.size === 1 ? "s" : ""} this rule now.`);
    return { df, diagnostics, assertionPassed: passed };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(assertUnique);
export { assertUnique };
