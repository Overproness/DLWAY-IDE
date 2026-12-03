// Optimization: the simplex method for linear programs (with the shadow prices and reduced costs of Excel Solver's Sensitivity report), branch and bound for integer and binary
// variables, Nelder–Mead and a quasi-Newton (BFGS) search for smooth problems, and differential evolution for ones that are not smooth. Everything is deterministic: the search methods
// that use random numbers take a seed.

// ---- linear programming --------------------------------------------------------------------------------------------------------------------------
export type ConstraintSense = "<=" | ">=" | "=";

export interface LinearProgram {
  /** The coefficient of each variable in the objective. */
  objective: number[];
  maximize?: boolean;
  constraints: { coefficients: number[]; sense: ConstraintSense; rhs: number; name?: string }[];
  /** Per-variable bounds; the default is 0 ≤ x < ∞. */
  lower?: number[];
  upper?: number[];
  /** Variables that must be whole numbers (indices). */
  integer?: number[];
  variableNames?: string[];
}

export type SolveStatus = "optimal" | "infeasible" | "unbounded" | "iteration-limit";

export interface LinearSolution {
  status: SolveStatus;
  objective: number;
  values: number[];
  /** For each constraint: how much of the right-hand side is left (≥ 0 for ≤, the surplus for ≥). */
  slack: number[];
  /** For each constraint: how much the objective changes per unit of the right-hand side (Excel's Shadow Price). Only for a problem with no integer variables. */
  shadowPrices: number[];
  /** For each variable: how much the objective changes per unit forced into the solution (Excel's Reduced Cost). */
  reducedCosts: number[];
  /** Which constraints are tight at the solution. */
  binding: boolean[];
  iterations: number;
}

const EPS = 1e-9;

/** A dense tableau simplex for  max c·x  subject to  A x (≤, ≥, =) b,  x ≥ 0  (b made non-negative first), by two phases with Bland's rule so it cannot cycle. */
function simplexStandard(c: number[], rows: { a: number[]; sense: ConstraintSense; b: number }[]): LinearSolution {
  const n = c.length;
  const m = rows.length;
  // make every b ≥ 0
  const norm = rows.map((r) => (r.b < 0 ? { a: r.a.map((v) => -v), sense: (r.sense === "<=" ? ">=" : r.sense === ">=" ? "<=" : "=") as ConstraintSense, b: -r.b, flipped: true } : { ...r, flipped: false }));
  const slackCols = norm.filter((r) => r.sense !== "=").length;
  const artificialCols = norm.filter((r) => r.sense !== "<=").length;
  const total = n + slackCols + artificialCols;
  const t: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(total + 1).fill(0));
  const basis: number[] = new Array<number>(m).fill(-1);
  let s = n;
  let a = n + slackCols;
  const artificial = new Set<number>();
  const slackOf: number[] = new Array<number>(m).fill(-1);
  norm.forEach((r, i) => {
    r.a.forEach((v, j) => (t[i][j] = v));
    t[i][total] = r.b;
    if (r.sense === "<=") {
      t[i][s] = 1;
      slackOf[i] = s;
      basis[i] = s++;
    } else if (r.sense === ">=") {
      t[i][s] = -1;
      slackOf[i] = s++;
      t[i][a] = 1;
      artificial.add(a);
      basis[i] = a++;
    } else {
      t[i][a] = 1;
      artificial.add(a);
      basis[i] = a++;
    }
  });
  let iterations = 0;
  const pivot = (row: number, col: number): void => {
    const d = t[row][col];
    for (let j = 0; j <= total; j++) t[row][j] /= d;
    for (let i = 0; i <= m; i++) {
      if (i === row) continue;
      const f = t[i][col];
      if (Math.abs(f) < 1e-15) continue;
      for (let j = 0; j <= total; j++) t[i][j] -= f * t[row][j];
    }
    basis[row] = col;
    iterations++;
  };
  /** One phase: maximize the objective in the last row (stored as reduced costs, entering when negative). */
  const run = (allowed: (col: number) => boolean): SolveStatus => {
    for (let guard = 0; guard < 50_000; guard++) {
      let col = -1;
      for (let j = 0; j < total; j++) if (allowed(j) && t[m][j] < -EPS) { col = j; break; }
      if (col < 0) return "optimal";
      let row = -1;
      let best = Infinity;
      for (let i = 0; i < m; i++) {
        if (t[i][col] > EPS) {
          const ratio = t[i][total] / t[i][col];
          if (ratio < best - 1e-12 || (Math.abs(ratio - best) <= 1e-12 && row >= 0 && basis[i] < basis[row])) { best = ratio; row = i; }
        }
      }
      if (row < 0) return "unbounded";
      pivot(row, col);
    }
    return "iteration-limit";
  };

  if (artificialCols > 0) {
    // phase 1: minimize the sum of the artificial variables, i.e. maximize −Σ artificial
    for (let j = 0; j <= total; j++) t[m][j] = 0;
    for (const col of artificial) t[m][col] = 1;
    for (let i = 0; i < m; i++) if (artificial.has(basis[i])) for (let j = 0; j <= total; j++) t[m][j] -= t[i][j];
    const status = run(() => true);
    if (status !== "optimal" || -t[m][total] > 1e-7) return { status: "infeasible", objective: Number.NaN, values: [], slack: [], shadowPrices: [], reducedCosts: [], binding: [], iterations };
    // an artificial still in the basis at level 0: swap it for any real column
    for (let i = 0; i < m; i++) {
      if (!artificial.has(basis[i])) continue;
      const col = [...Array(n + slackCols).keys()].find((j) => Math.abs(t[i][j]) > 1e-9);
      if (col !== undefined) pivot(i, col);
    }
  }
  // phase 2: the real objective (as max c·x: reduced costs are −c, then eliminate the basic columns)
  for (let j = 0; j <= total; j++) t[m][j] = 0;
  c.forEach((v, j) => (t[m][j] = -v));
  for (let i = 0; i < m; i++) {
    const col = basis[i];
    if (col < total && Math.abs(t[m][col]) > 1e-15) {
      const f = t[m][col];
      for (let j = 0; j <= total; j++) t[m][j] -= f * t[i][j];
    }
  }
  const status = run((col) => !artificial.has(col));
  if (status !== "optimal") return { status, objective: Number.NaN, values: [], slack: [], shadowPrices: [], reducedCosts: [], binding: [], iterations };

  const values = new Array<number>(n).fill(0);
  for (let i = 0; i < m; i++) if (basis[i] < n) values[basis[i]] = t[i][total];
  const slack = rows.map((r) => {
    const lhs = r.a.reduce((acc, v, j) => acc + v * values[j], 0);
    return r.sense === "<=" ? r.b - lhs : r.sense === ">=" ? lhs - r.b : 0;
  });
  // shadow price of row i: the final reduced cost of its slack (or surplus) column, signed for the original sense
  const shadowPrices = norm.map((r, i) => {
    let price: number;
    if (slackOf[i] >= 0) price = r.sense === "<=" ? t[m][slackOf[i]] : -t[m][slackOf[i]];
    else price = 0;
    return r.flipped ? -price : price;
  });
  return {
    status: "optimal",
    objective: t[m][total],
    values,
    slack,
    shadowPrices,
    // the change of the objective per unit of a variable forced into the solution: the tableau's value is the shortfall of the dual constraint, so its negative
    reducedCosts: c.map((_, j) => (basis.includes(j) ? 0 : -t[m][j])),
    binding: slack.map((v) => Math.abs(v) < 1e-7),
    iterations,
  };
}

