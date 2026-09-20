import { describe, it, expect } from 'vitest';
import { squarify } from '../squarify';

describe('squarify', () => {
    it('returns no rects for an empty input', () => {
        expect(squarify([], 0, 0, 100, 100)).toEqual([]);
    });

    it('drops zero/negative-value items', () => {
        const rects = squarify(
            [{ id: 'a', value: 10 }, { id: 'zero', value: 0 }, { id: 'neg', value: -5 }],
            0, 0, 100, 100,
        );
        expect(rects.map((r) => r.id)).toEqual(['a']);
    });

    it('a single item fills the whole rectangle', () => {
        const rects = squarify([{ id: 'only', value: 42 }], 0, 0, 100, 50);
        expect(rects).toHaveLength(1);
        expect(rects[0].width).toBeCloseTo(100);
        expect(rects[0].height).toBeCloseTo(50);
    });

    it('total rect area equals the input rectangle area (values normalized correctly)', () => {
        const items = [
            { id: 'a', value: 6 },
            { id: 'b', value: 6 },
            { id: 'c', value: 4 },
            { id: 'd', value: 3 },
            { id: 'e', value: 2 },
            { id: 'f', value: 2 },
            { id: 'g', value: 1 },
        ];
        const rects = squarify(items, 0, 0, 600, 400);
        const totalArea = rects.reduce((s, r) => s + r.width * r.height, 0);
        expect(totalArea).toBeCloseTo(600 * 400, 0);
    });

    it('every rect stays within the bounding box', () => {
        const items = [
            { id: 'a', value: 50 }, { id: 'b', value: 30 }, { id: 'c', value: 20 },
            { id: 'd', value: 15 }, { id: 'e', value: 5 },
        ];
        const x = 10, y = 20, w = 300, h = 200;
        const rects = squarify(items, x, y, w, h);
        for (const r of rects) {
            expect(r.x).toBeGreaterThanOrEqual(x - 1e-6);
            expect(r.y).toBeGreaterThanOrEqual(y - 1e-6);
            expect(r.x + r.width).toBeLessThanOrEqual(x + w + 1e-6);
            expect(r.y + r.height).toBeLessThanOrEqual(y + h + 1e-6);
        }
    });

    it('larger values get larger areas', () => {
        const rects = squarify(
            [{ id: 'big', value: 90 }, { id: 'small', value: 10 }],
            0, 0, 100, 100,
        );
        const big = rects.find((r) => r.id === 'big')!;
        const small = rects.find((r) => r.id === 'small')!;
        expect(big.width * big.height).toBeGreaterThan(small.width * small.height);
    });

    it('handles zero width or height gracefully', () => {
        expect(squarify([{ id: 'a', value: 1 }], 0, 0, 0, 100)).toEqual([]);
        expect(squarify([{ id: 'a', value: 1 }], 0, 0, 100, 0)).toEqual([]);
    });
});
