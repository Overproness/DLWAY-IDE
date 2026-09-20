// Overview: drift/quality/perf headline + a drift-score gauge (Donut) +
// the trend across scored batches (LineChart).

import React, { useMemo } from 'react';
import type { DriftReport, Monitor } from '../../../domain/modules/monitoring';
import { driftTrend } from '../../../application/modules/monitoring/service';
import Donut from '../charts/Donut';
import LineChart from '../charts/LineChart';

export interface OverviewViewProps {
    monitor: Monitor;
    latest: DriftReport | null;
    batches: DriftReport[];
}

const OverviewView: React.FC<OverviewViewProps> = ({ monitor, latest, batches }) => {
    const trend = useMemo(() => driftTrend(batches), [batches]);

    if (!latest) {
        return <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>No batches scored yet — use "Score batch" to compute the first drift report.</div>;
    }

    const driftCapped = Math.min(latest.datasetDrift, 1);
    const driftColor = latest.datasetDrift > monitor.thresholds.psiAlert ? '#f87171' : latest.datasetDrift > monitor.thresholds.psiWarn ? '#fbbf24' : '#4ade80';

    const series = [
        { name: 'dataset drift', values: trend.datasetDrift },
        { name: 'data quality', values: trend.dataQuality },
    ];
    if (trend.accuracy.some((v) => Number.isFinite(v))) {
        series.push({ name: 'accuracy', values: trend.accuracy });
    }

    return (
        <div style={{ padding: 16, fontSize: 12, overflowY: 'auto', height: '100%' }}>
            <div style={{ display: 'flex', gap: 24, alignItems: 'center', marginBottom: 20 }}>
                <Donut slices={[{ label: 'drift', value: driftCapped, color: driftColor }, { label: 'stable', value: 1 - driftCapped, color: 'rgba(255,255,255,0.1)' }]} centerValue={latest.datasetDrift.toFixed(2)} centerLabel="dataset drift" />
                <div>
                    <div>
                        data quality <strong>{(latest.dataQuality * 100).toFixed(1)}%</strong>
                    </div>
                    {Object.entries(latest.performance).map(([k, v]) => (
                        <div key={k}>
                            {k} <strong>{v.toFixed(3)}</strong>
                        </div>
                    ))}
                    <div style={{ marginTop: 6, opacity: 0.6 }}>{batches.length} batch{batches.length === 1 ? '' : 'es'} scored</div>
                </div>
            </div>
            {trend.batchIds.length > 1 && (
                <>
                    <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 6 }}>Trend</div>
                    <LineChart x={trend.batchIds.map((_, i) => i)} series={series} xTickFormat={(i) => `#${i + 1}`} />
                </>
            )}
        </div>
    );
};

export default OverviewView;
