import { describe, it, expect } from 'vitest';
import {
    scoreBand,
    scoreColor,
    classifyVital,
    formatVital,
    diffRuns,
    evaluateBudgets,
    buildLighthouseJobSpec,
    buildLighthouseRc,
    buildGithubWorkflow,
    type BudgetFile,
} from '../service';
import type { LhRun } from '../../../../domain/modules/lighthouse';

describe('scoreBand / scoreColor', () => {
    it('bands scores per Lighthouse thresholds', () => {
        expect(scoreBand(95)).toBe('good');
        expect(scoreBand(90)).toBe('good');
        expect(scoreBand(89)).toBe('average');
        expect(scoreBand(50)).toBe('average');
        expect(scoreBand(49)).toBe('poor');
        expect(scoreBand(0)).toBe('poor');
    });

    it('maps bands to Lighthouse-exact colors', () => {
        expect(scoreColor(95)).toBe('#0cce6b');
        expect(scoreColor(70)).toBe('#ffa400');
        expect(scoreColor(20)).toBe('#ff4e42');
    });
});

describe('classifyVital', () => {
    it('classifies LCP against Google CWV thresholds', () => {
        expect(classifyVital('lcp', 2000)).toBe('good');
        expect(classifyVital('lcp', 2500)).toBe('good');
        expect(classifyVital('lcp', 3000)).toBe('needs-improvement');
        expect(classifyVital('lcp', 5000)).toBe('poor');
    });

    it('classifies CLS on its own unitless scale', () => {
        expect(classifyVital('cls', 0.05)).toBe('good');
        expect(classifyVital('cls', 0.2)).toBe('needs-improvement');
        expect(classifyVital('cls', 0.3)).toBe('poor');
    });

    it('classifies TBT', () => {
        expect(classifyVital('tbt', 150)).toBe('good');
        expect(classifyVital('tbt', 400)).toBe('needs-improvement');
        expect(classifyVital('tbt', 700)).toBe('poor');
    });
});

describe('formatVital', () => {
    it('formats CLS with 2 decimals, unitless', () => {
        expect(formatVital('cls', 0.023)).toBe('0.02');
    });

    it('formats TBT in whole milliseconds', () => {
        expect(formatVital('tbt', 180.4)).toBe('180ms');
    });

    it('formats duration-based vitals in seconds', () => {
        expect(formatVital('lcp', 2400)).toBe('2.4s');
        expect(formatVital('si', 3200)).toBe('3.2s');
    });
});

function run(overrides: Partial<LhRun>): LhRun {
    return {
        id: 'r1',
        url: 'http://localhost:5173/',
        form_factor: 'mobile',
        at: '2026-01-01T00:00:00Z',
        tool_version: '11.4.0',
        scores: { performance: 78, accessibility: 96, best_practices: 100, seo: 91 },
        vitals: { lcp: 2400, cls: 0.02, tbt: 180, fcp: 1100, si: 3200, tti: 3400 },
        opportunities: [],
        diagnostics: {},
        resource_summary: [
            { resource_type: 'script', transfer_size: 412 * 1024, request_count: 12 },
            { resource_type: 'image', transfer_size: 88 * 1024, request_count: 5 },
            { resource_type: 'total', transfer_size: 610 * 1024, request_count: 24 },
        ],
        report_path: 'report.json',
        ...overrides,
    };
}

describe('diffRuns', () => {
    it('computes score and vitals deltas between two runs', () => {
        const before = run({ scores: { performance: 70, accessibility: 96, best_practices: 100, seo: 91 }, vitals: { lcp: 3000, cls: 0.1, tbt: 300, fcp: 1200, si: 3500, tti: 3600 } });
        const after = run({ scores: { performance: 85, accessibility: 96, best_practices: 100, seo: 91 }, vitals: { lcp: 2200, cls: 0.05, tbt: 150, fcp: 1000, si: 3000, tti: 3200 } });
        const diff = diffRuns(before, after);
        expect(diff.performanceDelta).toBe(15);
        expect(diff.lcpDelta).toBe(-800);
        expect(diff.clsDelta).toBeCloseTo(-0.05, 5);
        expect(diff.tbtDelta).toBe(-150);
    });
});

