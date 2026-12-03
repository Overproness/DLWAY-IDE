// Gaussian kernel density estimate for the histogram's density curve. Computed here, not in the
// chart's iframe, so it can be unit tested and the iframe only has to draw the points.

export interface KdePoint {
  v: number;
  /** Probability density: the area under the whole curve is 1. */
  density: number;
}

/** Evaluating the sum over every value is O(n) per grid point, so a very large column is thinned
 *  evenly first. The curve of 5,000 evenly spaced values is visually the same as the full one. */
const KDE_MAX_VALUES = 5000;

function quantileSorted(sorted: number[], q: number): number {
  const idx = q * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/** Silverman's rule of thumb: 0.9 * min(sd, IQR / 1.34) * n^(-1/5). Returns 0 when the values have no
 *  spread (or fewer than two), where a density curve means nothing. */
export function silvermanBandwidth(values: number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  const mean = values.reduce((s, v) => s + v, 0) / n;
  const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1));
  if (!(sd > 0)) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const iqr = quantileSorted(sorted, 0.75) - quantileSorted(sorted, 0.25);
  const spread = iqr > 0 ? Math.min(sd, iqr / 1.34) : sd;
  return 0.9 * spread * n ** -0.2;
}

/** The density curve over [min, max] of the values, as `points` evenly spaced samples.
 *  `bandwidthScale` widens (above 1) or tightens (below 1) the automatic bandwidth. */
export function gaussianKde(values: number[], bandwidthScale = 1, points = 200): KdePoint[] {
  const finite = values.filter((v) => Number.isFinite(v));
  const scale = Number.isFinite(bandwidthScale) && bandwidthScale > 0 ? bandwidthScale : 1;
  const h = silvermanBandwidth(finite) * scale;
  if (!(h > 0)) return [];
  const step = Math.max(1, Math.ceil(finite.length / KDE_MAX_VALUES));
  const used = step === 1 ? finite : finite.filter((_, i) => i % step === 0);
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of finite) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const count = Math.max(2, Math.floor(points));
  const norm = 1 / (used.length * h * Math.sqrt(2 * Math.PI));
  const out: KdePoint[] = [];
  for (let i = 0; i < count; i++) {
    const x = lo + ((hi - lo) * i) / (count - 1);
    let sum = 0;
    for (const v of used) {
      const z = (x - v) / h;
      sum += Math.exp(-0.5 * z * z);
    }
    out.push({ v: x, density: sum * norm });
  }
  return out;
}
