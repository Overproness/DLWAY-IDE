import { describe, expect, it } from 'vitest';
import { parseUiScale, stepUiScale, percentOf } from '../uiScale';

describe('interface scale', () => {
    it('reads stored values safely', () => {
        expect(parseUiScale('1.25')).toBe(1.25);
        expect(parseUiScale('nonsense')).toBe(1);
        expect(parseUiScale(null)).toBe(1);
        expect(parseUiScale(9)).toBe(2);
        expect(parseUiScale(0.1)).toBe(0.7);
    });
    it('steps through the presets and stops at the ends', () => {
        expect(stepUiScale(1, 1)).toBe(1.1);
        expect(stepUiScale(1.15, 1)).toBe(1.2);
        expect(stepUiScale(1.15, -1)).toBe(1.1);
        expect(stepUiScale(0.8, -1)).toBe(0.8);
        expect(stepUiScale(1.75, 1)).toBe(1.75);
        expect(percentOf(1.1)).toBe('110%');
    });
});
