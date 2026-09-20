import { describe, it, expect } from 'vitest';
import { featureStatusColor, alertSeverityColor, formatAlert, latestReport, histogramOverlay, driftTrend, countAlertsBySeverity, resolveRetrainDataset } from '../service';
import type { Alert, DriftReport, Monitor } from '../../../../domain/modules/monitoring';

function report(overrides: Partial<DriftReport> = {}): DriftReport {
    return {
        batchId: 'b1',
        at: '2026-01-01T00:00:00Z',
        datasetDrift: 0.1,
        features: [],
        dataQuality: 0.99,
        performance: {},
        alerts: [],
        schemaAdded: [],
        schemaDropped: [],
        ...overrides,
    };
}

describe('featureStatusColor', () => {
    it('maps each status to a distinct color', () => {
        expect(featureStatusColor('alert')).not.toBe(featureStatusColor('warn'));
        expect(featureStatusColor('warn')).not.toBe(featureStatusColor('ok'));
    });
});

describe('alertSeverityColor', () => {
    it('distinguishes alert from warn', () => {
        expect(alertSeverityColor('alert')).not.toBe(alertSeverityColor('warn'));
    });
});

describe('formatAlert', () => {
    it('includes the feature name when present', () => {
        const alert: Alert = { metric: 'psi', value: 0.34, threshold: 0.25, severity: 'alert', feature: 'tenure' };
        expect(formatAlert(alert)).toBe('psi (tenure): 0.3400 > 0.2500');
    });

    it('omits the feature parens when absent', () => {
        const alert: Alert = { metric: 'data_quality', value: 0.7, threshold: 0.8, severity: 'alert' };
        expect(formatAlert(alert)).toBe('data_quality: 0.7000 > 0.8000');
    });
});

describe('latestReport', () => {
    it('returns the report with the most recent timestamp', () => {
        const reports = [report({ batchId: 'old', at: '2026-01-01T00:00:00Z' }), report({ batchId: 'new', at: '2026-01-05T00:00:00Z' })];
        expect(latestReport(reports)?.batchId).toBe('new');
    });

    it('returns null for an empty list', () => {
        expect(latestReport([])).toBeNull();
    });
});

describe('histogramOverlay', () => {
    it('pairs baseline and current bins by index', () => {
        const overlay = histogramOverlay([0.1, 0.2, 0.7], [0.05, 0.15, 0.8]);
        expect(overlay).toEqual([
            { bin: 0, baseline: 0.1, current: 0.05 },
            { bin: 1, baseline: 0.2, current: 0.15 },
            { bin: 2, baseline: 0.7, current: 0.8 },
        ]);
    });

    it('returns empty when either side is missing (categorical features)', () => {
        expect(histogramOverlay([], [])).toEqual([]);
        expect(histogramOverlay([0.5, 0.5], [])).toEqual([]);
    });

    it('returns empty on a length mismatch rather than misaligning bins', () => {
        expect(histogramOverlay([0.5, 0.5], [1.0])).toEqual([]);
    });
});

describe('driftTrend', () => {
    it('sorts batches chronologically and extracts three series', () => {
        const reports = [
            report({ batchId: 'b2', at: '2026-01-02T00:00:00Z', datasetDrift: 0.2, dataQuality: 0.9, performance: { accuracy: 0.8 } }),
            report({ batchId: 'b1', at: '2026-01-01T00:00:00Z', datasetDrift: 0.1, dataQuality: 0.95, performance: { accuracy: 0.9 } }),
        ];
        const trend = driftTrend(reports);
        expect(trend.batchIds).toEqual(['b1', 'b2']);
        expect(trend.datasetDrift).toEqual([0.1, 0.2]);
        expect(trend.dataQuality).toEqual([0.95, 0.9]);
        expect(trend.accuracy).toEqual([0.9, 0.8]);
    });

    it('uses NaN for batches with no recorded accuracy (no labels/preds provided)', () => {
        const trend = driftTrend([report({ performance: {} })]);
        expect(Number.isNaN(trend.accuracy[0])).toBe(true);
    });
});

describe('countAlertsBySeverity', () => {
    it('tallies warn vs alert counts', () => {
        const r = report({
            alerts: [
                { metric: 'psi', value: 0.3, threshold: 0.2, severity: 'warn', feature: 'a' },
                { metric: 'psi', value: 0.4, threshold: 0.25, severity: 'alert', feature: 'b' },
                { metric: 'psi', value: 0.5, threshold: 0.25, severity: 'alert', feature: 'c' },
            ],
        });
        expect(countAlertsBySeverity(r)).toEqual({ warn: 1, alert: 2 });
    });

    it('is zero for a clean report', () => {
        expect(countAlertsBySeverity(report())).toEqual({ warn: 0, alert: 0 });
    });
});

describe('resolveRetrainDataset', () => {
    it("hands off the monitor's own baseline source", () => {
        const monitor: Monitor = { id: 'm1', name: 'churn', baselineSource: 'run-42', thresholds: { psiWarn: 0.2, psiAlert: 0.25, decayPct: 0.05 }, createdAt: '2026-01-01T00:00:00Z' };
        expect(resolveRetrainDataset(monitor)).toBe('run-42');
    });
});
