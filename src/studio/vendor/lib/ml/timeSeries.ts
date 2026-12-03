// Time-series building blocks: differencing, the autocorrelation and partial autocorrelation functions, seasonal decomposition (STL by LOESS, as Cleveland et al. and R's stl; and the classical moving-average one) and change-point
// detection (PELT and binary segmentation with a squared-error cost). Pure functions over arrays of numbers. The references are statsmodels (acf, pacf, STL, seasonal_decompose), pandas (diff, rolling) and ruptures (Pelt, Binseg).

/** Differences: x[t] − x[t−lag], `order` times; the first values are null. With `seasonal` > 0 the seasonal difference (lag = period) is taken first, then the ordinary ones. */
export function difference(values: readonly (number | null)[], order = 1, seasonal = 0): (number | null)[] {
  let out: (number | null)[] = [...values];
  const step = (lag: number): void => {
    out = out.map((v, i) => (i < lag || v === null || out[i - lag] === null ? null : (v as number) - (out[i - lag] as number)));
  };
  if (seasonal > 0) step(seasonal);
  for (let d = 0; d < order; d++) step(1);
  return out;
}

/** The autocorrelation at lags 0…nlags, with the sum of products divided by the full variance (the biased estimate statsmodels uses by default). */
export function acf(x: readonly number[], nlags: number): number[] {
  const n = x.length;
  const mean = x.reduce((s, v) => s + v, 0) / n;
  const d = x.map((v) => v - mean);
  const variance = d.reduce((s, v) => s + v * v, 0);
  return Array.from({ length: Math.min(nlags, n - 1) + 1 }, (_, k) => {
    let s = 0;
    for (let t = 0; t + k < n; t++) s += d[t] * d[t + k];
    return variance === 0 ? (k === 0 ? 1 : 0) : s / variance;
  });
}

/** The partial autocorrelation at lags 0…nlags by the Yule–Walker equations solved with Levinson–Durbin on the biased autocorrelations (statsmodels' method "ywm"). */
export function pacf(x: readonly number[], nlags: number): number[] {
  const r = acf(x, nlags);
  const out = [1];
  let phi: number[] = [];
  let sigma = 1;
  for (let k = 1; k < r.length; k++) {
    let num = r[k];
    for (let j = 0; j < phi.length; j++) num -= phi[j] * r[k - 1 - j];
    const reflection = sigma === 0 ? 0 : num / sigma;
    const next = phi.map((p, j) => p - reflection * phi[phi.length - 1 - j]);
    next.push(reflection);
    phi = next;
    sigma *= 1 - reflection * reflection;
    out.push(reflection);
  }
  return out;
}

// ---- STL -----------------------------------------------------------------------------------------------------------------------------------

const nextOdd = (x: number): number => {
  const r = Math.round(x);
  return r % 2 === 0 ? r + 1 : r;
};

/** One LOESS estimate at position xs (1-based, as in the original Fortran) from y[nleft..nright] with the tricube weights; null when the weights vanish. */
function loessEstimate(y: readonly number[], n: number, len: number, degree: number, xs: number, nleft: number, nright: number, robust: readonly number[] | null): number | null {
  const range = n - 1;
  let h = Math.max(xs - nleft, nright - xs);
  if (len > n) h += Math.floor((len - n) / 2);
  const h9 = 0.999 * h;
  const h1 = 0.001 * h;
  const w = new Array<number>(nright - nleft + 1).fill(0);
  let a = 0;
  for (let j = nleft; j <= nright; j++) {
    const r = Math.abs(j - xs);
    if (r <= h9) {
      let wj = r <= h1 ? 1 : (1 - (r / h) ** 3) ** 3;
      if (robust) wj *= robust[j - 1];
      w[j - nleft] = wj;
      a += wj;
    }
  }
  if (a <= 0) return null;
  for (let j = 0; j < w.length; j++) w[j] /= a;
  if (h > 0 && degree > 0) {
    let mean = 0;
    for (let j = nleft; j <= nright; j++) mean += w[j - nleft] * j;
    let b = xs - mean;
    let c = 0;
    for (let j = nleft; j <= nright; j++) c += w[j - nleft] * (j - mean) ** 2;
    if (Math.sqrt(c) > 0.001 * range) {
      b /= c;
      for (let j = nleft; j <= nright; j++) w[j - nleft] *= b * (j - mean) + 1;
    }
  }
  let ys = 0;
  for (let j = nleft; j <= nright; j++) ys += w[j - nleft] * y[j - 1];
  return ys;
}

