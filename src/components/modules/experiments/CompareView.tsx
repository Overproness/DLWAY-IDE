// Compare 2+ selected runs: param-diff table (differing values highlighted)
// + a final-metrics side-by-side table. A parallel-coordinates chart +
// multi-run curve overlay is a documented v1 cut (see service.ts's module
// doc) — different runs can have different step axes, which the shared
// LineChart (one shared x-axis) can't represent without falsifying data.

import React from 'react';
import type { Run } from '../../../domain/modules/experiments';
import { metricCompare, paramDiff } from '../../../application/modules/experiments/service';

const CompareView: React.FC<{ runs: Run[] }> = ({ runs }) => {
    if (runs.length < 2) {
        return <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>Select 2 or more runs in the Runs tab to compare them.</div>;
    }

    const diffs = paramDiff(runs);
    const metrics = metricCompare(runs);

    return (
        <div style={{ padding: 12, fontSize: 12, overflowY: 'auto', height: '100%' }}>
            <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 6 }}>Params</div>
            <table style={{ width: '100%', marginBottom: 20, borderCollapse: 'collapse' }}>
                <thead>
                    <tr style={{ textAlign: 'left', opacity: 0.6 }}>
                        <th>Param</th>
                        {runs.map((r) => (
                            <th key={r.id} style={{ fontFamily: 'var(--font-mono)' }}>
                                {r.name}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {diffs.map((row) => (
                        <tr key={row.key} style={{ borderTop: '1px solid var(--color-border)', background: row.differs ? 'rgba(251,191,36,0.08)' : undefined }}>
                            <td style={{ padding: '3px 0', opacity: 0.8 }}>{row.key}</td>
                            {runs.map((r) => (
                                <td key={r.id} style={{ fontFamily: 'var(--font-mono)' }}>
                                    {row.values[r.id] ?? '—'}
                                </td>
                            ))}
                        </tr>
                    ))}
                    {diffs.length === 0 && (
                        <tr>
                            <td colSpan={1 + runs.length} style={{ opacity: 0.5, padding: '8px 0' }}>
                                No params recorded on the selected runs.
                            </td>
                        </tr>
                    )}
                </tbody>
            </table>

            <div style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', marginBottom: 6 }}>Final metrics</div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                    <tr style={{ textAlign: 'left', opacity: 0.6 }}>
                        <th>Metric</th>
                        {runs.map((r) => (
                            <th key={r.id} style={{ fontFamily: 'var(--font-mono)' }}>
                                {r.name}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {metrics.map((row) => (
                        <tr key={row.key} style={{ borderTop: '1px solid var(--color-border)' }}>
                            <td style={{ padding: '3px 0', opacity: 0.8 }}>{row.key}</td>
                            {runs.map((r) => (
                                <td key={r.id} style={{ fontFamily: 'var(--font-mono)' }}>
                                    {row.values[r.id] !== undefined ? row.values[r.id]!.toFixed(4) : '—'}
                                </td>
                            ))}
                        </tr>
                    ))}
                    {metrics.length === 0 && (
                        <tr>
                            <td colSpan={1 + runs.length} style={{ opacity: 0.5, padding: '8px 0' }}>
                                No metrics recorded on the selected runs.
                            </td>
                        </tr>
                    )}
                </tbody>
            </table>
        </div>
    );
};

export default CompareView;
