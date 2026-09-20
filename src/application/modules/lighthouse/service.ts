// Pure Lighthouse CI helpers: score color/band (Lighthouse's own 0-49/
// 50-89/90-100 red/orange/green scale, honored exactly — not this app's
// design tokens), Core Web Vitals threshold classification (Google's
// published thresholds), budget.json evaluation, the audit JobSpec
// builder, and CI config generators.

import type { LhFormFactor, LhRun, LhVitals } from '../../../domain/modules/lighthouse';

// --- scores -----------------------------------------------------------

export type ScoreBand = 'poor' | 'average' | 'good';

export function scoreBand(score: number): ScoreBand {
    if (score >= 90) return 'good';
    if (score >= 50) return 'average';
    return 'poor';
}

/** Lighthouse's actual report colors — deliberately not this app's accent
 * tokens, since the whole point is matching what Lighthouse itself shows. */
export function scoreColor(score: number): string {
    const band = scoreBand(score);
    return band === 'good' ? '#0cce6b' : band === 'average' ? '#ffa400' : '#ff4e42';
}

// --- core web vitals ----------------------------------------------------

export type VitalKey = 'lcp' | 'cls' | 'tbt' | 'fcp' | 'si' | 'tti';
export type VitalRating = 'good' | 'needs-improvement' | 'poor';

const VITAL_THRESHOLDS: Record<VitalKey, { good: number; poor: number }> = {
    lcp: { good: 2500, poor: 4000 },
    cls: { good: 0.1, poor: 0.25 },
    tbt: { good: 200, poor: 600 },
    fcp: { good: 1800, poor: 3000 },
    si: { good: 3400, poor: 5800 },
    tti: { good: 3800, poor: 7300 },
};

export function classifyVital(key: VitalKey, value: number): VitalRating {
    const t = VITAL_THRESHOLDS[key];
    if (value <= t.good) return 'good';
    if (value <= t.poor) return 'needs-improvement';
    return 'poor';
}

/** CLS is unitless (2 decimals); TBT is shown in ms; everything else is a
 * duration shown in seconds — matching Lighthouse's own report formatting. */
export function formatVital(key: VitalKey, value: number): string {
    if (key === 'cls') return value.toFixed(2);
    if (key === 'tbt') return `${Math.round(value)}ms`;
    return `${(value / 1000).toFixed(1)}s`;
}

export interface RunDiff {
    performanceDelta: number;
    lcpDelta: number;
    clsDelta: number;
    tbtDelta: number;
}

export function diffRuns(before: LhRun, after: LhRun): RunDiff {
    return {
        performanceDelta: after.scores.performance - before.scores.performance,
        lcpDelta: after.vitals.lcp - before.vitals.lcp,
        clsDelta: after.vitals.cls - before.vitals.cls,
        tbtDelta: after.vitals.tbt - before.vitals.tbt,
    };
}

// --- budgets (real Lighthouse/lhci budget.json schema) -------------------

export interface ResourceSizeBudget {
    resourceType: string;
    budget: number; // KB
}

export interface ResourceCountBudget {
    resourceType: string;
    budget: number;
}

export interface TimingBudget {
    metric: string;
    budget: number; // ms
}

export interface BudgetEntry {
    path: string;
    resourceSizes?: ResourceSizeBudget[];
    resourceCounts?: ResourceCountBudget[];
    timings?: TimingBudget[];
}

export type BudgetFile = BudgetEntry[];

export interface BudgetResult {
    path: string;
    kind: 'resourceSize' | 'resourceCount' | 'timing';
    label: string;
    budgetValue: number;
    actualValue: number;
    passed: boolean;
}

function vitalValueForMetric(vitals: LhVitals, metric: string): number {
    switch (metric) {
        case 'largest-contentful-paint':
        case 'lcp':
            return vitals.lcp;
        case 'cumulative-layout-shift':
        case 'cls':
            return vitals.cls;
        case 'total-blocking-time':
        case 'tbt':
            return vitals.tbt;
        case 'first-contentful-paint':
        case 'fcp':
            return vitals.fcp;
        case 'speed-index':
        case 'si':
            return vitals.si;
        case 'interactive':
        case 'tti':
            return vitals.tti;
        default:
            return 0;
    }
}

