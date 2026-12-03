// Runtime tile — this machine's CPU/memory right now, via the IDE's own
// existing process-stats monitor. Deliberately visually distinct from the
// web-perf tiles: this is dev-environment context, not a measurement of
// the audited site.

import React from 'react';
import type { RuntimeSummary } from '../../../domain/modules/perfHub';

export interface RuntimeTileProps {
    runtime: RuntimeSummary;
}

const RuntimeTile: React.FC<RuntimeTileProps> = ({ runtime }) => (
    <div className="settings-card" style={{ padding: 10, flex: 1, minWidth: 260, border: '1px dashed var(--color-border)' }}>
        <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', opacity: 0.7, marginBottom: 6 }}>Runtime (this machine)</div>
        <div style={{ fontSize: 12, fontFamily: 'var(--font-mono)' }}>
            CPU {runtime.cpu_pct.toFixed(0)}% · Mem {runtime.mem_used_gb.toFixed(1)}/{runtime.mem_total_gb.toFixed(0)}GB · DLWAY {runtime.ide_rss_mb}MB
        </div>
        <div style={{ fontSize: 10, opacity: 0.5, marginTop: 4 }}>Dev-environment context — not a measurement of the audited site.</div>
    </div>
);

export default RuntimeTile;
