// Details card for the selected plan-tree node: cost, rows (estimate vs.
// actual when ANALYZE ran), loops, warnings, and every other field the
// engine reported (Filter, Sort Key, Buffers, SQLite's "detail", …).

import React from 'react';
import type { PlanLayoutNode } from '../../../application/modules/dbOptimizer/service';
import { formatMs, formatRows } from '../../../application/modules/dbOptimizer/service';

export interface PlanNodeCardProps {
    node: PlanLayoutNode;
    extra: Record<string, unknown>;
    onClose: () => void;
}

const PlanNodeCard: React.FC<PlanNodeCardProps> = ({ node, extra, onClose }) => {
    const extraEntries = Object.entries(extra).filter(([k]) => !['Node Type', 'Plan Rows', 'Startup Cost', 'Total Cost'].includes(k));

    return (
        <div
            style={{
                position: 'absolute',
                right: 12,
                top: 12,
                width: 300,
                maxHeight: '70%',
                overflowY: 'auto',
                background: 'var(--color-surface-raised)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-md)',
                padding: 12,
                fontSize: 11,
                boxShadow: 'var(--shadow-md, 0 4px 12px rgba(0,0,0,0.3))',
                zIndex: 5,
            }}
        >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontWeight: 600 }}>{node.label}</span>
                <button type="button" className="settings-button" onClick={onClose}>
                    ×
                </button>
            </div>
            {node.relation && <div style={{ opacity: 0.7, marginBottom: 6 }}>on {node.relation}</div>}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, marginBottom: 8 }}>
                <span>cost</span>
                <span style={{ textAlign: 'right' }}>{node.costTotal.toFixed(1)}</span>
                <span>rows (est.)</span>
                <span style={{ textAlign: 'right' }}>{formatRows(node.rows)}</span>
                {node.actualRows != null && (
                    <>
                        <span>rows (actual)</span>
                        <span style={{ textAlign: 'right' }}>{formatRows(node.actualRows)}</span>
                    </>
                )}
                {node.actualMs != null && (
                    <>
                        <span>time (actual)</span>
                        <span style={{ textAlign: 'right' }}>{formatMs(node.actualMs)}</span>
                    </>
                )}
            </div>
            {node.warnings.length > 0 && (
                <div style={{ marginBottom: 8 }}>
                    {node.warnings.map((w, i) => (
                        <div key={i} style={{ color: 'var(--color-accent-yellow)', padding: '2px 0' }}>
                            ⚠ {w}
                        </div>
                    ))}
                </div>
            )}
            {extraEntries.length > 0 && (
                <div>
                    <div style={{ opacity: 0.6, marginBottom: 4 }}>details</div>
                    {extraEntries.map(([k, v]) => (
                        <div key={k} style={{ display: 'flex', gap: 6, padding: '2px 0', wordBreak: 'break-word' }}>
                            <span style={{ opacity: 0.6, minWidth: 90 }}>{k}</span>
                            <span>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

export default PlanNodeCard;
