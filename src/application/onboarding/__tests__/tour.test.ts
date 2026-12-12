import { describe, expect, it } from 'vitest';
import { doneMarks, markDone, markTourSeen, tourSeen } from '../tour';

const storage = () => {
    const values: Record<string, string> = {};
    return { getItem: (k: string) => values[k] ?? null, setItem: (k: string, v: string) => void (values[k] = v) };
};

describe('the tour', () => {
    it('is offered until it has been seen', () => {
        const store = storage();
        expect(tourSeen(store)).toBe(false);
        markTourSeen(store);
        expect(tourSeen(store)).toBe(true);
    });

    it('remembers what has been tried, once each', () => {
        const store = storage();
        markDone('data', store);
        markDone('data', store);
        markDone('model', store);
        expect([...doneMarks(store)]).toEqual(['data', 'model']);
    });

    it('survives a spoiled record', () => {
        const store = storage();
        store.setItem('dlway.guide.done', '{not json');
        expect(doneMarks(store).size).toBe(0);
    });
});
