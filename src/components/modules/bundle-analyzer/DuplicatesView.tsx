// Duplicates tab: packages present at multiple versions/paths, sorted by
// wasted bytes (sum − max), per plan 09 §3.

import React from 'react';
import type { BundleAnalysis } from '../../../domain/modules/bundleAnalyzer';
import { formatBytes } from '../../../application/modules/bundleAnalyzer/service';

export interface DuplicatesViewProps {
    analysis: BundleAnalysis;
}

const DuplicatesView: React.FC<DuplicatesViewProps> = ({ analysis }) => {
    const groups = [...analysis.duplicates].sort((a, b) => b.wasted - a.wasted);

    if (groups.length === 0) {
        return <div style={{ padding: 16, fontSize: 11, opacity: 0.6 }}>No duplicate packages detected.</div>;
    }

    return (
        <div style={{ padding: 12, height: '100%', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {groups.map((g) => (
                <div key={g.pkg} className="settings-card" style={{ padding: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: 12, fontWeight: 600, fontFamily: 'var(--font-mono)' }}>{g.pkg}</span>
                        <span style={{ fontSize: 11, color: 'var(--color-accent-yellow)' }}>{formatBytes(g.wasted)} wasted</span>
                    </div>
                    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
                        {g.instances.map((inst, i) => (
                            <div key={i} style={{ fontSize: 10, display: 'flex', justifyContent: 'space-between', opacity: 0.8 }}>
                                <span style={{ fontFamily: 'var(--font-mono)' }}>
                                    {inst.version ? `v${inst.version}` : 'unknown version'} — {inst.path}
                                </span>
                                <span>{formatBytes(inst.raw)}</span>
                            </div>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
};

export default DuplicatesView;
