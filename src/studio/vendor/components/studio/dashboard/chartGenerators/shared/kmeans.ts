// dashboard/chartGenerators/shared/kmeans.ts
// A small, dependency-free k-means — used as an alternative "color by
// cluster" mode for scatter plots (Lab 7's cluster analysis). Deterministic
// (evenly-spaced initial centroids, no randomness) so the same data always
// produces the same clusters.
export interface KMeansResult {
  assignments: number[];
  /** Centroid coordinates in the ORIGINAL (x, y) units — denormalized back from the [0,1]
   *  space clustering runs in, so callers can plot them directly against their own x/y scales. */
  centroids: [number, number][];
}

export function kmeans(points: [number, number][], k: number, iterations = 25): KMeansResult {
  const n = points.length;
  if (n === 0 || k <= 0) return { assignments: [], centroids: [] };
  const kEff = Math.min(k, n);

  // Normalize each dimension to [0,1] so axes with very different scales
  // (e.g. Sales in thousands vs. Profit Margin as a fraction) don't dominate.
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [xMin, xMax] = [Math.min(...xs), Math.max(...xs)];
  const [yMin, yMax] = [Math.min(...ys), Math.max(...ys)];
  const norm = (p: [number, number]): [number, number] => [
    xMax > xMin ? (p[0] - xMin) / (xMax - xMin) : 0,
    yMax > yMin ? (p[1] - yMin) / (yMax - yMin) : 0,
  ];
  const normed = points.map(norm);

  let centroids: [number, number][] = Array.from({ length: kEff }, (_, i) => normed[Math.floor((i * n) / kEff)]);
  const assignments = new Array(n).fill(0);

  for (let iter = 0; iter < iterations; iter++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestDist = Infinity;
      for (let c = 0; c < kEff; c++) {
        const dx = normed[i][0] - centroids[c][0];
        const dy = normed[i][1] - centroids[c][1];
        const dist = dx * dx + dy * dy;
        if (dist < bestDist) {
          bestDist = dist;
          best = c;
        }
      }
      if (assignments[i] !== best) {
        assignments[i] = best;
        changed = true;
      }
    }
    const sums = Array.from({ length: kEff }, () => [0, 0, 0]);
    for (let i = 0; i < n; i++) {
      const c = assignments[i];
      sums[c][0] += normed[i][0];
      sums[c][1] += normed[i][1];
      sums[c][2] += 1;
    }
    centroids = centroids.map((prev, c) => (sums[c][2] > 0 ? [sums[c][0] / sums[c][2], sums[c][1] / sums[c][2]] : prev));
    if (!changed) break;
  }

  const denormedCentroids: [number, number][] = centroids.map(([cx, cy]) => [
    xMax > xMin ? cx * (xMax - xMin) + xMin : xMin,
    yMax > yMin ? cy * (yMax - yMin) + yMin : yMin,
  ]);
  return { assignments, centroids: denormedCentroids };
}