/** LOESS smoothing of y at the positions 1…n (the output is the length of `outLength`, which starts at position `from`), evaluated every `jump` points and interpolated between. */
function loess(y: readonly number[], n: number, len: number, degree: number, jump: number, robust: readonly number[] | null, from = 1, to = n): number[] {
  const out = new Array<number>(to - from + 1).fill(0);
  if (n < 2) {
    out[0] = y[0];
    return out;
  }
  const newLen = Math.min(len, n);
  const window = (i: number): [number, number] => {
    if (len >= n) return [1, n];
    if (i <= Math.floor((newLen + 1) / 2)) return [1, newLen];
    if (i >= n - Math.floor((newLen - 1) / 2)) return [n - newLen + 1, n];
    return [i - Math.floor((newLen - 1) / 2), i + Math.floor(newLen / 2)];
  };
  const fitted = new Map<number, number>();
  const at = (i: number): number => {
    if (fitted.has(i)) return fitted.get(i) as number;
    const [l, r] = window(Math.min(Math.max(i, 1), n));
    const value = loessEstimate(y, n, len, degree, i, l, r, robust);
    const result = value === null ? y[Math.min(Math.max(i, 1), n) - 1] : value;
    fitted.set(i, result);
    return result;
  };
  // Positions that are fitted directly: every jump-th, the first and the last of the span asked for; the rest by straight lines between them.
  const direct: number[] = [];
  for (let i = from; i <= to; i += jump) direct.push(i);
  if (direct[direct.length - 1] !== to) direct.push(to);
  for (let k = 0; k < direct.length - 1; k++) {
    const a = direct[k];
    const b = direct[k + 1];
    const ya = at(a);
    const yb = at(b);
    for (let i = a; i <= b; i++) out[i - from] = i === a ? ya : i === b ? yb : ya + ((yb - ya) * (i - a)) / (b - a);
  }
  if (direct.length === 1) out[0] = at(direct[0]);
  return out;
}

export interface StlOptions {
  period: number;
  /** Length of the seasonal LOESS window (odd, at least 3). Default 7, as statsmodels. */
  seasonal?: number;
  trend?: number;
  lowPass?: number;
  seasonalDegree?: 0 | 1;
  trendDegree?: 0 | 1;
  lowPassDegree?: 0 | 1;
  /** Down-weight outliers with the bisquare robustness weights, iterating 15 times. */
  robust?: boolean;
  seasonalJump?: number;
  trendJump?: number;
  lowPassJump?: number;
  /** Passes of the inner loop per robustness iteration: 5 without robustness weights and 2 with them, as statsmodels. */
  innerIterations?: number;
  /** Robustness iterations (15 when robust, otherwise none). */
  outerIterations?: number;
}

export interface StlResult {
  trend: number[];
  seasonal: number[];
  remainder: number[];
  weights: number[];
}

