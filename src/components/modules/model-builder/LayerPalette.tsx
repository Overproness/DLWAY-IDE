// Categorized, draggable (and click-to-add) layer palette. v1 scope is a
// linear chain (see modelBuilder.ts's module doc), so both drag-drop and
// click do the same thing: append the layer to the end of the chain —
// there's no free-form drop position to resolve since order is the graph.

import React from 'react';
import type { LayerType } from '../../../domain/modules/modelBuilder';
import { LAYER_SPECS, type LayerSpec } from '../../../application/modules/modelBuilder/service';

const CATEGORY_ORDER: LayerSpec['category'][] = ['Core', 'Conv/Pool', 'Activation', 'Norm/Reg', 'Sequence'];

const GROUPS: Array<{ category: LayerSpec['category']; specs: LayerSpec[] }> = CATEGORY_ORDER.map((category) => ({
    category,
    specs: Object.values(LAYER_SPECS).filter((s) => s.category === category),
}));

export interface LayerPaletteProps {
    onAdd: (type: LayerType) => void;
}

const LayerPalette: React.FC<LayerPaletteProps> = ({ onAdd }) => (
    <div style={{ width: 168, flexShrink: 0, borderRight: '1px solid var(--color-border, rgba(255,255,255,0.08))', overflowY: 'auto', padding: '8px 0' }}>
        {GROUPS.map((group) => (
            <div key={group.category} style={{ marginBottom: 10 }}>
                <div style={{ padding: '2px 10px', fontSize: 9, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', opacity: 0.5 }}>
                    {group.category}
                </div>
                {group.specs.map((spec) => (
                    <div
                        key={spec.type}
                        draggable
                        onDragStart={(e) => e.dataTransfer.setData('application/dlway-layer-type', spec.type)}
                        onClick={() => onAdd(spec.type)}
                        title={`Add ${spec.label}`}
                        style={{
                            margin: '2px 8px',
                            padding: '6px 8px',
                            fontSize: 12,
                            borderRadius: 4,
                            cursor: 'grab',
                            background: 'var(--vscode-list-hoverBackground, rgba(255,255,255,0.04))',
                            border: '1px solid transparent',
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.borderColor = 'rgba(255,255,255,0.15)')}
                        onMouseLeave={(e) => (e.currentTarget.style.borderColor = 'transparent')}
                    >
                        {spec.label}
                    </div>
                ))}
            </div>
        ))}
    </div>
);

export default LayerPalette;
