import { describe, it, expect } from 'vitest';
import {
    formatBytes,
    estimateCacheKey,
    shouldAutoUncheck,
    runWithConcurrencyLimit,
    aggregateSavings,
    buildPictureSnippet,
    buildSrcsetLine,
    summarizeConvertResults,
} from '../service';
import type { ConvertResultItem } from '../../../../domain/modules/imageOptimizer';

describe('formatBytes', () => {
    it('formats bytes, KB, MB, GB', () => {
        expect(formatBytes(500)).toBe('500 B');
        expect(formatBytes(2048)).toBe('2.00 KB');
        expect(formatBytes(5 * 1024 * 1024)).toBe('5.00 MB');
        expect(formatBytes(20 * 1024 * 1024 * 1024)).toBe('20.0 GB');
    });

    it('signs negative deltas without breaking unit selection', () => {
        expect(formatBytes(-500)).toBe('-500 B');
        expect(formatBytes(-2048)).toBe('-2.00 KB');
    });
});

describe('estimateCacheKey', () => {
    it('differs when any component differs', () => {
        const a = estimateCacheKey('hero.png', 'webp', 80, false);
        const b = estimateCacheKey('hero.png', 'webp', 81, false);
        const c = estimateCacheKey('hero.png', 'avif', 80, false);
        const d = estimateCacheKey('hero.png', 'webp', 80, true);
        expect(new Set([a, b, c, d]).size).toBe(4);
    });

    it('is stable for identical inputs', () => {
        expect(estimateCacheKey('hero.png', 'webp', 80, false)).toBe(estimateCacheKey('hero.png', 'webp', 80, false));
    });
});

describe('shouldAutoUncheck', () => {
    it('flags when the estimate is not smaller than the original', () => {
        expect(shouldAutoUncheck(400, 500)).toBe(true);
        expect(shouldAutoUncheck(400, 400)).toBe(true);
        expect(shouldAutoUncheck(400, 300)).toBe(false);
    });

    it('never flags when original size is unknown (0)', () => {
        expect(shouldAutoUncheck(0, 999)).toBe(false);
    });
});

describe('runWithConcurrencyLimit', () => {
    it('never runs more than `limit` tasks concurrently', async () => {
        let active = 0;
        let maxActive = 0;
        const items = [80, 10, 60, 20, 40, 5];
        await runWithConcurrencyLimit(items, 2, async (delay) => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await new Promise((r) => setTimeout(r, delay));
            active -= 1;
            return delay;
        });
        expect(maxActive).toBeLessThanOrEqual(2);
    });

    it('preserves input order in the results regardless of completion order', async () => {
        const items = [30, 5, 20, 1];
        const results = await runWithConcurrencyLimit(items, 3, async (delay) => {
            await new Promise((r) => setTimeout(r, delay));
            return delay;
        });
        expect(results).toEqual(items);
    });

    it('handles an empty item list', async () => {
        const results = await runWithConcurrencyLimit<number, number>([], 2, async (x) => x);
        expect(results).toEqual([]);
    });
});

describe('aggregateSavings', () => {
    it('sums totals and computes saved percentage', () => {
        const summary = aggregateSavings([
            { originalSize: 1000, estimatedSize: 400 },
            { originalSize: 2000, estimatedSize: 1600 },
        ]);
        expect(summary.originalTotal).toBe(3000);
        expect(summary.estimatedTotal).toBe(2000);
        expect(summary.savedBytes).toBe(1000);
        expect(summary.savedPct).toBeCloseTo(33.33, 1);
    });

    it('returns 0% saved for an empty selection', () => {
        const summary = aggregateSavings([]);
        expect(summary.savedPct).toBe(0);
    });
});

describe('buildPictureSnippet', () => {
    it('orders sources avif then webp before the fallback img', () => {
        const html = buildPictureSnippet('hero.png', { avifPath: 'hero.avif', webpPath: 'hero.webp' }, 'Hero');
        const avifIdx = html.indexOf('image/avif');
        const webpIdx = html.indexOf('image/webp');
        const imgIdx = html.indexOf('<img');
        expect(avifIdx).toBeGreaterThan(-1);
        expect(avifIdx).toBeLessThan(webpIdx);
        expect(webpIdx).toBeLessThan(imgIdx);
        expect(html).toContain('alt="Hero"');
        expect(html).toContain('src="hero.png"');
    });

    it('omits a <source> for formats that were not converted', () => {
        const html = buildPictureSnippet('hero.png', { webpPath: 'hero.webp' });
        expect(html).not.toContain('image/avif');
        expect(html).toContain('image/webp');
    });
});

describe('buildSrcsetLine', () => {
    it('sorts entries by width ascending and formats the w descriptor', () => {
        const line = buildSrcsetLine([
            { path: 'hero-960.webp', width: 960 },
            { path: 'hero-480.webp', width: 480 },
        ]);
        expect(line).toBe('hero-480.webp 480w, hero-960.webp 960w');
    });

    it('handles a single entry', () => {
        expect(buildSrcsetLine([{ path: 'hero.webp', width: 800 }])).toBe('hero.webp 800w');
    });
});

describe('summarizeConvertResults', () => {
    const originalSizes: Record<string, number> = {
        'hero.png': 1_000_000,
        'bg.jpg': 500_000,
        'logo.png': 90_000,
        'broken.png': 200_000,
    };

    it('aggregates saved bytes, skips, and errors into the banner message', () => {
        const items: ConvertResultItem[] = [
            { path: 'hero.png', format: 'webp', out_path: 'hero.webp', out_size: 400_000 },
            { path: 'bg.jpg', format: 'webp', out_path: 'bg.webp', out_size: 300_000 },
            { path: 'logo.png', format: 'webp', skipped: 'larger', out_size: 95_000 },
            { path: 'broken.png', format: 'webp', error: 'decode failed' },
        ];
        const summary = summarizeConvertResults(items, originalSizes);
        expect(summary.succeeded).toBe(2);
        expect(summary.skippedLarger).toBe(1);
        expect(summary.errored).toBe(1);
        expect(summary.savedBytes).toBe(600_000 + 200_000);
        expect(summary.message).toContain('skipped (larger)');
        expect(summary.message).toContain('1 error');
    });

    it('omits skipped/error clauses when there are none', () => {
        const items: ConvertResultItem[] = [{ path: 'hero.png', format: 'webp', out_path: 'hero.webp', out_size: 400_000 }];
        const summary = summarizeConvertResults(items, originalSizes);
        expect(summary.message).not.toContain('skipped');
        expect(summary.message).not.toContain('error');
    });
});
