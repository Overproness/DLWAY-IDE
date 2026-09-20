// Right-hand inspector: selected layer's typed param editor + computed
// output shape, or the Input/Output pseudo-node's shape editor.

import React, { useState } from 'react';
import type { LayerNode, LayerParamValue, ShapeResult } from '../../../domain/modules/modelBuilder';
import { LAYER_SPECS } from '../../../application/modules/modelBuilder/service';

export type InspectorSelection = { kind: 'input' } | { kind: 'output' } | { kind: 'layer'; node: LayerNode };

export interface InspectorProps {
    selection: InspectorSelection | null;
    shapeResult?: ShapeResult;
    inputShape: number[];
    outputShape: number[];
    onChangeParam: (nodeId: string, key: string, value: LayerParamValue) => void;
    onChangeInputShape: (shape: number[]) => void;
    onChangeOutputShape: (shape: number[]) => void;
    onMove: (nodeId: string, direction: 'up' | 'down') => void;
    onDelete: (nodeId: string) => void;
}

function ShapeField({ label, value, onChange }: { label: string; value: number[]; onChange: (v: number[]) => void }) {
    const [text, setText] = useState(value.join(', '));
    return (
        <div style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 10, opacity: 0.6, marginBottom: 4 }}>{label}</div>
            <input
                className="settings-input"
                style={{ width: '100%', fontSize: 12 }}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onBlur={() => {
                    const parsed = text.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
                    if (parsed.length > 0) onChange(parsed);
                    setText(parsed.join(', '));
                }}
                placeholder="e.g. 3, 32, 32"
            />
        </div>
    );
}

const Inspector: React.FC<InspectorProps> = ({ selection, shapeResult, inputShape, outputShape, onChangeParam, onChangeInputShape, onChangeOutputShape, onMove, onDelete }) => {
    if (!selection) {
        return (
            <div style={{ width: 220, flexShrink: 0, borderLeft: '1px solid var(--color-border, rgba(255,255,255,0.08))', padding: 12, fontSize: 11, opacity: 0.5 }}>
                Select a layer (or Input/Output) to edit its properties.
            </div>
        );
    }

    if (selection.kind === 'input') {
        return (
            <div style={{ width: 220, flexShrink: 0, borderLeft: '1px solid var(--color-border, rgba(255,255,255,0.08))', padding: 12 }}>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>Input</div>
                <ShapeField label="Input shape (no batch dim)" value={inputShape} onChange={onChangeInputShape} />
            </div>
        );
    }

    if (selection.kind === 'output') {
        return (
            <div style={{ width: 220, flexShrink: 0, borderLeft: '1px solid var(--color-border, rgba(255,255,255,0.08))', padding: 12 }}>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>Output</div>
                <ShapeField label="Target output shape" value={outputShape} onChange={onChangeOutputShape} />
            </div>
        );
    }

    const { node } = selection;
    const spec = LAYER_SPECS[node.type];

    return (
        <div style={{ width: 220, flexShrink: 0, borderLeft: '1px solid var(--color-border, rgba(255,255,255,0.08))', padding: 12, overflowY: 'auto' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{spec.label}</div>
                <div style={{ display: 'flex', gap: 4 }}>
                    <button type="button" className="settings-button" title="Move up" onClick={() => onMove(node.id, 'up')}>
                        <i className="codicon codicon-arrow-up" />
                    </button>
                    <button type="button" className="settings-button" title="Move down" onClick={() => onMove(node.id, 'down')}>
                        <i className="codicon codicon-arrow-down" />
                    </button>
                    <button type="button" className="settings-button" title="Remove" onClick={() => onDelete(node.id)}>
                        <i className="codicon codicon-trash" />
                    </button>
                </div>
            </div>

            {spec.paramSchema.length === 0 && <div style={{ fontSize: 11, opacity: 0.5 }}>No parameters.</div>}
            {spec.paramSchema.map((field) => (
                <div key={field.key} style={{ marginBottom: 10 }}>
                    <div style={{ fontSize: 10, opacity: 0.6, marginBottom: 4 }}>{field.label}</div>
                    {field.kind === 'number' ? (
                        <input
                            type="number"
                            className="settings-input"
                            style={{ width: '100%', fontSize: 12 }}
                            value={Number(node.params[field.key] ?? field.default)}
                            onChange={(e) => onChangeParam(node.id, field.key, Number(e.target.value))}
                        />
                    ) : (
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                            <input
                                type="checkbox"
                                checked={Boolean(node.params[field.key] ?? field.default)}
                                onChange={(e) => onChangeParam(node.id, field.key, e.target.checked)}
                            />
                            enabled
                        </label>
                    )}
                </div>
            ))}

            <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--color-border, rgba(255,255,255,0.08))' }}>
                <div style={{ fontSize: 10, opacity: 0.6, marginBottom: 4 }}>Output shape</div>
                {shapeResult?.error ? (
                    <div style={{ fontSize: 11, color: '#f87171' }}>{shapeResult.error}</div>
                ) : (
                    <div style={{ fontSize: 12, color: '#4ade80', fontFamily: 'var(--font-mono, monospace)' }}>
                        [B, {shapeResult?.outShape?.join(', ') ?? '?'}]
                    </div>
                )}
            </div>
        </div>
    );
};

export default Inspector;
