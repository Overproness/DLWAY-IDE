// Shared custom reactflow node for both the DAG editor and the Runs tab's
// live graph — the ArchitectureGraph aesthetic (kicker + accent border);
// when `status` is present (Runs tab), it overrides the kind color to show
// live run state instead.

import React from 'react';
import { Handle, Position } from 'reactflow';
import type { NodeStatus, PipelineStepKind } from '../../../domain/modules/pipelines';

const KIND_COLOR: Record<PipelineStepKind, string> = {
    shell: '#9ca3af',
    python: '#60a5fa',
    'dvc-pull': '#34d399',
    'model-builder-train': '#a78bfa',
    'ml-studio-train': '#6b7280',
    automl: '#fbbf24',
    'serving-deploy': '#4ade80',
    'monitoring-score': '#f472b6',
};

const STATUS_COLOR: Record<NodeStatus, string> = {
    pending: '#6b7280',
    running: '#60a5fa',
    done: '#4ade80',
    failed: '#f87171',
    blocked: '#f87171',
    cancelled: '#9ca3af',
};

export interface StepNodeData {
    label: string;
    kind: PipelineStepKind;
    status?: NodeStatus;
    selected?: boolean;
    onSelect?: () => void;
}

export const StepNode = React.memo(({ data }: { data: StepNodeData }) => {
    const color = data.status ? STATUS_COLOR[data.status] : KIND_COLOR[data.kind];
    return (
        <div
            onClick={data.onSelect}
            style={{
                width: 160,
                padding: '8px 10px',
                borderRadius: 6,
                background: 'var(--vscode-editor-background, #141414)',
                border: `1px solid ${data.selected ? color : `${color}80`}`,
                boxShadow: data.selected ? `0 0 0 1px ${color}` : '0 4px 12px rgba(0,0,0,0.4)',
                color: 'var(--vscode-editor-foreground, #fff)',
                cursor: data.onSelect ? 'pointer' : 'default',
            }}
        >
            <Handle type="target" position={Position.Top} style={{ background: color, width: 6, height: 6, border: 'none' }} />
            <div style={{ color, fontSize: 9, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em' }}>{data.status ?? data.kind}</div>
            <div style={{ fontWeight: 600, fontSize: 12, marginTop: 2 }}>{data.label}</div>
            <Handle type="source" position={Position.Bottom} style={{ background: color, width: 6, height: 6, border: 'none' }} />
        </div>
    );
});
StepNode.displayName = 'StepNode';

export const STEP_NODE_TYPES = { step: StepNode };
