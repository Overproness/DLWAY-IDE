// Per-feature PSI/KS/chi-square + status + a baseline▸current mini
// histogram overlay (plain divs — no need for a new chart-kit component
// for a 10-bar sparkline-ish visual).

import React from 'react';
import type { Baseline, FeatureDrift } from '../../../domain/modules/monitoring';
import { featureStatusColor, histogramOverlay } from '../../../application/modules/monitoring/service';

function MiniHistogram({ baseline, current }: { baseline: number[]; current: number[] }) {
    const overlay = histogramOverlay(baseline, current);
    if (overlay.length === 0) return <span style={{ opacity: 0.4 }}>—</span>;
    const max = Math.max(...overlay.flatMap((b) => [b.baseline, b.current]), 0.01);
    return (
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 1, height: 24 }}>
            {overlay.map((b) => (
                <div key={b.bin} style={{ display: 'flex', alignItems: 'flex-end', gap: 1 }} title={`baseline ${b.baseline.toFixed(3)} · current ${b.current.toFixed(3)}`}>
                    <div style={{ width: 3, height: Math.max(1, (b.baseline / max) * 20), background: 'rgba(96,165,250,0.7)' }} />
                    <div style={{ width: 3, height: Math.max(1, (b.current / max) * 20), background: 'rgba(251,191,36,0.8)' }} />
                </div>
            ))}
        </div>
    );
}

export interface FeatureDriftTableProps {
    features: FeatureDrift[];
    baseline: Baseline | null;
}

const FeatureDriftTable: React.FC<FeatureDriftTableProps> = ({ features, baseline }) => {
    const baselineByName = new Map((baseline?.features ?? []).map((f) => [f.name, f]));

    return (
        <div style={{ padding: 12, fontSize: 12, overflowY: 'auto', height: '100%' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                    <tr style={{ textAlign: 'left', opacity: 0.6, fontSize: 10, textTransform: 'uppercase' }}>
                        <th style={{ paddingBottom: 6 }}>Feature</th>
                        <th>PSI</th>
                        <th>KS</th>
                        <th>χ²</th>
                        <th>Status</th>
                        <th>baseline ▸ current</th>
                    </tr>
                </thead>
                <tbody>
                    {features.map((f) => (
                        <tr key={f.name} style={{ borderTop: '1px solid var(--color-border)' }}>
                            <td style={{ padding: '4px 0', fontFamily: 'var(--font-mono)' }}>{f.name}</td>
                            <td>{f.psi !== undefined ? f.psi.toFixed(4) : '—'}</td>
                            <td>{f.ks !== undefined ? f.ks.toFixed(4) : '—'}</td>
                            <td>{f.chiSquare !== undefined ? f.chiSquare.toFixed(2) : '—'}</td>
                            <td style={{ color: featureStatusColor(f.status) }}>
                                {f.status}
                                {f.newCategories.length > 0 && ` · +${f.newCategories.length} new`}
                            </td>
                            <td>
                                <MiniHistogram baseline={baselineByName.get(f.name)?.histogram ?? []} current={f.currentHistogram} />
                            </td>
                        </tr>
                    ))}
                    {features.length === 0 && (
                        <tr>
                            <td colSpan={6} style={{ opacity: 0.5, padding: '12px 0' }}>
                                No features scored yet.
                            </td>
                        </tr>
                    )}
                </tbody>
            </table>
        </div>
    );
};

export default FeatureDriftTable;