/** Solves a linear program, with the bounds and integer variables turned into constraints (bounds by shifting the variable) and branch and bound for the integer ones. */
export function solveLinearProgram(problem: LinearProgram): LinearSolution {
  const n = problem.objective.length;
  const sign = problem.maximize === false ? -1 : 1;
  const lower = Array.from({ length: n }, (_, j) => problem.lower?.[j] ?? 0);
  const upper = Array.from({ length: n }, (_, j) => problem.upper?.[j] ?? Infinity);
  if (lower.some((l) => !Number.isFinite(l))) throw new Error("A variable needs a finite lower bound.");

  const solve = (lo: number[], up: number[]): LinearSolution => {
    // x = lo + y, y ≥ 0
    const c = problem.objective.map((v) => sign * v);
    const rows = problem.constraints.map((k) => ({ a: [...k.coefficients], sense: k.sense, b: k.rhs - k.coefficients.reduce((acc, v, j) => acc + v * lo[j], 0) }));
    up.forEach((u, j) => {
      if (Number.isFinite(u)) {
        const a = new Array<number>(n).fill(0);
        a[j] = 1;
        rows.push({ a, sense: "<=", b: u - lo[j] });
      }
    });
    const sol = simplexStandard(c, rows);
    if (sol.status !== "optimal") return sol;
    const values = sol.values.map((y, j) => y + lo[j]);
    const objective = sign * (sol.objective + c.reduce((acc, v, j) => acc + v * lo[j], 0));
    const k = problem.constraints.length;
    return {
      ...sol,
      objective,
      values,
      slack: sol.slack.slice(0, k),
      shadowPrices: sol.shadowPrices.slice(0, k).map((v) => sign * v),
      reducedCosts: sol.reducedCosts.map((v) => sign * v),
      binding: sol.binding.slice(0, k),
    };
  };

  const integers = problem.integer ?? [];
  if (integers.length === 0) return solve(lower, upper);

  // branch and bound on the most fractional integer variable
  let best: LinearSolution | null = null;
  let nodes = 0;
  const visit = (lo: number[], up: number[]): void => {
    if (nodes++ > 20_000) return;
    const sol = solve(lo, up);
    if (sol.status !== "optimal") return;
    if (best && sign * sol.objective <= sign * best.objective + 1e-9) return;
    let pick = -1;
    let worst = 1e-6;
    for (const j of integers) {
      const frac = Math.abs(sol.values[j] - Math.round(sol.values[j]));
      if (frac > worst) { worst = frac; pick = j; }
    }
    if (pick < 0) {
      best = { ...sol, values: sol.values.map((v, j) => (integers.includes(j) ? Math.round(v) : v)) };
      return;
    }
    const down = [...up];
    down[pick] = Math.floor(sol.values[pick]);
    const above = [...lo];
    above[pick] = Math.ceil(sol.values[pick]);
    visit(lo, down);
    visit(above, up);
  };
  visit(lower, upper);
  const found = best as LinearSolution | null;
  return found ?? { status: "infeasible", objective: Number.NaN, values: [], slack: [], shadowPrices: [], reducedCosts: [], binding: [], iterations: 0 };
}