/** Seasonal-trend decomposition by LOESS (Cleveland, Cleveland, McRae & Terpenning 1990): y = trend + seasonal + remainder. Equal to statsmodels' STL and R's stl for the same settings. */
export function stl(y: readonly number[], options: StlOptions): StlResult {
  const n = y.length;
  const np = Math.max(2, Math.round(options.period));
  if (n < 2 * np) throw new Error(`A series needs at least two full seasons (${2 * np} values for a period of ${np}); this has ${n}.`);
  const ns = nextOdd(Math.max(3, options.seasonal ?? 7));
  const nt = options.trend ? nextOdd(options.trend) : nextOdd(Math.ceil((1.5 * np) / (1 - 1.5 / ns)));
  // The low-pass filter is by default the smallest odd length larger than the period (statsmodels; R's stl takes the smallest odd length not below it).
  const nl = options.lowPass ? nextOdd(options.lowPass) : np % 2 === 0 ? np + 1 : np + 2;
  const isdeg = options.seasonalDegree ?? 1;
  const itdeg = options.trendDegree ?? 1;
  const ildeg = options.lowPassDegree ?? 1;
  const nsjump = options.seasonalJump ?? 1;
  const ntjump = options.trendJump ?? 1;
  const nljump = options.lowPassJump ?? 1;
  const robust = options.robust === true;
  // statsmodels runs the inner loop 5 times without the robustness weights and 2 times with them (R's stl runs it 2 and 1 times).
  const inner = options.innerIterations ?? (robust ? 2 : 5);
  const outer = options.outerIterations ?? (robust ? 15 : 0);

  let trend = new Array<number>(n).fill(0);
  let season = new Array<number>(n).fill(0);
  let weights: number[] = new Array<number>(n).fill(1);
  let robustWeights: number[] | null = null;

  const innerLoop = (): void => {
    for (let pass = 0; pass < inner; pass++) {
      const detrended = y.map((v, i) => v - trend[i]);
      // Smooth each cycle-subseries (every np-th value) and extend it one value at each end: the result has n + 2·np values.
      const cycle = new Array<number>(n + 2 * np).fill(0);
      for (let j = 1; j <= np; j++) {
        const k = Math.floor((n - j) / np) + 1;
        const sub: number[] = [];
        const subWeights: number[] | null = robustWeights ? [] : null;
        for (let m = 0; m < k; m++) {
          sub.push(detrended[j - 1 + m * np]);
          subWeights?.push((robustWeights as number[])[j - 1 + m * np]);
        }
        const smoothed = loess(sub, k, ns, isdeg, nsjump, subWeights, 0 + 1, k);
        // Extrapolate one position either side with the same local fit.
        const left = loessAt(sub, k, ns, isdeg, 0, subWeights);
        const right = loessAt(sub, k, ns, isdeg, k + 1, subWeights);
        cycle[j - 1] = left;
        for (let m = 0; m < k; m++) cycle[j - 1 + (m + 1) * np] = smoothed[m];
        cycle[j - 1 + (k + 1) * np] = right;
      }
      // Low-pass filter of the smoothed cycle-subseries: moving averages of length np, np and 3, then LOESS.
      const ma = (x: readonly number[], len: number): number[] => {
        const out: number[] = [];
        let s = 0;
        for (let i = 0; i < len; i++) s += x[i];
        out.push(s / len);
        for (let i = len; i < x.length; i++) {
          s += x[i] - x[i - len];
          out.push(s / len);
        }
        return out;
      };
      const low = loess(ma(ma(ma(cycle, np), np), 3), n, nl, ildeg, nljump, null);
      season = Array.from({ length: n }, (_, i) => cycle[np + i] - low[i]);
      const deseasoned = y.map((v, i) => v - season[i]);
      trend = loess(deseasoned, n, nt, itdeg, ntjump, robustWeights);
    }
  };

  innerLoop();
  for (let it = 0; it < outer; it++) {
    const resid = y.map((v, i) => Math.abs(v - trend[i] - season[i]));
    const sorted = [...resid].sort((a, b) => a - b);
    const mid = (n - 1) / 2;
    const median = (sorted[Math.floor(mid)] + sorted[Math.ceil(mid)]) / 2;
    const cmad = 6 * median;
    robustWeights = resid.map((r) => {
      if (cmad === 0) return 1;
      if (r <= 0.001 * cmad) return 1;
      if (r <= 0.999 * cmad) return (1 - (r / cmad) ** 2) ** 2;
      return 0;
    });
    weights = robustWeights;
    innerLoop();
  }
  return { trend, seasonal: season, remainder: y.map((v, i) => v - trend[i] - season[i]), weights };
}

/** The LOESS fit at a position outside 1…k (0 or k + 1) of a short series, from the same window the end point would use. */
function loessAt(y: readonly number[], n: number, len: number, degree: number, position: number, robust: readonly number[] | null): number {
  if (n < 2) return y[0];
  const newLen = Math.min(len, n);
  const [l, r] = position < 1 ? [1, newLen] : [n - newLen + 1, n];
  const v = loessEstimate(y, n, len, degree, position, l, r, robust);
  return v === null ? y[position < 1 ? 0 : n - 1] : v;
}

/** The classical decomposition: the trend is a centred moving average over one season, the seasonal part the mean of the detrended values at each position in the season (centred to total zero when additive), the remainder what is left. */
export function classicalDecompose(y: readonly number[], period: number, multiplicative = false): { trend: (number | null)[]; seasonal: number[]; remainder: (number | null)[] } {
  const n = y.length;
  if (n < 2 * period) throw new Error(`A series needs at least two full seasons (${2 * period} values); this has ${n}.`);
  const trend: (number | null)[] = new Array(n).fill(null);
  const half = Math.floor(period / 2);
  for (let i = half; i < n - half; i++) {
    if (period % 2 === 1) {
      let s = 0;
      for (let k = -half; k <= half; k++) s += y[i + k];
      trend[i] = s / period;
    } else {
      let s = 0.5 * y[i - half] + 0.5 * y[i + half];
      for (let k = -half + 1; k <= half - 1; k++) s += y[i + k];
      trend[i] = s / period;
    }
  }
  const detrended = y.map((v, i) => (trend[i] === null ? null : multiplicative ? v / (trend[i] as number) : v - (trend[i] as number)));
  const seasonalMeans = Array.from({ length: period }, (_, k) => {
    const xs = detrended.filter((v, i) => v !== null && i % period === k) as number[];
    return xs.reduce((s, v) => s + v, 0) / xs.length;
  });
  const centre = multiplicative ? seasonalMeans.reduce((s, v) => s + v, 0) / period : seasonalMeans.reduce((s, v) => s + v, 0) / period;
  const figure = seasonalMeans.map((v) => (multiplicative ? v / centre : v - centre));
  const seasonal = y.map((_, i) => figure[i % period]);
  const remainder = y.map((v, i) => (trend[i] === null ? null : multiplicative ? v / ((trend[i] as number) * seasonal[i]) : v - (trend[i] as number) - seasonal[i]));
  return { trend, seasonal, remainder };
}

