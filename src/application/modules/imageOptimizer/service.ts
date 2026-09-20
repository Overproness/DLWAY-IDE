// Pure Image Optimizer helpers: byte formatting, snippet builders
// (<picture>/srcset), savings aggregation, a bounded-concurrency runner for
// the estimate queue, and the convert-summary banner text.

import type { ConvertResultItem } from '../../../domain/modules/imageOptimizer';

export function formatBytes(bytes: number): string {
    const sign = bytes < 0 ? '-' : '';
    const abs = Math.abs(bytes);
    if (abs < 1024) return `${sign}${abs} B`;
    const units = ['KB', 'MB', 'GB'];
    let value = abs / 1024;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex += 1;
    }
    return `${sign}${value.toFixed(value < 10 ? 2 : 1)} ${units[unitIndex]}`;
}

export function estimateCacheKey(path: string, format: string, quality: number, lossless: boolean): string {
    return `${path}::${format}::${quality}::${lossless}`;
}

/** Auto-unchecks a row when the estimate would grow the file — mirrors the
 * backend's `should_skip_as_larger` so the UI never suggests a bad trade. */
export function shouldAutoUncheck(originalSize: number, estimatedSize: number): boolean {
    return originalSize > 0 && estimatedSize >= originalSize;
}

/** Runs `worker` over `items` with at most `limit` in flight at once,
 * preserving input order in the returned results — the estimate queue's
 * "2 concurrent" rule, extracted so it's testable without a real panel. */
export async function runWithConcurrencyLimit<T, R>(
    items: T[],
    limit: number,
    worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let next = 0;

    async function runOne(): Promise<void> {
        while (next < items.length) {
            const index = next;
            next += 1;
            results[index] = await worker(items[index], index);
        }
    }

    const workerCount = Math.max(1, Math.min(limit, items.length));
    await Promise.all(Array.from({ length: workerCount }, () => runOne()));
    return results;
}

export interface SavingsInput {
    originalSize: number;
    estimatedSize: number;
}

export interface SavingsSummary {
    originalTotal: number;
    estimatedTotal: number;
    savedBytes: number;
    savedPct: number;
}

export function aggregateSavings(entries: SavingsInput[]): SavingsSummary {
    const originalTotal = entries.reduce((sum, e) => sum + e.originalSize, 0);
    const estimatedTotal = entries.reduce((sum, e) => sum + e.estimatedSize, 0);
    const savedBytes = originalTotal - estimatedTotal;
    const savedPct = originalTotal > 0 ? (savedBytes / originalTotal) * 100 : 0;
    return { originalTotal, estimatedTotal, savedBytes, savedPct };
}

export interface PictureSources {
    avifPath?: string;
    webpPath?: string;
}

/** `<picture>` block with sources ordered avif -> webp -> fallback, the
 * browser-preferred-format order (best compression first). */
export function buildPictureSnippet(fallbackPath: string, sources: PictureSources, alt = ''): string {
    const lines: string[] = ['<picture>'];
    if (sources.avifPath) lines.push(`  <source srcset="${sources.avifPath}" type="image/avif">`);
    if (sources.webpPath) lines.push(`  <source srcset="${sources.webpPath}" type="image/webp">`);
    lines.push(`  <img src="${fallbackPath}" alt="${alt}" loading="lazy">`);
    lines.push('</picture>');
    return lines.join('\n');
}

export interface SrcsetEntry {
    path: string;
    width: number;
}

export function buildSrcsetLine(entries: SrcsetEntry[]): string {
    return entries
        .slice()
        .sort((a, b) => a.width - b.width)
        .map((e) => `${e.path} ${e.width}w`)
        .join(', ');
}

export interface ConvertSummary {
    succeeded: number;
    skippedLarger: number;
    errored: number;
    savedBytes: number;
    message: string;
}

/** Builds the post-batch banner text, e.g. "Saved 8.7 MB across 49 files · 3
 * skipped (larger)", from the raw per-file results plus each file's original
 * size (keyed by source path — `originalSizes` comes from the scan). */
export function summarizeConvertResults(items: ConvertResultItem[], originalSizes: Record<string, number>): ConvertSummary {
    let succeeded = 0;
    let skippedLarger = 0;
    let errored = 0;
    let savedBytes = 0;

    for (const item of items) {
        if (item.error) {
            errored += 1;
            continue;
        }
        if (item.skipped === 'larger') {
            skippedLarger += 1;
            continue;
        }
        if (item.out_size != null) {
            succeeded += 1;
            const original = originalSizes[item.path] ?? 0;
            savedBytes += Math.max(0, original - item.out_size);
        }
    }

    const parts = [`Saved ${formatBytes(savedBytes)} across ${succeeded} file${succeeded === 1 ? '' : 's'}`];
    if (skippedLarger > 0) parts.push(`${skippedLarger} skipped (larger)`);
    if (errored > 0) parts.push(`${errored} error${errored === 1 ? '' : 's'}`);

    return { succeeded, skippedLarger, errored, savedBytes, message: parts.join(' · ') };
}
