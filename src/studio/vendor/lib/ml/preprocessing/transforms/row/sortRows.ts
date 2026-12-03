import type { Transform, DataFrame, TransformResult, CellValue, SortKey } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns: SortKey[]; }
type State = object;

function compareValues(a: CellValue, b: CellValue): number {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

/** The place of a value in a custom order, or Infinity when it is not in the list. */
function rankIn(order: readonly string[] | undefined, value: CellValue): number {
  if (!order || order.length === 0 || value == null) return Infinity;
  const at = order.findIndex((o) => o.trim().toLowerCase() === String(value).trim().toLowerCase());
  return at < 0 ? Infinity : at;
}

const sortRows: Transform<Params, State> = {
  id: "sort-rows",
  name: "Sort Rows",
  category: "row",
  priority: 6,
  description: "Sort rows by one or more columns.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "sortKeys", label: "Sort by", default: [], required: true },
    },
    required: ["columns"],
  },

  validateParams(params: Params): string | null {
    if (!params.columns?.length) return "Add at least one sort key.";
    return null;
  },

  fit(): State {
    return {};
  },

  transform(df: DataFrame, params: Params): TransformResult {
    const keys = params.columns ?? [];
    const colByName = new Map(df.columns.map((c) => [c.name, c]));
    const indices = Array.from({ length: df.rowCount }, (_, i) => i);
    indices.sort((ia, ib) => {
      for (const key of keys) {
        const col = colByName.get(key.column);
        if (!col) continue;
        const a = col.values[ia];
        const b = col.values[ib];
        // A value in the custom order goes before one that is not; two values in it go by their place in it.
        let cmp = 0;
        if (key.order && key.order.length > 0 && a != null && b != null) {
          const ra = rankIn(key.order, a);
          const rb = rankIn(key.order, b);
          if (ra !== rb) cmp = ra === Infinity ? 1 : rb === Infinity ? -1 : ra - rb;
        }
        if (cmp === 0) cmp = compareValues(a, b);
        if (cmp !== 0) return key.direction === "desc" ? -cmp : cmp;
      }
      return 0;
    });
    const columns = df.columns.map((c) => ({ ...c, values: indices.map((i) => c.values[i]) }));
    return { df: { ...df, columns }, diagnostics: [`Sorted by ${keys.map((k) => k.column).join(", ")}`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(sortRows);
export { sortRows };
