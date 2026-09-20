// `dvc metrics show --json` table (bonus per the plan — plots are a
// documented v1 cut, this is just the numeric table).

import React from 'react';
import type { DvcMetric } from '../../../domain/modules/dvc';

const MetricsView: React.FC<{ metrics: DvcMetric[] }> = ({ metrics }) => {
    if (metrics.length === 0) {
        return <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>No metrics loaded yet — click Metrics to run dvc metrics show --json.</div>;
    }
    return (
        <div style={{ padding: 12, fontSize: 12, overflowY: 'auto', height: '100%' }}>
            {metrics.map((m) => (
                <div key={m.path} style={{ marginBottom: 16 }}>
                    <div style={{ fontWeight: 600, marginBottom: 6, fontFamily: 'var(--font-mono)' }}>{m.path}</div>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <tbody>
                            {Object.entries(m.values).map(([k, v]) => (
                                <tr key={k} style={{ borderTop: '1px solid var(--color-border)' }}>
                                    <td style={{ padding: '3px 0', opacity: 0.7 }}>{k}</td>
                                    <td style={{ padding: '3px 0', textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{v}</td>
                                </tr>
                            ))}
                            {Object.keys(m.values).length === 0 && (
                                <tr>
                                    <td style={{ padding: '3px 0', opacity: 0.5 }}>No numeric values in this file.</td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            ))}
        </div>
    );
};

export default MetricsView;
