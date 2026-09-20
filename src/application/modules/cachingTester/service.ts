// Pure Caching Tester helpers: the dashboard's rolling sample window,
// TTL-histogram/big-key derivation from a scanned keyspace page, bench-run
// comparison, and a client-side mirror of the backend's Raw-console
// allowlist (so blocked commands are disabled before the round-trip, not
// just rejected after).

import type { BenchResult, CacheStats, KeyInfo } from '../../../domain/modules/cachingTester';

export function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB'];
    let value = bytes / 1024;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex += 1;
    }
    return `${value.toFixed(value < 10 ? 2 : 1)} ${units[unitIndex]}`;
}

export function formatOpsPerSec(ops: number): string {
    if (ops < 1000) return `${ops.toFixed(0)}/s`;
    if (ops < 1_000_000) return `${(ops / 1000).toFixed(1)}K/s`;
    return `${(ops / 1_000_000).toFixed(1)}M/s`;
}

export function formatPct(ratio: number): string {
    return `${(ratio * 100).toFixed(1)}%`;
}

export function formatLatencyMs(ms: number): string {
    if (ms < 1) return `${(ms * 1000).toFixed(0)}µs`;
    return `${ms.toFixed(ms < 10 ? 2 : 1)}ms`;
}

/** Appends a sample to a rolling window buffer capped at `max` entries —
 * the dashboard's "last 150 samples" chart window. */
export function pushSample<T>(buffer: T[], sample: T, max = 150): T[] {
    const next = [...buffer, sample];
    return next.length > max ? next.slice(next.length - max) : next;
}

export interface TtlBucket {
    label: string;
    count: number;
}

const TTL_BUCKET_LABELS = ['<60s', '1-5m', '5m-1h', '>1h', 'no ttl'] as const;

/** Buckets a scanned page's keys by TTL. Redis convention: `-1` = no
 * expiry, `-2` = key doesn't exist (shouldn't appear in a fresh scan page,
 * but excluded defensively rather than mis-bucketed). */
export function ttlHistogram(keys: KeyInfo[]): TtlBucket[] {
    const counts = new Map<string, number>(TTL_BUCKET_LABELS.map((l) => [l, 0]));
    for (const k of keys) {
        if (k.ttl === -2) continue;
        let label: (typeof TTL_BUCKET_LABELS)[number];
        if (k.ttl === -1) label = 'no ttl';
        else if (k.ttl < 60) label = '<60s';
        else if (k.ttl < 300) label = '1-5m';
        else if (k.ttl < 3600) label = '5m-1h';
        else label = '>1h';
        counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return TTL_BUCKET_LABELS.map((label) => ({ label, count: counts.get(label) ?? 0 }));
}

/** Top-N keys by size — the "big key finder", sample-scoped (only ever
 * over whatever page(s) have been scanned so far, never a full keyspace
 * scan by default). */
export function topKeysBySize(keys: KeyInfo[], n = 10): KeyInfo[] {
    return [...keys]
        .filter((k) => k.size != null)
        .sort((a, b) => (b.size ?? 0) - (a.size ?? 0))
        .slice(0, n);
}

export interface BenchDiff {
    hitRatioDelta: number;
    opsPerSecDelta: number;
    p50Delta: number;
    p95Delta: number;
    p99Delta: number;
    evictionsDelta: number;
}

/** Diffs two bench runs (e.g. "TTL 60s" vs "TTL 300s") for the compare view. */
export function diffBenchResults(before: BenchResult, after: BenchResult): BenchDiff {
    return {
        hitRatioDelta: after.hit_ratio - before.hit_ratio,
        opsPerSecDelta: after.ops_per_sec - before.ops_per_sec,
        p50Delta: after.p50 - before.p50,
        p95Delta: after.p95 - before.p95,
        p99Delta: after.p99 - before.p99,
        evictionsDelta: after.evictions - before.evictions,
    };
}

/** Mirrors the backend's Raw-console allowlist (caching_tester.rs
 * `is_raw_command_allowed`) so the UI can gray out blocked commands before
 * the round-trip, not just show an error after. Keep in sync with the
 * backend by hand — there is no codegen between the two. */
export function isRawCommandAllowed(argv: string[]): boolean {
    const cmd = argv[0];
    if (!cmd) return false;
    switch (cmd.toUpperCase()) {
        case 'INFO':
        case 'DBSIZE':
        case 'SCAN':
        case 'TYPE':
        case 'TTL':
        case 'OBJECT':
        case 'LATENCY':
            return true;
        case 'MEMORY':
            return (argv[1] ?? '').toUpperCase() === 'USAGE';
        case 'SLOWLOG':
            return (argv[1] ?? '').toUpperCase() === 'GET';
        case 'CONFIG':
            return (argv[1] ?? '').toUpperCase() === 'GET';
        default:
            return false;
    }
}

/** Sparkline-friendly extraction of one numeric field across a stats
 * sample window. */
export function extractSeries(samples: CacheStats[], field: keyof Pick<CacheStats, 'hit_ratio' | 'ops_per_sec' | 'mem_used' | 'clients'>): number[] {
    return samples.map((s) => s[field]);
}
