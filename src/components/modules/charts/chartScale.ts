// Pure scale/axis-tick math shared by every chart in the kit.

export interface LinearScale {
    (value: number): number;
    invert(pixel: number): number;
    domain: [number, number];
    range: [number, number];
}

export function linearScale(domain: [number, number], range: [number, number]): LinearScale {
    const [d0, d1] = domain;
    const [r0, r1] = range;
    const span = d1 - d0 || 1;
    const scale = ((value: number) => r0 + ((value - d0) / span) * (r1 - r0)) as LinearScale;
    scale.invert = (pixel: number) => d0 + ((pixel - r0) / (r1 - r0)) * span;
    scale.domain = domain;
    scale.range = range;
    return scale;
}

/**
 * Picks a "nice" tick step (1/2/5 × 10^n) for an axis spanning `span` over
 * roughly `targetCount` ticks — the same heuristic D3/most charting libs
 * use, so ticks land on round numbers (0 / 1,000 / 2,000) instead of
 * arbitrary fractions.
 */
export function niceStep(span: number, targetCount = 5): number {
    if (span <= 0) return 1;
    const rough = span / Math.max(1, targetCount);
    const magnitude = 10 ** Math.floor(Math.log10(rough));
    const residual = rough / magnitude;
    let step: number;
    if (residual < 1.5) step = 1;
    else if (residual < 3) step = 2;
    else if (residual < 7) step = 5;
    else step = 10;
    return step * magnitude;
}

/** Generates tick values covering [min, max] on a nice step, inclusive. */
export function niceTicks(min: number, max: number, targetCount = 5): number[] {
    if (min === max) return [min];
    const step = niceStep(max - min, targetCount);
    const start = Math.floor(min / step) * step;
    const end = Math.ceil(max / step) * step;
    const ticks: number[] = [];
    for (let v = start; v <= end + step * 1e-9; v += step) {
        // Round away floating-point noise (e.g. 0.30000000000000004).
        ticks.push(Math.round(v / step) * step);
    }
    return ticks;
}

/** Formats large numbers compactly: 1284 → "1.3K", 4200000 → "4.2M". */
export function formatCompact(n: number): string {
    const abs = Math.abs(n);
    if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
    if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (abs >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return Number.isInteger(n) ? `${n}` : n.toFixed(1);
}

/** Finds the index of the nearest value in a sorted-by-x array to a target x. */
export function nearestIndex(xs: number[], target: number): number {
    if (xs.length === 0) return -1;
    let lo = 0;
    let hi = xs.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (xs[mid] < target) lo = mid + 1;
        else hi = mid;
    }
    if (lo > 0 && Math.abs(xs[lo - 1] - target) <= Math.abs(xs[lo] - target)) return lo - 1;
    return lo;
}
