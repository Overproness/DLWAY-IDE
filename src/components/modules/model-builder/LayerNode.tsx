// Custom reactflow node for the model builder canvas — follows the
// ArchitectureGraph aesthetic (small-caps kicker, accent border, colored
// ports) so ai-ml module panels stay visually consistent.

import React from 'react';
import { Handle, Position } from 'reactflow';
import type { LayerSpec } from '../../../application/modules/modelBuilder/service';

const CATEGORY_COLOR: Record<LayerSpec['category'], string> = {
    Core: '#60a5fa',
    'Conv/Pool': '#34d399',
    Activation: '#fbbf24',
    'Norm/Reg': '#f472b6',
    Sequence: '#a78bfa',
};

export interface LayerNodeData {
    kind: 'input' | 'output' | 'layer';
    label: string;
    category?: LayerSpec['category'];
    paramsSummary?: string;
    shapeText: string;
    hasError: boolean;
    selected: boolean;
    onSelect: () => void;
    onDelete?: () => void;
}

export const LayerNode = React.memo(({ data }: { data: LayerNodeData }) => {
    const accent = data.kind === 'layer' && data.category ? CATEGORY_COLOR[data.category] : '#9ca3af';
    const portColor = data.hasError ? '#f87171' : '#4ade80';

    return (
        <div
            onClick={data.onSelect}
            style={{
                width: 172,
                borderRadius: 6,
                background: 'var(--vscode-editor-background, #141414)',
                border: `1px solid ${data.selected ? accent : 'rgba(255,255,255,0.12)'}`,
                boxShadow: data.selected ? `0 0 0 1px ${accent}` : '0 4px 12px rgba(0,0,0,0.4)',
                color: 'var(--vscode-editor-foreground, #fff)',
                cursor: 'pointer',
                padding: '8px 10px',
            }}
        >
            {data.kind !== 'input' && <Handle type="target" position={Position.Top} style={{ background: portColor, width: 6, height: 6, border: 'none' }} />}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ color: accent, fontSize: 9, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                    {data.kind === 'layer' ? data.category : data.kind}
                </span>
                {data.onDelete && (
                    <span
                        onClick={(e) => { e.stopPropagation(); data.onDelete!(); }}
                        title="Remove layer"
                        style={{ opacity: 0.5, fontSize: 11, cursor: 'pointer' }}
                    >
                        ×
                    </span>
                )}
            </div>
            <div style={{ fontWeight: 600, fontSize: 13, marginTop: 2 }}>{data.label}</div>
            {data.paramsSummary && <div style={{ fontSize: 10, opacity: 0.55, marginTop: 2 }}>{data.paramsSummary}</div>}
            <div style={{ fontSize: 10, marginTop: 4, color: data.hasError ? '#f87171' : '#4ade80' }}>
                {data.shapeText}
            </div>
            {data.kind !== 'output' && <Handle type="source" position={Position.Bottom} style={{ background: portColor, width: 6, height: 6, border: 'none' }} />}
        </div>
    );
});
LayerNode.displayName = 'LayerNode';

export default LayerNode;
