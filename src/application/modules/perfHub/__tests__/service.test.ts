import { describe, it, expect } from 'vitest';
import { scoreBand, scoreColor, formatBytes, moduleLabel } from '../service';

describe('scoreBand / scoreColor', () => {
    it('bands the composite score using this app-native thresholds', () => {
        expect(scoreBand(95)).toBe('good');
        expect(scoreBand(70)).toBe('average');
        expect(scoreBand(30)).toBe('poor');
    });

    it('maps bands to this app design tokens, not Lighthouse hex colors', () => {
        expect(scoreColor(95)).toBe('var(--color-accent-green)');
        expect(scoreColor(70)).toBe('var(--color-accent-yellow)');
        expect(scoreColor(30)).toBe('var(--color-accent-red)');
    });
});

describe('formatBytes', () => {
    it('formats bytes, KB, MB, GB', () => {
        expect(formatBytes(500)).toBe('500 B');
        expect(formatBytes(412 * 1024)).toBe('412.0 KB');
        expect(formatBytes(5 * 1024 * 1024)).toBe('5.00 MB');
    });
});

describe('moduleLabel', () => {
    it('maps known module ids to display names', () => {
        expect(moduleLabel('lighthouse-ci')).toBe('Lighthouse CI');
        expect(moduleLabel('bundle-analyzer')).toBe('Bundle Analyzer');
        expect(moduleLabel('image-optimizer')).toBe('Image Optimizer');
        expect(moduleLabel('cdn-configurator')).toBe('CDN Configurator');
    });

    it('falls back to the raw id for unknown modules', () => {
        expect(moduleLabel('some-unknown-module')).toBe('some-unknown-module');
    });
});
