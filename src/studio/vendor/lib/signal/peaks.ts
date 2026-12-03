// Peak finding as scipy.signal.find_peaks: local maxima (a flat top counts once, at its middle), then filters on height, distance,
// prominence and width, applied in that order. Prominences and widths follow peak_prominences and peak_widths.

export interface PeakOptions {
  /** Least height of a peak. */
  height?: number;
  /** Least distance between peaks, in samples. The taller one is kept. */
  distance?: number;
  /** Least prominence: how far a peak stands above the higher of the lowest points on each side before a higher peak. */
  prominence?: number;
  /** Least width at half the prominence, in samples. */
  width?: number;
}

export interface PeakInfo {
  index: number;
  height: number;
  prominence: number;
  leftBase: number;
  rightBase: number;
  /** Width at half the prominence, in samples. */
  width: number;
  leftIp: number;
  rightIp: number;
}

/** Indices of local maxima. A flat top of equal samples is one peak at its middle. */
export function localMaxima(x: ArrayLike<number>): number[] {
  const out: number[] = [];
  const last = x.length - 1;
  let i = 1;
  while (i < last) {
    if (x[i - 1] < x[i]) {
      let ahead = i + 1;
      while (ahead < last && x[ahead] === x[i]) ahead++;
      if (x[ahead] < x[i]) {
        out.push(Math.floor((i + ahead - 1) / 2));
        i = ahead;
      }
    }
    i++;
  }
  return out;
}

/** How far each peak stands out, and the bases it is measured from (scipy.signal.peak_prominences, no window limit). */
export function peakProminences(x: ArrayLike<number>, peaks: readonly number[]): { prominence: number; leftBase: number; rightBase: number }[] {
  const last = x.length - 1;
  return peaks.map((peak) => {
    let leftBase = peak;
    let leftMin = x[peak];
    for (let i = peak; i >= 0 && x[i] <= x[peak]; i--) {
      if (x[i] < leftMin) {
        leftMin = x[i];
        leftBase = i;
      }
    }
    let rightBase = peak;
    let rightMin = x[peak];
    for (let i = peak; i <= last && x[i] <= x[peak]; i++) {
      if (x[i] < rightMin) {
        rightMin = x[i];
        rightBase = i;
      }
    }
    return { prominence: x[peak] - Math.max(leftMin, rightMin), leftBase, rightBase };
  });
}

/** The width of each peak at `relHeight` of its prominence below the top, with the interpolated crossing points (scipy.signal.peak_widths). */
export function peakWidths(
  x: ArrayLike<number>,
  peaks: readonly number[],
  prominences: readonly { prominence: number; leftBase: number; rightBase: number }[],
  relHeight = 0.5,
): { width: number; leftIp: number; rightIp: number }[] {
  return peaks.map((peak, n) => {
    const { prominence, leftBase, rightBase } = prominences[n];
    const level = x[peak] - prominence * relHeight;
    let i = peak;
    while (leftBase < i && level < x[i]) i--;
    let leftIp = i;
    if (x[i] < level) leftIp += (level - x[i]) / (x[i + 1] - x[i]);
    i = peak;
    while (i < rightBase && level < x[i]) i++;
    let rightIp = i;
    if (x[i] < level) rightIp -= (level - x[i]) / (x[i - 1] - x[i]);
    return { width: rightIp - leftIp, leftIp, rightIp };
  });
}

/** Keeps the tallest peaks that are at least `distance` samples apart. */
function selectByDistance(peaks: number[], priority: number[], distance: number): boolean[] {
  const keep = new Array<boolean>(peaks.length).fill(true);
  const reach = Math.ceil(distance);
  const order = priority.map((p, i) => [p, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((e) => e[1]);
  for (let i = peaks.length - 1; i >= 0; i--) {
    const j = order[i];
    if (!keep[j]) continue;
    for (let k = j - 1; k >= 0 && peaks[j] - peaks[k] < reach; k--) keep[k] = false;
    for (let k = j + 1; k < peaks.length && peaks[k] - peaks[j] < reach; k++) keep[k] = false;
  }
  return keep;
}

/** Finds peaks and measures them. Filters apply in the order height, distance, prominence, width (as SciPy does). */
export function findPeaks(x: ArrayLike<number>, options: PeakOptions = {}): PeakInfo[] {
  let peaks = localMaxima(x);
  if (options.height !== undefined) peaks = peaks.filter((p) => x[p] >= options.height!);
  if (options.distance !== undefined && peaks.length > 1) {
    const keep = selectByDistance(peaks, peaks.map((p) => x[p]), options.distance);
    peaks = peaks.filter((_, i) => keep[i]);
  }
  let prominences = peakProminences(x, peaks);
  if (options.prominence !== undefined) {
    const keep = prominences.map((p) => p.prominence >= options.prominence!);
    peaks = peaks.filter((_, i) => keep[i]);
    prominences = prominences.filter((_, i) => keep[i]);
  }
  let widths = peakWidths(x, peaks, prominences);
  if (options.width !== undefined) {
    const keep = widths.map((w) => w.width >= options.width!);
    peaks = peaks.filter((_, i) => keep[i]);
    prominences = prominences.filter((_, i) => keep[i]);
    widths = widths.filter((_, i) => keep[i]);
  }
  return peaks.map((index, i) => ({ index, height: x[index], ...prominences[i], ...widths[i] }));
}
