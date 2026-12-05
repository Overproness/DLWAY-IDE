// Step palette — click to append a new step of that kind to the DAG.

import React from 'react';
import type { PipelineStepKind } from '../../../domain/modules/pipelines';

const KIND_LABELS: Array<{ kind: PipelineStepKind; label: string }> = [
    { kind: 'shell', label: 'Shell command' },
    { kind: 'python', label: 'Python script' },
    { kind: 'dvc-pull', label: 'DVC pull' },
    { kind: 'model-builder-train', label: 'Train (Model Builder)' },
    { kind: 'automl', label: 'AutoML search' },
    { kind: 'serving-deploy', label: 'Deploy (Serving)' },
    { kind: 'monitoring-score', label: 'Score batch (Monitoring)' },
];

export interface StepPaletteProps {
    onAdd: (kind: PipelineStepKind) => void;
}

const StepPalette: React.FC<StepPaletteProps> = ({ onAdd }) => (
    <div style={{ width: 180, flexShrink: 0, borderRight: '1px solid var(--color-border)', overflowY: 'auto', padding: '8px 0' }}>
        <div style={{ padding: '2px 10px', fontSize: 9, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', opacity: 0.5 }}>Steps</div>
        {KIND_LABELS.map((k) => (
            <div
                key={k.kind}
                onClick={() => onAdd(k.kind)}
                title={`Add ${k.label}`}
                style={{ margin: '2px 8px', padding: '6px 8px', fontSize: 12, borderRadius: 4, cursor: 'pointer', background: 'var(--vscode-list-hoverBackground, rgba(255,255,255,0.04))' }}
            >
                {k.label}
            </div>
        ))}
    </div>
);

export default StepPalette;
