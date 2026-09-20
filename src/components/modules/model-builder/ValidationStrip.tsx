// Bottom status strip: lists shape-inference / codegen problems with a
// jump-to-node affordance. Hidden entirely when there's nothing to report.

import React from 'react';
import type { LayerNode, ShapeResult } from '../../../domain/modules/modelBuilder';

export interface ValidationStripProps {
    shapeResults: ShapeResult[];
    nodesById: Map<string, LayerNode>;
    codegenError?: string;
    codegenWarnings: string[];
    onJumpToNode: (nodeId: string) => void;
}

const ValidationStrip: React.FC<ValidationStripProps> = ({ shapeResults, nodesById, codegenError, codegenWarnings, onJumpToNode }) => {
    const shapeErrors = shapeResults.filter((r) => r.error);
    if (shapeErrors.length === 0 && !codegenError && codegenWarnings.length === 0) {
        return (
            <div style={{ padding: '6px 12px', fontSize: 11, color: '#4ade80', borderTop: '1px solid var(--color-border, rgba(255,255,255,0.08))' }}>
                Shapes valid — ready to generate.
            </div>
        );
    }

    return (
        <div style={{ padding: '6px 12px', fontSize: 11, borderTop: '1px solid var(--color-border, rgba(255,255,255,0.08))', maxHeight: 90, overflowY: 'auto' }}>
            {shapeErrors.map((r) => (
                <div key={r.nodeId} style={{ display: 'flex', gap: 6, alignItems: 'center', color: '#f87171', marginBottom: 2 }}>
                    <button type="button" className="settings-button" style={{ padding: '0 6px' }} onClick={() => onJumpToNode(r.nodeId)}>
                        {nodesById.get(r.nodeId)?.type ?? r.nodeId}
                    </button>
                    <span>{r.error}</span>
                </div>
            ))}
            {codegenError && shapeErrors.length === 0 && <div style={{ color: '#f87171', marginBottom: 2 }}>{codegenError}</div>}
            {codegenWarnings.map((w, i) => (
                <div key={i} style={{ color: '#fbbf24', marginBottom: 2 }}>
                    ⚠ {w}
                </div>
            ))}
        </div>
    );
};

export default ValidationStrip;
