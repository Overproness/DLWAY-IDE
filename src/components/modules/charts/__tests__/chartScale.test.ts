import { describe, it, expect } from 'vitest';
import { linearScale, niceStep, niceTicks, formatCompact, nearestIndex } from '../chartScale';

describe('linearScale', () => {
    it('maps domain to range linearly', () => {
        const scale = linearScale([0, 100], [0, 200]);
        expect(scale(0)).toBe(0);
        expect(scale(50)).toBe(100);
        expect(scale(100)).toBe(200);
    });

    it('inverts pixel positions back to domain values', () => {
        const scale = linearScale([0, 100], [0, 200]);
        expect(scale.invert(100)).toBe(50);
        expect(scale.invert(0)).toBe(0);
    });

    it('handles a zero-span domain without dividing by zero', () => {
        const scale = linearScale([5, 5], [0, 100]);
        expect(Number.isFinite(scale(5))).toBe(true);
    });
});

describe('niceStep', () => {
    it('picks round steps for common spans', () => {
        expect(niceStep(100, 5)).toBe(20);
        expect(niceStep(10, 5)).toBe(2);
        expect(niceStep(1, 5)).toBeCloseTo(0.2);
    });
});

describe('niceTicks', () => {
    it('produces ticks covering the domain on a round step', () => {
        const ticks = niceTicks(0, 97, 5);
        expect(ticks[0]).toBeLessThanOrEqual(0);
        expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(97);
        // Consecutive ticks differ by a constant step.
        const step = ticks[1] - ticks[0];
        for (let i = 2; i < ticks.length; i++) {
            expect(ticks[i] - ticks[i - 1]).toBeCloseTo(step);
        }
    });

    it('returns a single tick when min equals max', () => {
        expect(niceTicks(5, 5)).toEqual([5]);
    });
});

describe('formatCompact', () => {
    it('formats thousands/millions/billions with one decimal', () => {
        expect(formatCompact(1284)).toBe('1.3K');
        expect(formatCompact(4_200_000)).toBe('4.2M');
        expect(formatCompact(2_500_000_000)).toBe('2.5B');
    });

    it('leaves small numbers as-is', () => {
        expect(formatCompact(42)).toBe('42');
        expect(formatCompact(3.5)).toBe('3.5');
    });
});

describe('nearestIndex', () => {
    it('finds the exact match', () => {
        expect(nearestIndex([0, 10, 20, 30], 20)).toBe(2);
    });

    it('finds the nearest value between two points', () => {
        expect(nearestIndex([0, 10, 20, 30], 24)).toBe(2);
        expect(nearestIndex([0, 10, 20, 30], 26)).toBe(3);
    });

    it('clamps to the ends', () => {
        expect(nearestIndex([0, 10, 20], -5)).toBe(0);
        expect(nearestIndex([0, 10, 20], 100)).toBe(2);
    });

    it('returns -1 for an empty array', () => {
        expect(nearestIndex([], 5)).toBe(-1);
    });
});
