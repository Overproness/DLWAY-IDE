import { describe, it, expect } from 'vitest';
import { CategoricalColorAssigner, assignCategoricalColors, CATEGORICAL_SLOTS } from '../categoricalColor';

describe('CategoricalColorAssigner', () => {
    it('assigns slots in fixed order as new series appear', () => {
        const a = new CategoricalColorAssigner();
        expect(a.colorFor('alpha')).toBe(CATEGORICAL_SLOTS[0]);
        expect(a.colorFor('beta')).toBe(CATEGORICAL_SLOTS[1]);
        expect(a.colorFor('gamma')).toBe(CATEGORICAL_SLOTS[2]);
    });

    it('never repaints an already-assigned series (color follows the entity, not rank)', () => {
        const a = new CategoricalColorAssigner();
        const alphaFirst = a.colorFor('alpha');
        a.colorFor('beta');
        // Re-request alpha — must still be its original slot, not re-ranked.
        expect(a.colorFor('alpha')).toBe(alphaFirst);
    });

    it('is stable when a "filter" removes and re-requests a series', () => {
        const a = new CategoricalColorAssigner();
        a.colorFor('alpha');
        a.colorFor('beta');
        a.colorFor('gamma');
        // Simulate beta being filtered out and back in — survivors keep colors.
        expect(a.colorFor('alpha')).toBe(CATEGORICAL_SLOTS[0]);
        expect(a.colorFor('gamma')).toBe(CATEGORICAL_SLOTS[2]);
        expect(a.colorFor('beta')).toBe(CATEGORICAL_SLOTS[1]);
    });

    it('folds a 9th distinct series back to the last slot instead of generating a new hue', () => {
        const a = new CategoricalColorAssigner();
        const names = Array.from({ length: 9 }, (_, i) => `series-${i}`);
        const colors = names.map((n) => a.colorFor(n));
        expect(new Set(colors.slice(0, 8)).size).toBe(8);
        expect(colors[8]).toBe(CATEGORICAL_SLOTS[7]);
    });
});

describe('assignCategoricalColors', () => {
    it('maps each name to a distinct slot for up to 8 series', () => {
        const map = assignCategoricalColors(['a', 'b', 'c']);
        expect(map.get('a')).toBe(CATEGORICAL_SLOTS[0]);
        expect(map.get('b')).toBe(CATEGORICAL_SLOTS[1]);
        expect(map.get('c')).toBe(CATEGORICAL_SLOTS[2]);
    });
});