// ---- change points -----------------------------------------------------------------------------------------------------------------------

function costTable(x: readonly number[]): { cost: (a: number, b: number) => number } {
  const n = x.length;
  const sum = new Float64Array(n + 1);
  const sumSq = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    sum[i + 1] = sum[i] + x[i];
    sumSq[i + 1] = sumSq[i] + x[i] * x[i];
  }
  /** The squared error of x[a..b) around its own mean. */
  return { cost: (a, b) => sumSq[b] - sumSq[a] - ((sum[b] - sum[a]) ** 2) / (b - a) };
}

/** PELT (Killick et al. 2012) with a squared-error cost: the change points that minimise cost + penalty per segment, as `ruptures.Pelt(model="l2")`. Returns the segment ends, the last being the series length. */
export function pelt(x: readonly number[], penalty: number, minSize = 2): number[] {
  const n = x.length;
  const { cost } = costTable(x);
  const best = new Float64Array(n + 1).fill(Infinity);
  best[0] = -penalty;
  const last = new Int32Array(n + 1);
  let candidates = [0];
  for (let t = minSize; t <= n; t++) {
    // A new candidate start is admitted once a segment of the minimum size can end before t.
    const entering = t - minSize;
    if (entering >= minSize && !candidates.includes(entering) && Number.isFinite(best[entering])) candidates.push(entering);
    let bestValue = Infinity;
    let bestFrom = 0;
    const values: number[] = [];
    for (const s of candidates) {
      if (t - s < minSize) {
        values.push(Infinity);
        continue;
      }
      const v = best[s] + cost(s, t) + penalty;
      values.push(v);
      if (v < bestValue) {
        bestValue = v;
        bestFrom = s;
      }
    }
    best[t] = bestValue;
    last[t] = bestFrom;
    // Prune the starts that cannot be part of an optimal solution later.
    candidates = candidates.filter((s, k) => values[k] - penalty <= bestValue || !Number.isFinite(values[k]));
  }
  const ends: number[] = [];
  for (let t = n; t > 0; t = last[t]) ends.push(t);
  return ends.reverse();
}

/** Binary segmentation: split where a split lowers the squared error most, again in each part, until `changes` splits are made or no split saves at least `penalty`. Returns the segment ends. */
export function binarySegmentation(x: readonly number[], options: { changes?: number; penalty?: number; minSize?: number }): number[] {
  const n = x.length;
  const minSize = options.minSize ?? 2;
  const { cost } = costTable(x);
  const ends = [n];
  const bestSplit = (a: number, b: number): { at: number; gain: number } | null => {
    let best: { at: number; gain: number } | null = null;
    const whole = cost(a, b);
    for (let t = a + minSize; t <= b - minSize; t++) {
      const gain = whole - cost(a, t) - cost(t, b);
      if (!best || gain > best.gain) best = { at: t, gain };
    }
    return best;
  };
  const limit = options.changes ?? Infinity;
  const splits: number[] = [];
  const segments: [number, number][] = [[0, n]];
  while (splits.length < limit) {
    let pick: { seg: number; at: number; gain: number } | null = null;
    segments.forEach(([a, b], seg) => {
      const s = bestSplit(a, b);
      if (s && (!pick || s.gain > pick.gain)) pick = { seg, at: s.at, gain: s.gain };
    });
    const chosen = pick as { seg: number; at: number; gain: number } | null;
    if (!chosen || (options.penalty !== undefined && chosen.gain <= options.penalty)) break;
    const [a, b] = segments[chosen.seg];
    segments.splice(chosen.seg, 1, [a, chosen.at], [chosen.at, b]);
    splits.push(chosen.at);
  }
  return [...splits.sort((p, q) => p - q), ...ends];
}
