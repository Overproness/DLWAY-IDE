// Fixed-order categorical color assignment (dataviz skill §color-formula).
// Series get slots 1..N in the order they first appear — never cycled,
// never re-assigned when a filter changes which series are visible (color
// follows the entity, never its rank).

export const CATEGORICAL_SLOTS = [
    'var(--chart-cat-1)',
    'var(--chart-cat-2)',
    'var(--chart-cat-3)',
    'var(--chart-cat-4)',
    'var(--chart-cat-5)',
    'var(--chart-cat-6)',
    'var(--chart-cat-7)',
    'var(--chart-cat-8)',
] as const;

/**
 * Assigns each series name a stable categorical color from a persistent
 * map, so re-renders (and filters that hide some series) never repaint the
 * survivors. A 9th distinct series folds back to slot 8 (documented — real
 * 9+-series charts should use small multiples or composite encoding
 * instead, per the skill's "never a generated hue" rule).
 */
export class CategoricalColorAssigner {
    private assigned = new Map<string, string>();
    private next = 0;

    colorFor(seriesName: string): string {
        const existing = this.assigned.get(seriesName);
        if (existing) return existing;
        const slot = CATEGORICAL_SLOTS[Math.min(this.next, CATEGORICAL_SLOTS.length - 1)];
        this.assigned.set(seriesName, slot);
        this.next += 1;
        return slot;
    }
}

/** Stateless variant for a known, fixed list of series names (common case). */
export function assignCategoricalColors(seriesNames: string[]): Map<string, string> {
    const assigner = new CategoricalColorAssigner();
    const out = new Map<string, string>();
    for (const name of seriesNames) {
        out.set(name, assigner.colorFor(name));
    }
    return out;
}
