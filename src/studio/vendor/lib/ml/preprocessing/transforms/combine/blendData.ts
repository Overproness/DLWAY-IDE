// Data blending, the way Tableau does it: the first table is the primary one, a second table is linked to it on one or more fields, and what is brought over from the second is summarised at the level of the link — the second
// table's rows for a customer are summed (or counted, averaged…) and put on the customer's rows of the primary table. The primary table keeps every row and none is repeated, which a join of the two would do; a row with no
// partner in the second table gets empty cells.
import type { Transform, DataFrame, TransformResult, Aggregation, CellValue, Column, ColumnType } from "../../types";
import { registerTransform } from "../../registry";
import { computeAggregation } from "../aggregate/aggregateGroupBy";
import type { KeyPair } from "./join";

interface Params {
  keyPairs: KeyPair[];
  aggregations: Aggregation[];
}
type State = Record<string, never>;

/** How a value is compared across the two tables: a number and the same number as text are the same value; an empty cell matches nothing. */
const keyPart = (v: CellValue | undefined): string | null => (v === null || v === undefined || v === "" ? null : typeof v === "number" ? String(v) : String(v).trim());

function typeOf(values: CellValue[], fn: Aggregation["function"]): ColumnType {
  const present = values.filter((v) => v !== null);
  if (present.length > 0 && present.every((v) => typeof v === "number")) return /^count/.test(fn) || present.every((v) => Number.isInteger(v)) ? "int64" : "float64";
  if (present.length > 0 && present.every((v) => typeof v === "boolean")) return "boolean";
  return present.length === 0 ? "float64" : "string";
}

function blend(inputs: DataFrame[], params: Params): TransformResult {
  const [primary, secondary] = inputs;
  if (!secondary) throw new Error("Blend needs a second table: pick one above.");
  const pairs = (params.keyPairs ?? []).filter((k) => k.left && k.right);
  const left = pairs.map((k) => {
    const c = primary.columns.find((x) => x.name === k.left);
    if (!c) throw new Error(`The first table has no column "${k.left}".`);
    return c;
  });
  const right = pairs.map((k) => {
    const c = secondary.columns.find((x) => x.name === k.right);
    if (!c) throw new Error(`The second table has no column "${k.right}".`);
    return c;
  });
  const specs = (params.aggregations ?? []).filter((a) => a.column || a.function === "count_all");
  const sources = specs.map((a) => {
    if (a.function === "count_all" && !a.column) return null;
    const c = secondary.columns.find((x) => x.name === a.column);
    if (!c) throw new Error(`The second table has no column "${a.column}".`);
    return c;
  });
  // the second table's rows for each linking value
  const groups = new Map<string, number[]>();
  for (let i = 0; i < secondary.rowCount; i++) {
    const parts = right.map((c) => keyPart(c.values[i]));
    if (parts.some((p) => p === null)) continue;
    const key = parts.join("\u0001");
    const rows = groups.get(key);
    if (rows) rows.push(i);
    else groups.set(key, [i]);
  }
  const summaries = new Map<string, CellValue[]>();
  for (const [key, rows] of groups) {
    summaries.set(key, specs.map((a, s) => computeAggregation(rows.map((i) => (sources[s] ? sources[s]!.values[i] : 1) as CellValue), a.function, a.arg)));
  }
  const taken = new Set(primary.columns.map((c) => c.name));
  const names = specs.map((a) => {
    const base = a.outputName || `${a.function} of ${a.column}`;
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base} (${n})`;
    taken.add(name);
    return name;
  });
  const columns: CellValue[][] = specs.map(() => new Array<CellValue>(primary.rowCount).fill(null));
  let matched = 0;
  for (let i = 0; i < primary.rowCount; i++) {
    const parts = left.map((c) => keyPart(c.values[i]));
    const found = parts.some((p) => p === null) ? undefined : summaries.get(parts.join("\u0001"));
    if (!found) continue;
    matched++;
    columns.forEach((values, s) => (values[i] = found[s]));
  }
  const added: Column[] = names.map((name, s) => ({ name, type: typeOf(columns[s], specs[s].function), values: columns[s] }));
  return {
    df: { ...primary, columns: [...primary.columns, ...added] },
    diagnostics: [`Blended ${added.length} column${added.length === 1 ? "" : "s"} summarised from ${groups.size.toLocaleString()} linking value${groups.size === 1 ? "" : "s"} of the second table: ${matched.toLocaleString()} of ${primary.rowCount.toLocaleString()} rows have a partner${matched < primary.rowCount ? ", the others are left empty" : ""}`],
  };
}

const blendData: Transform<Params, State> = {
  id: "blend-data",
  name: "Blend Data",
  category: "structural",
  priority: 8,
  description: "Link a second table to this one on a field and bring over what it adds up to at that level: the second table's rows for each customer are summed, counted or averaged and put on that customer's rows. Every row of this table is kept once, whatever the second table holds.",
  workerRequired: false,
  trainingOnly: false,
  multiInput: true,
  paramsSchema: {
    properties: {
      keyPairs: { type: "keyPairs", label: "Link the tables on", required: true },
      aggregations: { type: "aggregations", label: "Bring over, summarised for each linking value (columns of the second table)", default: [], required: true, columnSource: "right" },
    },
    required: ["keyPairs", "aggregations"],
  },

  validateParams(params: Params): string | null {
    if (!params.keyPairs?.length) return "Pick the field that links the two tables.";
    if (params.keyPairs.some((k) => !k.left || !k.right)) return "Every link needs a column from each table.";
    if (!(params.aggregations ?? []).some((a) => a.column || a.function === "count_all")) return "Pick what to bring over from the second table.";
    return null;
  },

  // Not invoked at runtime: multiInput routes execution through fitMulti/transformMulti.
  fit(): State {
    return {} as State;
  },
  transform(df: DataFrame): TransformResult {
    return { df, diagnostics: ["skipped, multiInput transform, use fitMulti/transformMulti"] };
  },
  fitMulti(): State {
    return {} as State;
  },
  transformMulti(inputs: DataFrame[], params: Params): TransformResult {
    return blend(inputs, params);
  },
  fitTransformMulti(inputs: DataFrame[], params: Params) {
    return { result: blend(inputs, params), state: {} as State };
  },
  fitTransform(df: DataFrame) {
    return { result: this.transform(df, {} as Params, {} as State), state: {} as State };
  },
};

registerTransform(blendData);
export { blendData };
