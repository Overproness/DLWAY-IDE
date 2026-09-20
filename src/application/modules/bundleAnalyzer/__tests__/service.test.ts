import { describe, it, expect } from 'vitest';
import {
    formatBytes,
    matchGlob,
    evaluateBudgets,
    chunkToTreemapItems,
    normalizeHashedStem,
    diffSnapshots,
    buildWebpackStatsJobSpec,
    VITE_VISUALIZER_SNIPPET,
} from '../service';
import type { BundleAnalysis, BundleChunk, BundleSnapshot } from '../../../../domain/modules/bundleAnalyzer';

describe('formatBytes', () => {
    it('formats bytes, KB, MB, GB', () => {
        expect(formatBytes(500)).toBe('500 B');
        expect(formatBytes(2048)).toBe('2.00 KB');
        expect(formatBytes(5 * 1024 * 1024)).toBe('5.00 MB');
        expect(formatBytes(20 * 1024 * 1024 * 1024)).toBe('20.0 GB');
    });
});

describe('matchGlob', () => {
    it('matches * within a segment', () => {
        expect(matchGlob('dist/assets/*.js', 'dist/assets/main.js')).toBe(true);
        expect(matchGlob('dist/assets/*.js', 'dist/assets/sub/main.js')).toBe(false);
    });

    it('matches ** across segments', () => {
        expect(matchGlob('dist/**/*.js', 'dist/assets/sub/main.js')).toBe(true);
    });

    it('matches ? for a single character', () => {
        expect(matchGlob('main.???', 'main.js1')).toBe(true);
        expect(matchGlob('main.???', 'main.j')).toBe(false);
    });

    it('does not match unrelated paths', () => {
        expect(matchGlob('dist/assets/*.js', 'src/index.ts')).toBe(false);
    });

    it('escapes regex-significant characters in literal segments', () => {
        expect(matchGlob('dist/main.js', 'dist/main.js')).toBe(true);
        expect(matchGlob('dist/main.js', 'distXmainXjs')).toBe(false);
    });
});

describe('evaluateBudgets', () => {
    const analysis: BundleAnalysis = {
        source: { kind: 'dist-scan', path: 'dist' },
        totals: { raw: 0, gzip: 0, files: 0 },
        chunks: [
            {
                id: 'main',
                name: 'main',
                raw: 0,
                gzip: 0,
                initial: true,
                modules: [
                    { path: 'dist/assets/main.js', raw: 500 * 1024, gzip: 200 * 1024, chunk_id: 'main', first_party: true, estimated: false },
                    { path: 'dist/assets/vendor.js', raw: 100 * 1024, gzip: 50 * 1024, chunk_id: 'main', first_party: false, estimated: false },
                ],
            },
        ],
        duplicates: [],
    };

    it('passes when total matched gzip size is under the limit', () => {
        const results = evaluateBudgets(analysis, [{ pattern: 'dist/assets/vendor.js', metric: 'gzip', limit_kb: 100 }]);
        expect(results[0].passed).toBe(true);
        expect(results[0].actualBytes).toBe(50 * 1024);
    });

    it('fails when total matched size exceeds the limit', () => {
        const results = evaluateBudgets(analysis, [{ pattern: 'dist/assets/*.js', metric: 'gzip', limit_kb: 100 }]);
        expect(results[0].passed).toBe(false);
        expect(results[0].matchedFiles).toBe(2);
    });

    it('passes trivially (no files) when the pattern matches nothing', () => {
        const results = evaluateBudgets(analysis, [{ pattern: 'dist/nomatch/*.js', metric: 'raw', limit_kb: 1 }]);
        expect(results[0].passed).toBe(true);
        expect(results[0].matchedFiles).toBe(0);
    });
});

describe('chunkToTreemapItems', () => {
    it('colors first-party, external, and asset modules distinctly', () => {
        const chunk: BundleChunk = {
            id: 'c',
            name: 'c',
            raw: 0,
            gzip: 0,
            initial: false,
            modules: [
                { path: 'src/app.ts', raw: 100, chunk_id: 'c', first_party: true, estimated: false },
                { path: 'node_modules/react/index.js', raw: 200, chunk_id: 'c', first_party: false, estimated: false },
                { path: 'dist/logo.png', raw: 50, chunk_id: 'c', first_party: true, estimated: false },
            ],
        };
        const items = chunkToTreemapItems(chunk);
        const firstParty = items.find((i) => i.id === 'src/app.ts')!;
        const external = items.find((i) => i.id === 'node_modules/react/index.js')!;
        const asset = items.find((i) => i.id === 'dist/logo.png')!;
        expect(firstParty.color).not.toBe(external.color);
        expect(asset.color).not.toBe(firstParty.color);
    });

    it('excludes zero-size modules', () => {
        const chunk: BundleChunk = { id: 'c', name: 'c', raw: 0, gzip: 0, initial: false, modules: [{ path: 'empty.js', raw: 0, chunk_id: 'c', first_party: true, estimated: false }] };
        expect(chunkToTreemapItems(chunk)).toHaveLength(0);
    });
});

describe('normalizeHashedStem', () => {
    it('matches the backend normalization exactly', () => {
        expect(normalizeHashedStem('main.a1b2c3.js')).toBe('main.*.js');
        expect(normalizeHashedStem('plain.js')).toBe('plain.js');
    });
});

describe('diffSnapshots', () => {
    const before: BundleSnapshot = {
        at: '2026-01-01T00:00:00Z',
        totals: { raw: 0, gzip: 0, files: 0 },
        chunks: [],
        top_modules: [
            { path: 'a.js', gzip: 100 },
            { path: 'b.js', gzip: 200 },
            { path: 'c.js', gzip: 50 },
        ],
    };
    const after: BundleSnapshot = {
        at: '2026-01-02T00:00:00Z',
        totals: { raw: 0, gzip: 0, files: 0 },
        chunks: [],
        top_modules: [
            { path: 'a.js', gzip: 100 },
            { path: 'b.js', gzip: 350 },
            { path: 'd.js', gzip: 40 },
        ],
    };

    it('classifies added, removed, grown, and unchanged modules', () => {
        const diff = diffSnapshots(before, after);
        const byPath = new Map(diff.map((d) => [d.path, d]));
        expect(byPath.get('a.js')?.status).toBe('unchanged');
        expect(byPath.get('b.js')?.status).toBe('grown');
        expect(byPath.get('c.js')?.status).toBe('removed');
        expect(byPath.get('d.js')?.status).toBe('added');
    });

    it('sorts by absolute delta descending', () => {
        const diff = diffSnapshots(before, after);
        const deltas = diff.map((d) => Math.abs(d.delta));
        expect(deltas).toEqual([...deltas].sort((a, b) => b - a));
        expect(diff[0].path).toBe('b.js');
    });
});

describe('buildWebpackStatsJobSpec', () => {
    it('builds an allowlisted npx job targeting the workspace root', () => {
        const spec = buildWebpackStatsJobSpec('/repo');
        expect(spec.program).toBe('npx');
        expect(spec.cwd).toBe('/repo');
        expect(spec.args).toContain('webpack');
    });
});

describe('VITE_VISUALIZER_SNIPPET', () => {
    it('mentions the plugin package and json output', () => {
        expect(VITE_VISUALIZER_SNIPPET).toContain('rollup-plugin-visualizer');
        expect(VITE_VISUALIZER_SNIPPET).toContain('stats.json');
    });
});
