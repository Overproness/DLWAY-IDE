// Small dense linear algebra for the statistics code: matrices are arrays of rows. Least squares is solved by Householder QR, which keeps its accuracy where the normal equations
// lose it (nearly collinear columns), and gives the (XᵀX)⁻¹ the standard errors need as R⁻¹R⁻ᵀ.

export type Matrix = number[][];

export const transpose = (a: Matrix): Matrix => (a.length === 0 ? [] : a[0].map((_, j) => a.map((row) => row[j])));
export const identity = (n: number): Matrix => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));

export function multiply(a: Matrix, b: Matrix): Matrix {
  const n = a.length;
  const m = b[0]?.length ?? 0;
  const k = b.length;
  const out: Matrix = Array.from({ length: n }, () => new Array<number>(m).fill(0));
  for (let i = 0; i < n; i++) for (let l = 0; l < k; l++) {
    const x = a[i][l];
    if (x === 0) continue;
    for (let j = 0; j < m; j++) out[i][j] += x * b[l][j];
  }
  return out;
}

export const multiplyVector = (a: Matrix, v: readonly number[]): number[] => a.map((row) => row.reduce((s, x, j) => s + x * v[j], 0));

export interface QR {
  /** The upper-triangular factor, p × p. */
  r: Matrix;
  /** Qᵀ applied to the right-hand side, first p entries are what back-substitution needs. */
  qty: number[];
  /** The diagonal of the hat matrix, QQᵀ. */
  leverage: number[];
  /** Whether a column is (numerically) a combination of the ones before it. */
  rankDeficient: boolean;
}

/** Householder QR of an n × p matrix (n ≥ p), applied to y. */
export function qrSolve(x: Matrix, y: readonly number[]): QR {
  const n = x.length;
  const p = x[0]?.length ?? 0;
  const a = x.map((row) => [...row]);
  const qty = [...y];
  const vs: number[][] = [];
  let rankDeficient = false;
  for (let k = 0; k < p; k++) {
    let norm = 0;
    for (let i = k; i < n; i++) norm += a[i][k] ** 2;
    norm = Math.sqrt(norm);
    if (norm < 1e-12 * Math.max(1, Math.sqrt(a.reduce((s, row) => s + row[k] ** 2, 0)))) rankDeficient = true;
    const alpha = a[k][k] > 0 ? -norm : norm;
    const v = new Array<number>(n).fill(0);
    for (let i = k; i < n; i++) v[i] = a[i][k];
    v[k] -= alpha;
    const vnorm2 = v.reduce((s, t) => s + t * t, 0);
    vs.push(v);
    if (vnorm2 < 1e-300) continue;
    for (let j = k; j < p; j++) {
      let dot = 0;
      for (let i = k; i < n; i++) dot += v[i] * a[i][j];
      const f = (2 * dot) / vnorm2;
      for (let i = k; i < n; i++) a[i][j] -= f * v[i];
    }
    let dotY = 0;
    for (let i = k; i < n; i++) dotY += v[i] * qty[i];
    const fy = (2 * dotY) / vnorm2;
    for (let i = k; i < n; i++) qty[i] -= fy * v[i];
  }
  const r: Matrix = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (_, j) => (j >= i ? a[i][j] : 0)));
  // leverage_i = Σ_j Q_ij², with Q's first p columns recovered by applying the reflections to the unit vectors
  const leverage = new Array<number>(n).fill(0);
  for (let j = 0; j < p; j++) {
    const e = new Array<number>(n).fill(0);
    e[j] = 1;
    for (let k = p - 1; k >= 0; k--) {
      const v = vs[k];
      const vnorm2 = v.reduce((s, t) => s + t * t, 0);
      if (vnorm2 < 1e-300) continue;
      let dot = 0;
      for (let i = k; i < n; i++) dot += v[i] * e[i];
      const f = (2 * dot) / vnorm2;
      for (let i = k; i < n; i++) e[i] -= f * v[i];
    }
    for (let i = 0; i < n; i++) leverage[i] += e[i] ** 2;
  }
  return { r, qty, leverage, rankDeficient };
}

/** Back-substitution: x with R x = b (R upper triangular). */
export function backSubstitute(r: Matrix, b: readonly number[]): number[] {
  const p = r.length;
  const x = new Array<number>(p).fill(0);
  for (let i = p - 1; i >= 0; i--) {
    let s = b[i];
    for (let j = i + 1; j < p; j++) s -= r[i][j] * x[j];
    x[i] = s / r[i][i];
  }
  return x;
}

/** The inverse of an upper-triangular matrix. */
export function invertUpper(r: Matrix): Matrix {
  const p = r.length;
  const inv = identity(p);
  for (let c = 0; c < p; c++) {
    const col = backSubstitute(r, inv.map((row) => row[c]));
    for (let i = 0; i < p; i++) inv[i][c] = col[i];
  }
  return inv;
}

/** (XᵀX)⁻¹ from the R of X's QR: R⁻¹ R⁻ᵀ. */
export function xtxInverse(r: Matrix): Matrix {
  const rinv = invertUpper(r);
  return multiply(rinv, transpose(rinv));
}

/** Solves A x = b for a square, symmetric positive-definite A (Cholesky); null when A is not positive definite. */
export function choleskySolve(a: Matrix, b: readonly number[]): number[] | null {
  const n = a.length;
  const l: Matrix = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = a[i][j];
      for (let k = 0; k < j; k++) s -= l[i][k] * l[j][k];
      if (i === j) {
        if (s <= 1e-14) return null;
        l[i][i] = Math.sqrt(s);
      } else l[i][j] = s / l[j][j];
    }
  }
  const y = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= l[i][k] * y[k];
    y[i] = s / l[i][i];
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i];
    for (let k = i + 1; k < n; k++) s -= l[k][i] * x[k];
    x[i] = s / l[i][i];
  }
  return x;
}

/** The inverse of a square matrix by Gauss–Jordan with partial pivoting; null when it is singular. */
export function invert(a: Matrix): Matrix | null {
  const n = a.length;
  const m = a.map((row, i) => [...row, ...identity(n)[i]]);
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[pivot][c])) pivot = r;
    if (Math.abs(m[pivot][c]) < 1e-13) return null;
    [m[c], m[pivot]] = [m[pivot], m[c]];
    const d = m[c][c];
    for (let j = 0; j < 2 * n; j++) m[c][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c];
      if (f === 0) continue;
      for (let j = 0; j < 2 * n; j++) m[r][j] -= f * m[c][j];
    }
  }
  return m.map((row) => row.slice(n));
}
