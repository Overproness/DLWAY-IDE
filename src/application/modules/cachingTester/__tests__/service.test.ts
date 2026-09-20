import { describe, it, expect } from 'vitest';
import {
    formatBytes,
    formatOpsPerSec,
    formatPct,
    formatLatencyMs,
    pushSample,
    ttlHistogram,
    topKeysBySize,
    diffBenchResults,
    isRawCommandAllowed,
    extractSeries,
} from '../service';
import type { BenchResult, CacheStats, KeyInfo, Workload } from '../../../../domain/modules/cachingTester';

describe('formatBytes', () => {
    it('formats bytes, KB, MB, GB', () => {
        expect(formatBytes(500)).toBe('500 B');
        expect(formatBytes(2048)).toBe('2.00 KB');
        expect(formatBytes(5 * 1024 * 1024)).toBe('5.00 MB');
    });
});

describe('formatOpsPerSec', () => {
    it('scales to K/s and M/s', () => {
        expect(formatOpsPerSec(500)).toBe('500/s');
        expect(formatOpsPerSec(3410)).toBe('3.4K/s');
        expect(formatOpsPerSec(2_500_000)).toBe('2.5M/s');
    });
});

describe('formatPct', () => {
    it('formats a ratio as a percentage with one decimal', () => {
        expect(formatPct(0.942)).toBe('94.2%');
        expect(formatPct(0)).toBe('0.0%');
    });
});

describe('formatLatencyMs', () => {
    it('switches to microseconds under 1ms', () => {
        expect(formatLatencyMs(0.5)).toBe('500µs');
        expect(formatLatencyMs(0.9)).toBe('900µs');
    });

    it('formats millisecond-scale values', () => {
        expect(formatLatencyMs(1.234)).toBe('1.23ms');
        expect(formatLatencyMs(42)).toBe('42.0ms');
    });
});

describe('pushSample', () => {
    it('appends and caps the buffer at max entries', () => {
        let buf: number[] = [];
        for (let i = 0; i < 5; i++) buf = pushSample(buf, i, 3);
        expect(buf).toEqual([2, 3, 4]);
    });

    it('does not truncate when under the cap', () => {
        const buf = pushSample([1, 2], 3, 150);
        expect(buf).toEqual([1, 2, 3]);
    });
});

function key(overrides: Partial<KeyInfo>): KeyInfo {
    return { key: 'k', type: 'string', ttl: -1, size: null, idle: null, ...overrides };
}

describe('ttlHistogram', () => {
    it('buckets keys into the expected ranges', () => {
        const keys = [
            key({ ttl: 30 }),
            key({ ttl: 200 }),
            key({ ttl: 1800 }),
            key({ ttl: 7200 }),
            key({ ttl: -1 }),
            key({ ttl: -2 }), // excluded — doesn't exist
        ];
        const hist = ttlHistogram(keys);
        const byLabel = Object.fromEntries(hist.map((b) => [b.label, b.count]));
        expect(byLabel['<60s']).toBe(1);
        expect(byLabel['1-5m']).toBe(1);
        expect(byLabel['5m-1h']).toBe(1);
        expect(byLabel['>1h']).toBe(1);
        expect(byLabel['no ttl']).toBe(1);
        const total = hist.reduce((s, b) => s + b.count, 0);
        expect(total).toBe(5); // the -2 entry is excluded
    });

    it('returns all-zero buckets for an empty page', () => {
        const hist = ttlHistogram([]);
        expect(hist.every((b) => b.count === 0)).toBe(true);
    });
});

describe('topKeysBySize', () => {
    it('sorts by size descending and caps at n', () => {
        const keys = [key({ key: 'a', size: 100 }), key({ key: 'b', size: 500 }), key({ key: 'c', size: 50 }), key({ key: 'd', size: null })];
        const top = topKeysBySize(keys, 2);
        expect(top.map((k) => k.key)).toEqual(['b', 'a']);
    });
});

function bench(overrides: Partial<BenchResult>): BenchResult {
    const workload: Workload = { keys: 100, value_bytes: 64, read_pct: 90, ttl_secs: 60, concurrency: 8, duration_secs: 10 };
    return { hit_ratio: 0.8, ops_per_sec: 1000, p50: 1, p95: 2, p99: 3, evictions: 0, started_at: '2026-01-01T00:00:00Z', workload, ...overrides };
}

describe('diffBenchResults', () => {
    it('computes deltas between two runs', () => {
        const before = bench({ hit_ratio: 0.7, ops_per_sec: 800, p95: 5 });
        const after = bench({ hit_ratio: 0.9, ops_per_sec: 1200, p95: 3 });
        const diff = diffBenchResults(before, after);
        expect(diff.hitRatioDelta).toBeCloseTo(0.2, 5);
        expect(diff.opsPerSecDelta).toBe(400);
        expect(diff.p95Delta).toBe(-2);
    });
});

describe('isRawCommandAllowed', () => {
    it('permits read-only diagnostics case-insensitively', () => {
        expect(isRawCommandAllowed(['INFO'])).toBe(true);
        expect(isRawCommandAllowed(['info'])).toBe(true);
        expect(isRawCommandAllowed(['MEMORY', 'USAGE', 'foo'])).toBe(true);
        expect(isRawCommandAllowed(['config', 'get', 'maxmemory'])).toBe(true);
        expect(isRawCommandAllowed(['SLOWLOG', 'GET'])).toBe(true);
    });

    it('blocks writes and dangerous subcommands', () => {
        expect(isRawCommandAllowed(['DEL', 'foo'])).toBe(false);
        expect(isRawCommandAllowed(['FLUSHALL'])).toBe(false);
        expect(isRawCommandAllowed(['CONFIG', 'SET', 'x', 'y'])).toBe(false);
        expect(isRawCommandAllowed(['MEMORY', 'DOCTOR'])).toBe(false);
        expect(isRawCommandAllowed(['SLOWLOG', 'RESET'])).toBe(false);
        expect(isRawCommandAllowed([])).toBe(false);
    });
});

describe('extractSeries', () => {
    it('pulls one numeric field across a sample window', () => {
        const samples: CacheStats[] = [
            { hits: 1, misses: 0, hit_ratio: 0.5, ops_per_sec: 10, mem_used: 100, mem_peak: 200, fragmentation: 1.0, evicted: 0, expired: 0, clients: 1, at: 'a' },
            { hits: 2, misses: 0, hit_ratio: 0.8, ops_per_sec: 20, mem_used: 150, mem_peak: 200, fragmentation: 1.1, evicted: 0, expired: 0, clients: 1, at: 'b' },
        ];
        expect(extractSeries(samples, 'hit_ratio')).toEqual([0.5, 0.8]);
        expect(extractSeries(samples, 'mem_used')).toEqual([100, 150]);
    });
});
