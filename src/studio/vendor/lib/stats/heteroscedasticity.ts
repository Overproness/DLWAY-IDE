// Tests of whether the spread of a regression's residuals changes with the predictors (heteroscedasticity). Both are Lagrange-multiplier tests: regress the squared residuals
// on the predictors and compare n·R² with a chi-square. Breusch–Pagan uses the predictors themselves (Koenker's studentized form, which does not assume normal residuals);
// White's test adds their squares and cross-products, so it also finds a spread that changes in a curved way.
import { chiSquareRightTail } from "./distributions";
import { ols } from "./regression";
import type { Matrix } from "./linalg";

export interface HeteroscedasticityResult {
  test: "breusch-pagan" | "white";
  /** n·R² of the auxiliary regression. */
  statistic: number;
  df: number;
  p: number;
  /** The auxiliary regression's own F statistic and p-value (the F form of the test). */
  f: number;
  fP: number;
}

/** The residuals (and the design that gave them) of a least-squares fit of y on x with a constant. */
export function residualsOf(x: Matrix, y: readonly number[]): number[] {
  return ols(x, y).residuals;
}

function auxiliary(test: HeteroscedasticityResult["test"], z: Matrix, squared: number[]): HeteroscedasticityResult {
  const n = squared.length;
  // Drop columns that add nothing (constants, copies of an earlier column), so the auxiliary regression has a single answer.
  const kept: number[] = [];
  for (let j = 0; j < (z[0]?.length ?? 0); j++) {
    const col = z.map((r) => r[j]);
    const constant = col.every((v) => v === col[0]);
    const duplicate = kept.some((c) => z.every((r) => Math.abs(r[c] - r[j]) < 1e-12));
    if (!constant && !duplicate) kept.push(j);
  }
  let fit = null as ReturnType<typeof ols> | null;
  // Remove columns from the end until the regression has a unique answer.
  while (kept.length > 0 && !fit) {
    try {
      fit = ols(z.map((r) => kept.map((j) => r[j])), squared);
    } catch {
      kept.pop();
    }
  }
  if (!fit || !Number.isFinite(fit.r2)) throw new Error("The residuals have no spread to test.");
  const statistic = n * fit.r2;
  return { test, statistic, df: kept.length, p: chiSquareRightTail(statistic, kept.length), f: fit.f, fP: fit.fP };
}

/** Breusch–Pagan (studentized). */
export function breuschPagan(x: Matrix, y: readonly number[]): HeteroscedasticityResult {
  const e = residualsOf(x, y);
  return auxiliary("breusch-pagan", x, e.map((r) => r * r));
}

/** White's test: the predictors, their squares and every product of two of them. */
export function whiteTest(x: Matrix, y: readonly number[]): HeteroscedasticityResult {
  const e = residualsOf(x, y);
  const k = x[0]?.length ?? 0;
  const z = x.map((row) => {
    const out = [...row];
    for (let a = 0; a < k; a++) for (let b = a; b < k; b++) out.push(row[a] * row[b]);
    return out;
  });
  return auxiliary("white", z, e.map((r) => r * r));
}