/** Evaluates a `budget.json` file against a run's resource summary and
 * vitals — same pass/fail semantics `lhci assert` would apply. */
export function evaluateBudgets(budgets: BudgetFile, run: LhRun): BudgetResult[] {
    const results: BudgetResult[] = [];

    for (const entry of budgets) {
        for (const rs of entry.resourceSizes ?? []) {
            // Lighthouse's own resource-summary audit already includes an
            // explicit "total" row alongside the per-type ones — look it up
            // like any other type rather than re-summing (which would
            // double-count that row).
            const actualBytes = run.resource_summary.find((r) => r.resource_type === rs.resourceType)?.transfer_size ?? 0;
            const actualKb = actualBytes / 1024;
            results.push({ path: entry.path, kind: 'resourceSize', label: rs.resourceType, budgetValue: rs.budget, actualValue: actualKb, passed: actualKb <= rs.budget });
        }
        for (const rc of entry.resourceCounts ?? []) {
            const actual = run.resource_summary.find((r) => r.resource_type === rc.resourceType)?.request_count ?? 0;
            results.push({ path: entry.path, kind: 'resourceCount', label: rc.resourceType, budgetValue: rc.budget, actualValue: actual, passed: actual <= rc.budget });
        }
        for (const t of entry.timings ?? []) {
            const actual = vitalValueForMetric(run.vitals, t.metric);
            results.push({ path: entry.path, kind: 'timing', label: t.metric, budgetValue: t.budget, actualValue: actual, passed: actual <= t.budget });
        }
    }

    return results;
}

// --- job spec builder ----------------------------------------------------

export interface LhJobSpec {
    label: string;
    program: string;
    args: string[];
    cwd?: string;
}

export interface LhJobParams {
    tool: 'lighthouse' | 'lhci' | 'npx-lighthouse';
    url: string;
    outputPath: string;
    formFactor: LhFormFactor;
    categories: string[];
    numberOfRuns: number;
    root: string;
}

/** Builds the module-job spec for one audit run — routes through `lhci
 * autorun` when a `.lighthouserc.json` is present and lhci is available,
 * otherwise a direct `lighthouse`/`npx lighthouse` invocation. */
export function buildLighthouseJobSpec(params: LhJobParams): LhJobSpec {
    if (params.tool === 'lhci') {
        return { label: 'lhci autorun', program: 'lhci', args: ['autorun'], cwd: params.root };
    }

    const args = [params.url, '--output=json', `--output-path=${params.outputPath}`, `--form-factor=${params.formFactor}`, '--chrome-flags=--headless=new'];
    if (params.formFactor === 'desktop') args.push('--preset=desktop');
    if (params.categories.length > 0) args.push(`--only-categories=${params.categories.join(',')}`);
    if (params.numberOfRuns > 1) args.push('--throttling-method=simulate');

    if (params.tool === 'npx-lighthouse') {
        return { label: `Lighthouse: ${params.url}`, program: 'npx', args: ['--yes', 'lighthouse', ...args], cwd: params.root };
    }
    return { label: `Lighthouse: ${params.url}`, program: 'lighthouse', args, cwd: params.root };
}

// --- CI config generators ----------------------------------------------

export type UploadTarget = 'filesystem' | 'temporary-public-storage';

/** `.lighthouserc.json` — defaults to `filesystem` (no upload); the caller
 * must explicitly opt into `temporary-public-storage`, which publishes the
 * report publicly (surfaced as a warning in the UI, per plan §8/§9). */
export function buildLighthouseRc(config: { urls: string[]; uploadTarget: UploadTarget }): string {
    const rc = {
        ci: {
            collect: { url: config.urls, numberOfRuns: 3 },
            assert: { preset: 'lighthouse:recommended' },
            upload: { target: config.uploadTarget },
        },
    };
    return JSON.stringify(rc, null, 2);
}

export function buildGithubWorkflow(): string {
    return `name: Lighthouse CI
on: [push]
jobs:
  lhci:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - run: npm ci
      - run: npm install -g @lhci/cli
      - run: lhci autorun
`;
}
