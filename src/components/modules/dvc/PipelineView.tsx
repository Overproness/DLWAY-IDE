// dvc.yaml pipeline DAG (reactflow), enriched with dvc.lock in-sync state.
// Falls back to a dependency-free stage list (no edges) when a live `dvc
// dag --json` hasn't been run yet — dvc.yaml alone still tells us the
// stage names.

import React, { useMemo, useState } from 'react';
import ReactFlow, { Background, Controls, Handle, Position, type Node, type Edge } from 'reactflow';
import 'reactflow/dist/style.css';
import type { DvcDag, DvcStage } from '../../../domain/modules/dvc';
import { layoutDag } from '../../../application/modules/dvc/service';

interface StageNodeData {
    label: string;
    inSync: boolean;
    onSelect: () => void;
}

const StageNode = React.memo(({ data }: { data: StageNodeData }) => (
    <div
        onClick={data.onSelect}
        style={{
            padding: '8px 12px',
            borderRadius: 6,
            background: 'var(--vscode-editor-background, #141414)',
            border: `1px solid ${data.inSync ? 'rgba(74,222,128,0.5)' : 'rgba(251,191,36,0.5)'}`,
            color: 'var(--vscode-editor-foreground, #fff)',
            cursor: 'pointer',
            minWidth: 120,
        }}
    >
        <Handle type="target" position={Position.Left} style={{ background: '#60a5fa', width: 6, height: 6, border: 'none' }} />
        <div style={{ fontWeight: 600, fontSize: 12 }}>{data.label}</div>
        <div style={{ fontSize: 9, opacity: 0.6, marginTop: 2 }}>{data.inSync ? 'up to date' : 'not yet run'}</div>
        <Handle type="source" position={Position.Right} style={{ background: '#60a5fa', width: 6, height: 6, border: 'none' }} />
    </div>
));
StageNode.displayName = 'StageNode';

const NODE_TYPES = { stage: StageNode };

export interface PipelineViewProps {
    dag: DvcDag | null;
    stages: DvcStage[];
}

const PipelineView: React.FC<PipelineViewProps> = ({ dag, stages }) => {
    const [selected, setSelected] = useState<string | null>(null);
    const stagesByName = useMemo(() => new Map(stages.map((s) => [s.name, s])), [stages]);
    const effectiveDag: DvcDag = useMemo(() => dag ?? { nodes: stages.map((s) => s.name), edges: [] }, [dag, stages]);
    const layout = useMemo(() => layoutDag(effectiveDag), [effectiveDag]);

    const nodes: Node[] = layout.nodes.map((n) => ({
        id: n.id,
        type: 'stage',
        position: { x: n.x, y: n.y },
        data: { label: n.label, inSync: stagesByName.get(n.id)?.inSync ?? false, onSelect: () => setSelected(n.id) },
    }));
    const edges: Edge[] = layout.edges.map((e) => ({ id: e.id, source: e.source, target: e.target }));
    const stage = selected ? stagesByName.get(selected) : null;

    if (effectiveDag.nodes.length === 0) {
        return <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>No dvc.yaml pipeline found in this workspace.</div>;
    }

    return (
        <div style={{ height: '100%', display: 'flex' }}>
            <div style={{ flex: 1 }}>
                <ReactFlow nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} fitView minZoom={0.3} proOptions={{ hideAttribution: true }}>
                    <Background color="#333" gap={20} />
                    <Controls showInteractive={false} />
                </ReactFlow>
            </div>
            {stage && (
                <div style={{ width: 240, flexShrink: 0, borderLeft: '1px solid var(--color-border)', padding: 12, fontSize: 12, overflowY: 'auto' }}>
                    <div style={{ fontWeight: 600, marginBottom: 8 }}>{stage.name}</div>
                    {stage.cmd && <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, opacity: 0.8, marginBottom: 8, wordBreak: 'break-all' }}>{stage.cmd}</div>}
                    <div style={{ opacity: 0.6, fontSize: 10, textTransform: 'uppercase', marginBottom: 4 }}>Deps</div>
                    {stage.deps.map((d) => (
                        <div key={d} style={{ fontSize: 11 }}>
                            {d}
                        </div>
                    ))}
                    <div style={{ opacity: 0.6, fontSize: 10, textTransform: 'uppercase', margin: '8px 0 4px' }}>Outs</div>
                    {stage.outs.map((o) => (
                        <div key={o} style={{ fontSize: 11 }}>
                            {o}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

export default PipelineView;