// ---- smooth and non-smooth search --------------------------------------------------------------------------------------------------------------------------
export interface SearchResult {
  x: number[];
  value: number;
  iterations: number;
  evaluations: number;
  converged: boolean;
}

export interface SearchOptions {
  maxIterations?: number;
  tolerance?: number;
  lower?: number[];
  upper?: number[];
  /** Each constraint g(x) ≤ 0; violated ones add a penalty. */
  penalties?: ((x: number[]) => number)[];
}

function bounded(x: number[], lower?: number[], upper?: number[]): number[] {
  return x.map((v, j) => Math.min(Math.max(v, lower?.[j] ?? -Infinity), upper?.[j] ?? Infinity));
}

function penalised(f: (x: number[]) => number, options: SearchOptions): (x: number[]) => number {
  if (!options.penalties?.length) return (x) => f(bounded(x, options.lower, options.upper));
  return (x) => {
    const b = bounded(x, options.lower, options.upper);
    return f(b) + options.penalties!.reduce((acc, g) => acc + 1e6 * Math.max(0, g(b)) ** 2, 0);
  };
}

/** Nelder–Mead downhill simplex: minimizes f with no derivatives. */
export function nelderMead(f: (x: number[]) => number, start: number[], options: SearchOptions & { step?: number } = {}): SearchResult {
  const g = penalised(f, options);
  const n = start.length;
  const tol = options.tolerance ?? 1e-10;
  const maxIter = options.maxIterations ?? 200 * n;
  let evaluations = 0;
  const evalAt = (x: number[]): number => (evaluations++, g(x));
  const simplex = [start.map((v) => v), ...start.map((_, j) => start.map((v, k) => (k === j ? v + (options.step ?? (Math.abs(v) > 1e-8 ? 0.1 * Math.abs(v) : 0.1)) : v)))];
  let values = simplex.map(evalAt);
  let iterations = 0;
  let converged = false;
  for (; iterations < maxIter; iterations++) {
    const order = values.map((v, i) => i).sort((a, b) => values[a] - values[b]);
    const s = order.map((i) => simplex[i]);
    const v = order.map((i) => values[i]);
    for (let i = 0; i <= n; i++) {
      simplex[i] = s[i];
      values[i] = v[i];
    }
    if (Math.abs(values[n] - values[0]) <= tol * (1 + Math.abs(values[0])) && Math.max(...simplex.slice(1).map((p) => Math.hypot(...p.map((x, j) => x - simplex[0][j])))) < 1e-8 * (1 + Math.hypot(...simplex[0]))) {
      converged = true;
      break;
    }
    const centroid = simplex[0].map((_, j) => simplex.slice(0, n).reduce((acc, p) => acc + p[j], 0) / n);
    const along = (t: number): number[] => centroid.map((c, j) => c + t * (simplex[n][j] - c));
    const reflected = along(-1);
    const fr = evalAt(reflected);
    if (fr < values[0]) {
      const expanded = along(-2);
      const fe = evalAt(expanded);
      if (fe < fr) { simplex[n] = expanded; values[n] = fe; } else { simplex[n] = reflected; values[n] = fr; }
    } else if (fr < values[n - 1]) {
      simplex[n] = reflected;
      values[n] = fr;
    } else {
      const contracted = fr < values[n] ? along(-0.5) : along(0.5);
      const fc = evalAt(contracted);
      if (fc < Math.min(fr, values[n])) {
        simplex[n] = contracted;
        values[n] = fc;
      } else {
        for (let i = 1; i <= n; i++) {
          simplex[i] = simplex[i].map((x, j) => simplex[0][j] + 0.5 * (x - simplex[0][j]));
          values[i] = evalAt(simplex[i]);
        }
      }
    }
  }
  const bestIndex = values.indexOf(Math.min(...values));
  const x = bounded(simplex[bestIndex], options.lower, options.upper);
  return { x, value: f(x), iterations, evaluations, converged };
}

