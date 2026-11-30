import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beginLoadingSplash, useLoadingSplash } from '../loadingSplash';

const visible = () => useLoadingSplash.getState().visible;

describe('loadingSplash', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
        vi.runAllTimers();
        vi.useRealTimers();
    });

    it('never shows for a task that finishes quickly', () => {
        const task = beginLoadingSplash('Opening…');
        vi.advanceTimersByTime(100);
        task.end();
        vi.advanceTimersByTime(1000);
        expect(visible()).toBe(false);
    });

    it('shows after the delay and stays for the minimum time', () => {
        const task = beginLoadingSplash('Opening…');
        vi.advanceTimersByTime(300);
        expect(visible()).toBe(true);

        task.end();
        vi.advanceTimersByTime(100);
        expect(visible()).toBe(true); // held for MIN_VISIBLE_MS
        vi.advanceTimersByTime(500);
        expect(visible()).toBe(false);
    });

    it('stays visible while any task is still running', () => {
        const a = beginLoadingSplash('A');
        const b = beginLoadingSplash('B');
        vi.advanceTimersByTime(400);
        a.end();
        vi.advanceTimersByTime(2000);
        expect(visible()).toBe(true);
        expect(useLoadingSplash.getState().tasks.map(t => t.label)).toEqual(['B']);
        b.end();
        vi.advanceTimersByTime(1000);
        expect(visible()).toBe(false);
    });

    it('auto-ends a task that never settles', () => {
        beginLoadingSplash('Hung');
        vi.advanceTimersByTime(30_000 + 1000);
        expect(useLoadingSplash.getState().tasks).toHaveLength(0);
        expect(visible()).toBe(false);
    });
});
