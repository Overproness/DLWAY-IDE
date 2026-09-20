// Pure Bundle Analyzer helpers: byte formatting, a small glob matcher for
// budget patterns (shared logic — no new dependency), budget evaluation,
// and chunk→treemap-item mapping.

import type { BudgetRule, BundleAnalysis, BundleChunk, BundleSnapshot } from '../../../domain/modules/bundleAnalyzer';
import type { JobSpec } from '../../../domain/modules/jobs';

// Structurally compatible with the chart kit's TreemapItem (components/modules/charts)
// without importing it here — application services shape data for presentational
// components, they don't depend on them.
export interface TreemapItemShape {
    id: string;
    value: number;
    label: string;
    color?: string;
    meta?: string;
}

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

/** Minimal glob matcher supporting `*` (any run within a segment... actually any chars), `**` (any chars incl. `/`), and `?` (one char). */
export function matchGlob(pattern: string, value: string): boolean {
    let regexStr = '';
    let i = 0;
    while (i < pattern.length) {
        const c = pattern[i];
        if (c === '*') {
            if (pattern[i + 1] === '*') {
                regexStr += '.*';
                i += 2;
            } else {
                regexStr += '[^/]*';
                i += 1;
            }
        } else if (c === '?') {
            regexStr += '.';
            i += 1;
        } else {
            regexStr += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
            i += 1;
        }
    }
    return new RegExp(`^${regexStr}$`).test(value);
}

export interface BudgetResult {
    rule: BudgetRule;
    actualBytes: number;
    passed: boolean;
    matchedFiles: number;
}

/** Evaluates budgets against every file across all chunks' modules (path matched against the pattern). */
export function evaluateBudgets(analysis: BundleAnalysis, rules: BudgetRule[]): BudgetResult[] {
    const allModules = analysis.chunks.flatMap((c) => c.modules);
    return rules.map((rule) => {
        const matched = allModules.filter((m) => matchGlob(rule.pattern, m.path));
        const actualBytes = matched.reduce((sum, m) => {
            const value = rule.metric === 'gzip' ? (m.gzip ?? 0) : m.raw;
            return sum + value;
        }, 0);
        const limitBytes = rule.limit_kb * 1024;
        return { rule, actualBytes, passed: matched.length === 0 || actualBytes <= limitBytes, matchedFiles: matched.length };
    });
}

/** Builds treemap items for a chunk's modules, colored by first-party/node_modules/asset. */
export function chunkToTreemapItems(chunk: BundleChunk): TreemapItemShape[] {
    return chunk.modules
        .filter((m) => m.raw > 0)
        .map((m) => {
            const isAsset = /\.(css|png|jpg|jpeg|svg|woff2?|gif)$/.test(m.path);
            const color = isAsset ? 'var(--chart-cat-3)' : m.first_party ? 'var(--chart-cat-4)' : 'var(--chart-cat-1)';
            const label = m.path.split('/').pop() ?? m.path;
            return {
                id: m.path,
                value: m.raw,
                label,
                color,
                meta: `${formatBytes(m.raw)} raw${m.gzip != null ? ` · ${formatBytes(m.gzip)} gzip${m.estimated ? ' (est.)' : ''}` : ''}`,
            };
        });
}

/** Normalizes a hashed filename stem the same way the backend does, for any
 * client-side chart series keying that needs to match snapshot chunk names. */
export function normalizeHashedStem(name: string): string {
    return name.replace(/[.-][0-9a-fA-F]{6,}(\.\w+)$/, '.*$1');
}

export interface SnapshotDiffEntry {
    path: string;
    beforeGzip: number;
    afterGzip: number;
    delta: number;
    status: 'added' | 'removed' | 'grown' | 'shrunk' | 'unchanged';
}

/** Diffs two snapshots' top-module lists by path, sorted by |Δ gzip| descending. */
export function diffSnapshots(before: BundleSnapshot, after: BundleSnapshot): SnapshotDiffEntry[] {
    const beforeMap = new Map(before.top_modules.map((m) => [m.path, m.gzip]));
    const afterMap = new Map(after.top_modules.map((m) => [m.path, m.gzip]));
    const paths = new Set([...beforeMap.keys(), ...afterMap.keys()]);

    const entries: SnapshotDiffEntry[] = [];
    for (const path of paths) {
        const beforeGzip = beforeMap.get(path) ?? 0;
        const afterGzip = afterMap.get(path) ?? 0;
        const delta = afterGzip - beforeGzip;
        let status: SnapshotDiffEntry['status'];
        if (!beforeMap.has(path)) status = 'added';
        else if (!afterMap.has(path)) status = 'removed';
        else if (delta > 0) status = 'grown';
        else if (delta < 0) status = 'shrunk';
        else status = 'unchanged';
        entries.push({ path, beforeGzip, afterGzip, delta, status });
    }

    return entries.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}

/** Builds a module-job spec that runs a webpack stats build with profiling enabled. */
export function buildWebpackStatsJobSpec(root: string): Omit<JobSpec, 'module_id'> {
    return {
        label: 'Bundle Analyzer: generate webpack stats',
        program: 'npx',
        args: ['webpack', '--profile', '--json=dist/stats.json'],
        cwd: root,
    };
}

/** Copy-paste snippet for enabling rollup-plugin-visualizer in a Vite/Rollup config. */
export const VITE_VISUALIZER_SNIPPET = `// npm install --save-dev rollup-plugin-visualizer
import { visualizer } from 'rollup-plugin-visualizer';

export default {
  plugins: [
    // ...your existing plugins
    visualizer({ filename: 'dist/stats.json', json: true, gzipSize: true }),
  ],
};
`;