/** BFGS quasi-Newton with numerical gradients and a backtracking line search (Excel Solver's GRG Nonlinear plays this part). */
export function bfgs(f: (x: number[]) => number, start: number[], options: SearchOptions = {}): SearchResult {
  const g = penalised(f, options);
  const n = start.length;
  let evaluations = 0;
  const value = (x: number[]): number => (evaluations++, g(x));
  const gradient = (x: number[]): number[] =>
    x.map((xi, j) => {
      const h = 1e-6 * Math.max(1, Math.abs(xi));
      const up = x.map((v, k) => (k === j ? v + h : v));
      const down = x.map((v, k) => (k === j ? v - h : v));
      return (value(up) - value(down)) / (2 * h);
    });
  let x = [...start];
  let fx = value(x);
  let grad = gradient(x);
  let h: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  const tol = options.tolerance ?? 1e-8;
  let iterations = 0;
  let converged = false;
  for (; iterations < (options.maxIterations ?? 200); iterations++) {
    if (Math.hypot(...grad) < tol) { converged = true; break; }
    const dir = h.map((row) => -row.reduce((acc, v, j) => acc + v * grad[j], 0));
    let step = 1;
    let next = x.map((v, j) => v + step * dir[j]);
    let fn = value(next);
    const slope = grad.reduce((acc, v, j) => acc + v * dir[j], 0);
    while ((fn > fx + 1e-4 * step * slope || Number.isNaN(fn)) && step > 1e-12) {
      step *= 0.5;
      next = x.map((v, j) => v + step * dir[j]);
      fn = value(next);
    }
    if (step <= 1e-12) break;
    const newGrad = gradient(next);
    const s = next.map((v, j) => v - x[j]);
    const y = newGrad.map((v, j) => v - grad[j]);
    const sy = s.reduce((acc, v, j) => acc + v * y[j], 0);
    if (sy > 1e-12) {
      const hy = h.map((row) => row.reduce((acc, v, j) => acc + v * y[j], 0));
      const yhy = y.reduce((acc, v, j) => acc + v * hy[j], 0);
      h = h.map((row, i) => row.map((v, j) => v + ((sy + yhy) * s[i] * s[j]) / (sy * sy) - (hy[i] * s[j] + s[i] * hy[j]) / sy));
    }
    const improved = fx - fn;
    x = next;
    fx = fn;
    grad = newGrad;
    if (Math.abs(improved) < 1e-14 * (1 + Math.abs(fx))) { converged = true; break; }
  }
  const best = bounded(x, options.lower, options.upper);
  return { x: best, value: f(best), iterations, evaluations, converged };
}

/** A seeded generator of numbers in [0, 1) (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Differential evolution: a population search for a function with no gradient (Excel Solver's Evolutionary method). Needs finite bounds. */
export function differentialEvolution(f: (x: number[]) => number, lower: number[], upper: number[], options: SearchOptions & { seed?: number; population?: number } = {}): SearchResult {
  const n = lower.length;
  const rand = seededRandom(options.seed ?? 1);
  const size = options.population ?? Math.max(20, 10 * n);
  const g = penalised(f, { ...options, lower, upper });
  let evaluations = 0;
  const evalAt = (x: number[]): number => (evaluations++, g(x));
  const pop = Array.from({ length: size }, () => lower.map((l, j) => l + rand() * (upper[j] - l)));
  const fit = pop.map(evalAt);
  const maxIter = options.maxIterations ?? 300;
  let iterations = 0;
  let converged = false;
  for (; iterations < maxIter; iterations++) {
    for (let i = 0; i < size; i++) {
      let a: number, b: number, c: number;
      do a = Math.floor(rand() * size); while (a === i);
      do b = Math.floor(rand() * size); while (b === i || b === a);
      do c = Math.floor(rand() * size); while (c === i || c === a || c === b);
      const jr = Math.floor(rand() * n);
      const trial = pop[i].map((v, j) => (rand() < 0.9 || j === jr ? Math.min(Math.max(pop[a][j] + 0.7 * (pop[b][j] - pop[c][j]), lower[j]), upper[j]) : v));
      const ft = evalAt(trial);
      if (ft <= fit[i]) { pop[i] = trial; fit[i] = ft; }
    }
    if (Math.max(...fit) - Math.min(...fit) < (options.tolerance ?? 1e-10)) { converged = true; break; }
  }
  const best = fit.indexOf(Math.min(...fit));
  return { x: pop[best], value: f(pop[best]), iterations, evaluations, converged };
}
