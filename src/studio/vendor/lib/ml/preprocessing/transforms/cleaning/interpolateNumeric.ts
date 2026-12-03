import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  method: "linear" | "quadratic";
  columns?: string[];
  /** What happens to empty values before the first known one and after the last: "extrapolate" (the default) carries the line or curve on; "empty" leaves them empty. */
  edges?: "extrapolate" | "empty";
}
interface State { method: "linear" | "quadratic"; columns?: string[]; edges?: "extrapolate" | "empty"; }

/** Lagrange interpolation through 2 or 3 (index, value) points, evaluated at `at`. */
function lagrangeAt(points: [number, number][], at: number): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [xi, yi] = points[i];
    let term = yi;
    for (let j = 0; j < points.length; j++) {
      if (j === i) continue;
      const [xj] = points[j];
      term *= (at - xj) / (xi - xj);
    }
    sum += term;
  }
  return sum;
}

/** Indices of the `count` nearest non-null numeric entries to `at` (by row-index distance),
 *  sorted back into ascending index order so the interpolation formula sees them left-to-right. */
function nearestKnownIndices(values: (number | string | boolean | null)[], at: number, count: number): number[] {
  const known: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (typeof values[i] === "number") known.push(i);
  }
  known.sort((a, b) => Math.abs(a - at) - Math.abs(b - at));
  return known.slice(0, count).sort((a, b) => a - b);
}

function interpolateColumn(values: (number | string | boolean | null)[], method: "linear" | "quadratic", edges: "extrapolate" | "empty" = "extrapolate"): { values: (number | string | boolean | null)[]; filled: number } {
  const out = [...values];
  let filled = 0;
  const wantPoints = method === "quadratic" ? 3 : 2;
  const firstKnown = values.findIndex((v) => typeof v === "number");
  const lastKnown = values.reduce<number>((at, v, i) => (typeof v === "number" ? i : at), -1);
  for (let i = 0; i < out.length; i++) {
    if (out[i] != null) continue;
    if (edges === "empty" && (i < firstKnown || i > lastKnown)) continue; // before the first known value or after the last: left empty
    const neighborIdx = nearestKnownIndices(values, i, wantPoints);
    if (neighborIdx.length === 0) continue; // no known values at all — nothing to interpolate from
    if (neighborIdx.length === 1) {
      out[i] = values[neighborIdx[0]] as number;
      filled++;
      continue;
    }
    const points: [number, number][] = neighborIdx.map((idx) => [idx, values[idx] as number]);
    // Between two known values: the weighted sum over one division, which is exact where the line passes through whole numbers (10, ?, ?, 40 gives 20 and 30, not 29.999999999999996).
    if (points.length === 2) {
      const [[x0, y0], [x1, y1]] = points;
      out[i] = (y0 * (x1 - i) + y1 * (i - x0)) / (x1 - x0);
    } else out[i] = lagrangeAt(points, i);
    filled++;
  }
  return { values: out, filled };
}

const interpolateNumeric: Transform<Params, State> = {
  id: "interpolate-numeric",
  name: "Interpolation (Linear / Quadratic)",
  category: "cleaning",
  priority: 9,
  description: "Fill missing numeric values by fitting a line (2 nearest known points) or a quadratic curve (3 nearest known points) through the surrounding data, by row position.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      method: { type: "select", label: "Method", enum: ["linear", "quadratic"], default: "linear" },
      edges: {
        type: "select",
        label: "Empty values before the first and after the last known one",
        enum: ["extrapolate", "empty"],
        options: [{ value: "extrapolate", label: "Carry the line on", hint: "Filled from the nearest known values, past the ends (the default)" }, { value: "empty", label: "Leave them empty", hint: "Only gaps between two known values are filled" }],
        default: "extrapolate",
      },
      columns: { type: "multiselect", label: "Columns (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
    },
    required: ["method"],
  },

  fit(_df: DataFrame, params: Params): State {
    return { method: params.method, columns: params.columns, edges: params.edges === "empty" ? "empty" : "extrapolate" };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const targets = state.columns?.length ? new Set(state.columns) : null;
    let filledTotal = 0;
    const columns = df.columns.map((col) => {
      if (col.type !== "float64" && col.type !== "int64") return col;
      if (targets && !targets.has(col.name)) return col;
      const { values, filled } = interpolateColumn(col.values, state.method, state.edges);
      filledTotal += filled;
      return { ...col, values };
    });
    return { df: { ...df, columns }, diagnostics: [`Filled ${filledTotal} value(s) via ${state.method} interpolation`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(interpolateNumeric);
export { interpolateNumeric };
