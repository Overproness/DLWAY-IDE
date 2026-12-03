import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { assignRowSplit, type SplitMode } from "../../../../dataHub/transform/rowSplit";

interface Params {
  mode: SplitMode;
  trainPercent: number;
  valPercent: number;
  testPercent: number;
  seed: number;
  /** Stratified: the column to balance. Grouped: the column that says which rows belong together. By time: the date column. */
  column?: string;
  /** Grouped, instead of a column: copies of a row (the same value in every one of these columns) stay together. */
  identicalOn?: string[];
  /** A column that identifies each row (an id), so a row keeps its part whatever its position. */
  keyColumn?: string;
  lockTest?: boolean;
}

type State = Record<string, never>;

const SPLIT_COLUMN = "split";

const rowSplit: Transform<Params, State> = {
  id: "row-split",
  name: "Split rows into train, validation and test",
  category: "mlprep",
  priority: 9,
  description: "Adds a split column (train, val, test). Random, stratified by a column, grouped so related rows stay together, or by time. The same seed always gives the same split.",
  workerRequired: false,
  trainingOnly: true,
  // Made by Data Hub's Splits screen, which shows the result before it is saved. Not in any palette; a recipe that holds it runs it by id.
  surfaces: [],
  paramsSchema: {
    properties: {
      mode: {
        type: "select",
        label: "How to split",
        enum: ["random", "stratified", "grouped", "time"],
        options: [
          { value: "random", label: "Random", hint: "Shuffle the rows and deal them out" },
          { value: "stratified", label: "Stratified", hint: "Keep the same mix of a column in every part" },
          { value: "grouped", label: "Grouped", hint: "Keep the rows of one customer (or other group) in the same part" },
          { value: "time", label: "By time", hint: "Oldest rows train, newest rows test" },
        ],
        default: "random",
      },
      trainPercent: { type: "number", label: "Train %", minimum: 1, maximum: 100, default: 70 },
      valPercent: { type: "number", label: "Validation %", minimum: 0, maximum: 99, default: 15 },
      testPercent: { type: "number", label: "Test %", minimum: 0, maximum: 99, default: 15 },
      seed: { type: "number", label: "Seed", default: 42 },
      column: { type: "string", label: "Column", description: "The column to balance, group by, or order by." },
      identicalOn: { type: "multiselect", label: "Keep copies together (columns that make a copy)", default: [], columnRole: "input", advanced: true },
      keyColumn: { type: "string", label: "Row id column", description: "A column that is different on every row. Without one, the row's position is used.", advanced: true },
      lockTest: { type: "boolean", label: "Keep the rows already in test", default: false, advanced: true },
    },
    required: ["mode"],
  },

  fit(): State {
    return {};
  },

  transform(df: DataFrame, params: Params): TransformResult {
    const find = (name?: string) => (name ? df.columns.find((c) => c.name === name) : undefined);
    const column = find(params.column);
    const key = find(params.keyColumn);
    const existing = find(SPLIT_COLUMN);
    const mode = params.mode ?? "random";
    const identical = mode === "grouped" ? (params.identicalOn ?? []).map(find).filter((c): c is NonNullable<typeof c> => !!c) : [];
    if (mode !== "random" && !column && !identical.length) throw new Error(`Choose the column to ${mode === "stratified" ? "balance" : mode === "grouped" ? "group by" : "order by"}.`);
    const result = assignRowSplit(
      {
        rowCount: df.rowCount,
        key: (i) => (key ? String(key.values[i] ?? i) : String(i)),
        value: identical.length ? (i) => JSON.stringify(identical.map((c) => c.values[i] ?? null)) : column ? (i) => column.values[i] : undefined,
        existing: existing ? (i) => existing.values[i] : undefined,
      },
      {
        mode,
        train: (params.trainPercent ?? 70) / 100,
        val: (params.valPercent ?? 15) / 100,
        test: (params.testPercent ?? 15) / 100,
        seed: params.seed ?? 42,
        column: params.column,
        identicalOn: params.identicalOn,
        keyColumn: params.keyColumn,
        lockTest: !!params.lockTest,
      },
    );
    const without = df.columns.filter((c) => c.name !== SPLIT_COLUMN);
    const counts = { train: 0, val: 0, test: 0 };
    for (const p of result.parts) counts[p]++;
    return {
      df: { ...df, columns: [...without, { name: SPLIT_COLUMN, type: "string", values: result.parts }] },
      diagnostics: [`Split: train=${counts.train}, val=${counts.val}, test=${counts.test}`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(rowSplit);
export { rowSplit };
