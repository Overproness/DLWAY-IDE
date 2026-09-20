// Rolling classification metrics over batches (when labels+predictions
// were provided) + performance-decay alerts.

import React, { useMemo } from 'react';
import type { DriftReport } from '../../../domain/modules/monitoring';
import LineChart from '../charts/LineChart';

const PerformanceView: React.FC<{ batches: DriftReport[] }> = ({ batches }) => {
    const withPerf = useMemo(() => [...batches].sort((a, b) => a.at.localeCompare(b.at)).filter((b) => Object.keys(b.performance).length > 0), [batches]);
    const decayAlerts = useMemo(() => batches.flatMap((b) => b.alerts.filter((a) => a.metric === 'performance_decay').map((a) => ({ batchId: b.batchId, at: b.at, ...a }))), [batches]);

    if (withPerf.length === 0) {
        return <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>No labels/predictions provided yet — performance metrics need both to be scored.</div>;
    }

    const metricKeys = Object.keys(withPerf[withPerf.length - 1].performance);
    const series = metricKeys.map((k) => ({ name: k, values: withPerf.map((b) => b.performance[k] ?? NaN) }));

    return (
        <div style={{ padding: 16, fontSize: 12, overflowY: 'auto', height: '100%' }}>
            <LineChart x={withPerf.map((_, i) => i)} series={series} xTickFormat={(i) => `#${i + 1}`} />

            {decayAlerts.length > 0 && (
                <div style={{ marginTop: 16 }}>
                    <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 6 }}>Decay alerts</div>
                    {decayAlerts.map((a, i) => (
                        <div key={i} style={{ color: '#f87171' }}>
                            batch {a.batchId.slice(0, 8)}: accuracy dropped {(a.value * 100).toFixed(1)}pp (threshold {(a.threshold * 100).toFixed(1)}pp)
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

export default PerformanceView;
