// Model Monitoring — status/threshold color derivation, histogram-overlay
// prep, trend series, alert formatting, and the retrain hand-off. All the
// actual drift math (PSI/KS/Wasserstein/chi-square) is computed natively
// in Rust; this is presentation-adjacent logic only.

import type { Alert, DriftReport, FeatureDrift, Monitor } from '../../../domain/modules/monitoring';

export function featureStatusColor(status: FeatureDrift['status']): string {
    switch (status) {
        case 'alert':
            return '#f87171';
        case 'warn':
            return '#fbbf24';
        default:
            return '#4ade80';
    }
}

export function alertSeverityColor(severity: Alert['severity']): string {
    return severity === 'alert' ? '#f87171' : '#fbbf24';
}

export function formatAlert(alert: Alert): string {
    const feature = alert.feature ? ` (${alert.feature})` : '';
    return `${alert.metric}${feature}: ${alert.value.toFixed(4)} > ${alert.threshold.toFixed(4)}`;
}

export function latestReport(reports: DriftReport[]): DriftReport | null {
    if (reports.length === 0) return null;
    return [...reports].sort((a, b) => b.at.localeCompare(a.at))[0];
}

export interface HistogramOverlayBin {
    bin: number;
    baseline: number;
    current: number;
}

/** Pairs a baseline histogram with a scored batch's `currentHistogram`
 * (same bin order, guaranteed by the backend) into overlay rows; empty
 * when either side is missing (e.g. a categorical feature, which doesn't
 * populate `currentHistogram`). */
export function histogramOverlay(baselineHistogram: number[], currentHistogram: number[]): HistogramOverlayBin[] {
    if (baselineHistogram.length === 0 || currentHistogram.length === 0 || baselineHistogram.length !== currentHistogram.length) {
        return [];
    }
    return baselineHistogram.map((baseline, i) => ({ bin: i, baseline, current: currentHistogram[i] }));
}

export interface DriftTrend {
    batchIds: string[];
    datasetDrift: number[];
    dataQuality: number[];
    accuracy: number[];
}

/** Chronological (oldest-first) trend series over every batch, ready for
 * the shared `LineChart` (all three series share the batch-index x-axis). */
export function driftTrend(reports: DriftReport[]): DriftTrend {
    const sorted = [...reports].sort((a, b) => a.at.localeCompare(b.at));
    return {
        batchIds: sorted.map((r) => r.batchId),
        datasetDrift: sorted.map((r) => r.datasetDrift),
        dataQuality: sorted.map((r) => r.dataQuality),
        accuracy: sorted.map((r) => r.performance.accuracy ?? NaN),
    };
}

export function countAlertsBySeverity(report: DriftReport): { warn: number; alert: number } {
    return report.alerts.reduce(
        (acc, a) => {
            acc[a.severity]++;
            return acc;
        },
        { warn: 0, alert: 0 },
    );
}

/** What dataset the "retrain in ML Studio" hand-off should point at — the
 * monitor's own baseline source (an ML Studio run id or reference file),
 * so retraining picks up from the same data the drift was measured
 * against. */
export function resolveRetrainDataset(monitor: Monitor): string {
    return monitor.baselineSource;
}