describe('evaluateBudgets', () => {
    const budgets: BudgetFile = [
        {
            path: '/*',
            resourceSizes: [{ resourceType: 'script', budget: 300 }],
            resourceCounts: [{ resourceType: 'image', budget: 10 }],
            timings: [{ metric: 'interactive', budget: 3800 }],
        },
    ];

    it('fails a resource-size budget exceeded by the run', () => {
        const results = evaluateBudgets(budgets, run({}));
        const scriptBudget = results.find((r) => r.kind === 'resourceSize' && r.label === 'script')!;
        expect(scriptBudget.passed).toBe(false);
        expect(scriptBudget.actualValue).toBeCloseTo(412, 1);
    });

    it('passes a resource-count budget under the limit', () => {
        const results = evaluateBudgets(budgets, run({}));
        const imageCount = results.find((r) => r.kind === 'resourceCount')!;
        expect(imageCount.passed).toBe(true);
        expect(imageCount.actualValue).toBe(5);
    });

    it('evaluates a timing budget against the matching vital', () => {
        const results = evaluateBudgets(budgets, run({}));
        const tti = results.find((r) => r.kind === 'timing')!;
        expect(tti.actualValue).toBe(3400);
        expect(tti.passed).toBe(true);
    });

    it('treats resourceType "total" as the sum across all resource types', () => {
        const totalBudget: BudgetFile = [{ path: '/*', resourceSizes: [{ resourceType: 'total', budget: 500 }] }];
        const results = evaluateBudgets(totalBudget, run({}));
        expect(results[0].actualValue).toBeCloseTo(610, 1);
        expect(results[0].passed).toBe(false);
    });
});

describe('buildLighthouseJobSpec', () => {
    it('builds an lhci autorun spec when lhci is the detected tool', () => {
        const spec = buildLighthouseJobSpec({ tool: 'lhci', url: 'http://localhost:5173', outputPath: 'out.json', formFactor: 'mobile', categories: [], numberOfRuns: 1, root: '/repo' });
        expect(spec.program).toBe('lhci');
        expect(spec.args).toEqual(['autorun']);
    });

    it('builds a direct lighthouse invocation with form-factor and categories', () => {
        const spec = buildLighthouseJobSpec({
            tool: 'lighthouse',
            url: 'http://localhost:5173',
            outputPath: 'out.json',
            formFactor: 'desktop',
            categories: ['performance', 'accessibility'],
            numberOfRuns: 1,
            root: '/repo',
        });
        expect(spec.program).toBe('lighthouse');
        expect(spec.args).toContain('http://localhost:5173');
        expect(spec.args).toContain('--output=json');
        expect(spec.args).toContain('--output-path=out.json');
        expect(spec.args).toContain('--form-factor=desktop');
        expect(spec.args).toContain('--preset=desktop');
        expect(spec.args).toContain('--only-categories=performance,accessibility');
    });

    it('routes through npx when only npx-lighthouse is available', () => {
        const spec = buildLighthouseJobSpec({ tool: 'npx-lighthouse', url: 'http://localhost:5173', outputPath: 'out.json', formFactor: 'mobile', categories: [], numberOfRuns: 1, root: '/repo' });
        expect(spec.program).toBe('npx');
        expect(spec.args[0]).toBe('--yes');
        expect(spec.args[1]).toBe('lighthouse');
    });

    it('adds simulate throttling only when running more than once', () => {
        const single = buildLighthouseJobSpec({ tool: 'lighthouse', url: 'u', outputPath: 'o', formFactor: 'mobile', categories: [], numberOfRuns: 1, root: '/r' });
        const multi = buildLighthouseJobSpec({ tool: 'lighthouse', url: 'u', outputPath: 'o', formFactor: 'mobile', categories: [], numberOfRuns: 3, root: '/r' });
        expect(single.args).not.toContain('--throttling-method=simulate');
        expect(multi.args).toContain('--throttling-method=simulate');
    });
});

describe('buildLighthouseRc', () => {
    it('defaults to the filesystem upload target (no public upload)', () => {
        const rc = JSON.parse(buildLighthouseRc({ urls: ['http://localhost:5173'], uploadTarget: 'filesystem' }));
        expect(rc.ci.upload.target).toBe('filesystem');
        expect(rc.ci.collect.url).toEqual(['http://localhost:5173']);
        expect(rc.ci.assert.preset).toBe('lighthouse:recommended');
    });

    it('honors an explicit opt-in to temporary-public-storage', () => {
        const rc = JSON.parse(buildLighthouseRc({ urls: ['http://localhost:5173'], uploadTarget: 'temporary-public-storage' }));
        expect(rc.ci.upload.target).toBe('temporary-public-storage');
    });
});

describe('buildGithubWorkflow', () => {
    it('includes checkout, node setup, and lhci autorun', () => {
        const workflow = buildGithubWorkflow();
        expect(workflow).toContain('actions/checkout@v4');
        expect(workflow).toContain('actions/setup-node@v4');
        expect(workflow).toContain('lhci autorun');
    });
});
