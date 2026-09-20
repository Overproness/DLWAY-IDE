import { describe, it, expect } from 'vitest';
import { appendCapped, formatElapsed } from '../moduleJobUtils';

describe('appendCapped', () => {
    it('appends without truncation under the cap', () => {
        expect(appendCapped([1, 2], [3, 4], 10)).toEqual([1, 2, 3, 4]);
    });

    it('truncates to the last `max` entries when over the cap', () => {
        const prev = [1, 2, 3];
        const next = [4, 5];
        expect(appendCapped(prev, next, 3)).toEqual([3, 4, 5]);
    });

    it('handles a next batch larger than the cap alone', () => {
        expect(appendCapped([], [1, 2, 3, 4, 5], 2)).toEqual([4, 5]);
    });

    it('is a no-op append when next is empty', () => {
        expect(appendCapped([1, 2], [], 5)).toEqual([1, 2]);
    });
});

describe('formatElapsed', () => {
    it('formats sub-minute durations', () => {
        expect(formatElapsed(0)).toBe('0:00');
        expect(formatElapsed(5_000)).toBe('0:05');
        expect(formatElapsed(59_000)).toBe('0:59');
    });

    it('formats minute+ durations with zero-padded seconds', () => {
        expect(formatElapsed(60_000)).toBe('1:00');
        expect(formatElapsed(125_000)).toBe('2:05');
    });

    it('clamps negative durations to zero', () => {
        expect(formatElapsed(-500)).toBe('0:00');
    });
});
