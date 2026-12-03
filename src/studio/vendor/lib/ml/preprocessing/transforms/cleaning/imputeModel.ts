// Fill empty cells with a prediction from the other columns of the same row, not one number for the whole column.
//   Nearest rows (kNN): the empty cell takes the average (or the commonest value, for text) of the same cell in the k rows most like this one. Rows are compared on the other
//   columns by Gower's distance: a number column by how far apart the values are against the column's range, a text column by whether they are equal; a column that is empty in
//   either row is skipped. It works for numbers and for text.
//   Regression: a straight-line model of the number from the other number columns, fitted on the rows that have it.
// The step fits and applies on the same table, so it is stateless like the other Data Hub tools; the model is not kept for new data (Impute in PrepFlow does that).

import type { CellValue, Column, DataFrame, TransformResult } from "../../types";
import { statelessTool } from "../wrangle/wrangleTools";

type Params = Record<string, unknown>;

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);
const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const isEmpty = (v: CellValue | undefined): boolean => v === null || v === undefined || (typeof v === "string" && v.trim() === "");
const isNumeric = (c: Column): boolean => c.type === "float64" || c.type === "int64";

/** Solves A x = b by Gaussian elimination with partial pivoting; null when A is singular. */
export function solveLinear(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    if (Math.abs(m[pivot][col]) < 1e-12) return null;
    [m[col], m[pivot]] = [m[pivot], m[col]];
    for (let r = col + 1; r < n; r++) {
      const f = m[r][col] / m[col][col];
      for (let k = col; k <= n; k++) m[r][k] -= f * m[col][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = m[i][n];
    for (let k = i + 1; k < n; k++) s -= m[i][k] * x[k];
    x[i] = s / m[i][i];
  }
  return x;
}

/** Least-squares coefficients [intercept, b1, b2, …] for y on the columns of x, with a hair of ridge on the slopes so a column that repeats another does not stop the fit. */
export function fitLinear(x: number[][], y: number[]): { coefficients: number[]; r2: number } | null {
  const p = (x[0]?.length ?? 0) + 1;
  const xtx = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const xty = new Array<number>(p).fill(0);
  x.forEach((row, i) => {
    const r = [1, ...row];
    for (let a = 0; a < p; a++) {
      xty[a] += r[a] * y[i];
      for (let b = 0; b < p; b++) xtx[a][b] += r[a] * r[b];
    }
  });
  for (let a = 1; a < p; a++) xtx[a][a] += 1e-9 * (xtx[a][a] || 1);
  const coefficients = solveLinear(xtx, xty);
  if (!coefficients) return null;
  const mean = y.reduce((s, v) => s + v, 0) / y.length;
  let ssRes = 0;
  let ssTot = 0;
  x.forEach((row, i) => {
    const pred = coefficients[0] + row.reduce((s, v, k) => s + v * coefficients[k + 1], 0);
    ssRes += (y[i] - pred) ** 2;
    ssTot += (y[i] - mean) ** 2;
  });
  return { coefficients, r2: ssTot === 0 ? 1 : 1 - ssRes / ssTot };
}

export const imputeModel = statelessTool({
  id: "impute-model",
  name: "Fill empty cells from the other columns",
  category: "cleaning",
  description: "Fill empty cells with a prediction from the other columns of the same row: the average of the nearest rows (kNN, numbers or text), or a straight-line model of the number from the other number columns.",
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns to fill (empty = every column that has empty cells)", default: [], columnRole: "input" },
      method: {
        type: "select",
        label: "Predict from",
        enum: ["knn", "regression"],
        options: [
          { value: "knn", label: "The nearest rows (kNN)", hint: "Works for numbers and for text" },
          { value: "regression", label: "A straight-line model", hint: "Numbers only, from the other number columns" },
        ],
        default: "knn",
      },
      neighbors: { type: "number", label: "How many nearest rows", minimum: 1, maximum: 50, default: 5, visibleWhen: { field: "method", in: ["knn"] } },
      predictors: { type: "multiselect", label: "Use these columns to find them (empty = all the others)", default: [], columnRole: "input", advanced: true },
    },
    required: [],
  },
  validateParams: (p: { method?: unknown; neighbors?: unknown }) => (p.method === "knn" && num(p.neighbors, 5) < 1 ? "Use at least one neighbour." : null),
  transform: (df: DataFrame, p: Params): TransformResult => {
    const method = p.method === "regression" ? "regression" : "knn";
    const k = Math.max(1, Math.min(50, Math.floor(num(p.neighbors, 5))));
    const wanted = names(p.columns);
    const targets = df.columns.filter((c) => (wanted.length ? wanted.includes(c.name) : true) && c.values.some(isEmpty) && c.values.some((v) => !isEmpty(v)));
    if (targets.length === 0) return { df, diagnostics: ["No column to fill has both empty cells and values to learn from."] };
    const diagnostics: string[] = [];
    const out = df.columns.map((c) => ({ ...c, values: [...c.values] }));
    const outBy = new Map(out.map((c) => [c.name, c]));
    const allowed = names(p.predictors);

    for (const target of targets) {
      const result = outBy.get(target.name)!;
      const predictorColumns = df.columns.filter((c) => c.name !== target.name && (allowed.length ? allowed.includes(c.name) : true) && c.values.some((v) => !isEmpty(v)));
      const missingRows = target.values.map((v, i) => (isEmpty(v) ? i : -1)).filter((i) => i >= 0);
      const donors = target.values.map((v, i) => (isEmpty(v) ? -1 : i)).filter((i) => i >= 0);
      if (method === "regression") {
        if (!isNumeric(target)) {
          diagnostics.push(`${target.name}: a straight-line model needs a number column; use the nearest rows for text.`);
          continue;
        }
        const numeric = predictorColumns.filter(isNumeric);
        if (numeric.length === 0) {
          diagnostics.push(`${target.name}: there is no other number column to predict it from.`);
          continue;
        }
        const means = numeric.map((c) => {
          const present = c.values.filter((v): v is number => typeof v === "number");
          return present.reduce((s, v) => s + v, 0) / present.length;
        });
        const row = (i: number) => numeric.map((c, j) => (typeof c.values[i] === "number" ? (c.values[i] as number) : means[j]));
        const fit = fitLinear(donors.map(row), donors.map((i) => target.values[i] as number));
        if (!fit) {
          diagnostics.push(`${target.name}: the other columns cannot give a model (too few rows, or they repeat each other).`);
          continue;
        }
        for (const i of missingRows) {
          const predicted = fit.coefficients[0] + row(i).reduce((s, v, j) => s + v * fit.coefficients[j + 1], 0);
          result.values[i] = target.type === "int64" ? Math.round(predicted) : predicted;
        }
        diagnostics.push(`${target.name}: filled ${missingRows.length} from ${numeric.map((c) => c.name).join(", ")} (R² ${fit.r2.toFixed(3)} on ${donors.length} rows)`);
        continue;
      }
      // Nearest rows. Donors are capped so a very large table does not make this slow; the ones used are spread evenly through it.
      const cap = 4000;
      const pool = donors.length > cap ? Array.from({ length: cap }, (_, n) => donors[Math.floor((n * donors.length) / cap)]) : donors;
      const ranges = predictorColumns.map((c) => {
        if (!isNumeric(c)) return 0;
        let lo = Infinity;
        let hi = -Infinity;
        for (const v of c.values) if (typeof v === "number") (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
        return hi - lo;
      });
      const gower = (a: number, b: number): number => {
        let sum = 0;
        let used = 0;
        predictorColumns.forEach((c, j) => {
          const x = c.values[a];
          const y = c.values[b];
          if (isEmpty(x) || isEmpty(y)) return;
          used++;
          if (isNumeric(c) && typeof x === "number" && typeof y === "number") sum += ranges[j] === 0 ? 0 : Math.abs(x - y) / ranges[j];
          else sum += String(x) === String(y) ? 0 : 1;
        });
        return used === 0 ? Infinity : sum / used;
      };
      const numericTarget = isNumeric(target);
      for (const i of missingRows) {
        const near = pool.map((d) => ({ d, dist: gower(i, d) })).filter((x) => Number.isFinite(x.dist)).sort((x, y) => x.dist - y.dist || x.d - y.d).slice(0, k);
        if (near.length === 0) continue; // nothing to compare this row with: it stays empty
        if (numericTarget) {
          const mean = near.reduce((s, x) => s + (target.values[x.d] as number), 0) / near.length;
          result.values[i] = target.type === "int64" ? Math.round(mean) : mean;
        } else {
          const tally = new Map<string, { value: CellValue; n: number }>();
          for (const x of near) {
            const v = target.values[x.d];
            const entry = tally.get(String(v)) ?? { value: v, n: 0 };
            entry.n++;
            tally.set(String(v), entry);
          }
          result.values[i] = [...tally.values()].sort((a, b) => b.n - a.n)[0].value;
        }
      }
      const left = result.values.filter(isEmpty).length;
      diagnostics.push(`${target.name}: filled ${missingRows.length - left} from the ${k} nearest rows${left ? `, ${left} left empty (no other column to compare on)` : ""}`);
    }
    return { df: { ...df, columns: out }, diagnostics };
  },
});
