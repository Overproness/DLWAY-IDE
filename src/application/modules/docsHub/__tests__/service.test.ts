import { describe, it, expect } from 'vitest';
import { AREA_LABELS, AREA_MODULE_ID, scoreColor } from '../service';

describe('AREA_LABELS / AREA_MODULE_ID', () => {
    it('every scored area (from docs_hub.rs) has a label', () => {
        for (const area of ['api', 'code', 'runbooks', 'onboarding', 'wiki', 'basics']) {
            expect(AREA_LABELS[area]).toBeTruthy();
        }
    });

    it('basics has no owning module (it is Docs Hub\'s own check)', () => {
        expect(AREA_MODULE_ID.basics).toBeUndefined();
    });

    it('every other area maps to a real catalog module id', () => {
        for (const area of ['api', 'code', 'runbooks', 'onboarding', 'wiki']) {
            expect(AREA_MODULE_ID[area]).toBeTruthy();
        }
    });
});

describe('scoreColor', () => {
    it('is green at/above 80, yellow in the middle band, red below 50', () => {
        expect(scoreColor(95)).toBe(scoreColor(80));
        expect(scoreColor(79)).toBe(scoreColor(50));
        expect(scoreColor(49)).toBe(scoreColor(0));
        expect(scoreColor(80)).not.toBe(scoreColor(50));
        expect(scoreColor(50)).not.toBe(scoreColor(0));
    });
});
