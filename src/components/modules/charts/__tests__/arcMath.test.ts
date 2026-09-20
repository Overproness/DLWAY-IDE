import { describe, it, expect } from 'vitest';
import { computeDonutAngles, donutSegmentPath } from '../arcMath';

describe('computeDonutAngles', () => {
    it('splits proportionally to value and covers the full circle', () => {
        const angles = computeDonutAngles([{ id: 'a', value: 25 }, { id: 'b', value: 75 }]);
        expect(angles).toHaveLength(2);
        expect(angles[0].startAngle).toBeCloseTo(0);
        expect(angles[0].endAngle).toBeCloseTo(Math.PI / 2); // 25% of 2π
        expect(angles[1].startAngle).toBeCloseTo(Math.PI / 2);
        expect(angles[1].endAngle).toBeCloseTo(Math.PI * 2);
    });

    it('drops zero/negative slices', () => {
        const angles = computeDonutAngles([{ id: 'a', value: 10 }, { id: 'zero', value: 0 }, { id: 'neg', value: -5 }]);
        expect(angles.map((a) => a.id)).toEqual(['a']);
    });

    it('returns empty for an all-zero input', () => {
        expect(computeDonutAngles([{ id: 'a', value: 0 }])).toEqual([]);
    });

    it('a single 100% slice spans the full circle', () => {
        const angles = computeDonutAngles([{ id: 'only', value: 5 }]);
        expect(angles[0].endAngle - angles[0].startAngle).toBeCloseTo(Math.PI * 2);
    });
});

describe('donutSegmentPath', () => {
    it('produces a non-empty path string for a partial segment', () => {
        const d = donutSegmentPath(50, 50, 40, 25, 0, Math.PI);
        expect(d).toContain('M');
        expect(d).toContain('A');
    });

    it('produces a two-arc path for a full 360° segment (single arc command cannot span it)', () => {
        const d = donutSegmentPath(50, 50, 40, 25, 0, Math.PI * 2);
        const arcCount = (d.match(/A /g) || []).length;
        expect(arcCount).toBe(4); // two arcs for the outer ring + two for the inner ring
    });
});
