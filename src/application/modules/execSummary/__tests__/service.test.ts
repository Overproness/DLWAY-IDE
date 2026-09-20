import { describe, it, expect } from 'vitest';
import {
    clusterToBusinessRisk,
    topRisksFor,
    AUDIENCE_LABELS,
    showsTechnicalDetail,
    RISK_LEVEL_COLORS,
    riskLevelLabel,
    trendArrow,
    buildOnePagerHtml,
    buildOnePagerMarkdown,
} from '../service';
import type { ExecSummaryModel, FindingCluster } from '../../../../domain/modules/execSummary';

function cluster(overrides: Partial<FindingCluster> = {}): FindingCluster {
    return { module: 'owasp-top10', rule_id: 'SECRET-aws-access-key', count: 1, max_severity: 'critical', sample_finding_ids: ['f1'], ...overrides };
}

function model(overrides: Partial<ExecSummaryModel> = {}): ExecSummaryModel {
    return {
        generated_at: '2026-01-01T00:00:00Z',
        period: 'vs-last-snapshot',
        audience: 'board',
        risk_level: 'high',
        risk_score: 68,
        score_delta: 14,
        verdict: '3 critical and 6 high-severity issue(s) require prompt attention.',
        metrics: { open_critical: 3, open_high: 6, coverage_pct: 61, delta_critical: 1 },
        clusters: [cluster()],
        trend: [],
        scorecard: [{ framework: 'pci-dss-auditor', status: '20/28 controls compliant', installed: true }],
        unscanned: false,
        ...overrides,
    };
}

describe('clusterToBusinessRisk / topRisksFor', () => {
    it('maps a known rule prefix to its business template', () => {
        const risk = clusterToBusinessRisk(cluster());
        expect(risk.title).toContain('Exposed credentials in source code');
        expect(risk.impact).toContain('attacker');
        expect(risk.action.length).toBeGreaterThan(10);
    });

    it('appends an occurrence count when count > 1', () => {
        const risk = clusterToBusinessRisk(cluster({ count: 5 }));
        expect(risk.title).toContain('(5 occurrences)');
    });

    it('does not append a count suffix for a single occurrence', () => {
        const risk = clusterToBusinessRisk(cluster({ count: 1 }));
        expect(risk.title).not.toContain('occurrences');
    });

    it('falls back to the generic template for an unrecognized rule id', () => {
        const risk = clusterToBusinessRisk(cluster({ rule_id: 'SOME-FUTURE-RULE-X' }));
        expect(risk.title).toContain('Security finding requiring review');
    });

    it('maps PCI, GDPR, and dependency-scanner rule ids to distinct templates', () => {
        expect(clusterToBusinessRisk(cluster({ rule_id: 'PCI-3.4' })).title).toContain('Cardholder data');
        expect(clusterToBusinessRisk(cluster({ rule_id: 'GDPR-pii-schema' })).title).toContain('Personal data');
        expect(clusterToBusinessRisk(cluster({ rule_id: 'CVE-2020-28500' })).title).toContain('Known-vulnerable third-party dependency');
    });

    it('carries the cluster severity as the risk level', () => {
        expect(clusterToBusinessRisk(cluster({ max_severity: 'medium' })).level).toBe('medium');
    });

    it('topRisksFor maps every cluster in the model', () => {
        const m = model({ clusters: [cluster(), cluster({ rule_id: 'CVE-2020-1' })] });
        expect(topRisksFor(m)).toHaveLength(2);
    });
});

describe('audience presets', () => {
    it('has a label for every audience', () => {
        expect(AUDIENCE_LABELS.board).toBe('Board');
        expect(AUDIENCE_LABELS.ciso).toBe('CISO');
        expect(AUDIENCE_LABELS['engineering-leadership']).toBe('Engineering Leadership');
    });

    it('hides technical detail only for the board preset', () => {
        expect(showsTechnicalDetail('board')).toBe(false);
        expect(showsTechnicalDetail('ciso')).toBe(true);
        expect(showsTechnicalDetail('engineering-leadership')).toBe(true);
    });
});

describe('risk posture helpers', () => {
    it('has a color for every risk level', () => {
        for (const level of ['critical', 'high', 'medium', 'low'] as const) {
            expect(RISK_LEVEL_COLORS[level]).toMatch(/^#[0-9a-f]{6}$/);
        }
    });

    it('capitalizes the risk level label', () => {
        expect(riskLevelLabel('high')).toBe('High');
    });

    it('trendArrow reflects the delta direction with a dead zone', () => {
        expect(trendArrow(14)).toBe('▲');
        expect(trendArrow(-14)).toBe('▼');
        expect(trendArrow(0.2)).toBe('—');
        expect(trendArrow(null)).toBe('—');
        expect(trendArrow(undefined)).toBe('—');
    });
});

describe('one-pager renderers', () => {
    it('buildOnePagerHtml includes risk posture, verdict, and top risks', () => {
        const html = buildOnePagerHtml(model());
        expect(html).toContain('High');
        expect(html).toContain('68/100');
        expect(html).toContain('Exposed credentials in source code');
        expect(html).toContain('▲');
    });

    it('buildOnePagerHtml hides module/rule id for the board audience', () => {
        const html = buildOnePagerHtml(model({ audience: 'board' }));
        expect(html).not.toContain('SECRET-aws-access-key');
    });

    it('buildOnePagerHtml shows module/rule id for a technical audience', () => {
        const html = buildOnePagerHtml(model({ audience: 'ciso' }));
        expect(html).toContain('SECRET-aws-access-key');
    });

    it('buildOnePagerHtml escapes finding-derived content', () => {
        const m = model({ clusters: [cluster({ rule_id: '<script>alert(1)</script>' })] });
        const html = buildOnePagerHtml(m);
        expect(html).not.toContain('<script>alert(1)</script>');
    });

    it('buildOnePagerHtml shows a clean message when there are no top risks', () => {
        const html = buildOnePagerHtml(model({ clusters: [] }));
        expect(html).toContain('No significant risks to report');
    });

    it('buildOnePagerMarkdown produces a valid markdown document with the same content', () => {
        const md = buildOnePagerMarkdown(model());
        expect(md).toContain('# Security & Compliance — Executive Summary');
        expect(md).toContain('**Risk posture:** High');
        expect(md).toContain('Exposed credentials in source code');
        expect(md).toContain('pci-dss-auditor');
    });

    it('buildOnePagerMarkdown shows a clean message when there are no top risks', () => {
        const md = buildOnePagerMarkdown(model({ clusters: [] }));
        expect(md).toContain('No significant risks to report');
    });
});
