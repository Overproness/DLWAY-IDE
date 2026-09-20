// Entity <-> feature view <-> service relationship graph (reactflow),
// following the ArchitectureGraph aesthetic (kicker label + accent border).

import React, { useMemo } from 'react';
import ReactFlow, { Background, Controls, Handle, Position, type Node, type Edge } from 'reactflow';
import 'reactflow/dist/style.css';
import type { FeastRegistry } from '../../../domain/modules/featureStore';
import { buildFeastGraph, type FeastGraphNode } from '../../../application/modules/featureStore/service';

const KIND_COLOR: Record<FeastGraphNode['kind'], string> = { entity: '#60a5fa', view: '#a78bfa', service: '#4ade80' };
const KIND_LABEL: Record<FeastGraphNode['kind'], string> = { entity: 'Entity', view: 'Feature View', service: 'Feature Service' };

const FeastNode = React.memo(({ data }: { data: { label: string; kind: FeastGraphNode['kind'] } }) => (
    <div
        style={{
            padding: '8px 12px',
            borderRadius: 6,
            background: 'var(--vscode-editor-background, #141414)',
            border: `1px solid ${KIND_COLOR[data.kind]}80`,
            color: 'var(--vscode-editor-foreground, #fff)',
            minWidth: 140,
            boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
        }}
    >
        <Handle type="target" position={Position.Top} style={{ background: KIND_COLOR[data.kind], width: 6, height: 6, border: 'none' }} />
        <div style={{ color: KIND_COLOR[data.kind], fontSize: 9, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em' }}>{KIND_LABEL[data.kind]}</div>
        <div style={{ fontWeight: 600, fontSize: 12, marginTop: 2 }}>{data.label}</div>
        <Handle type="source" position={Position.Bottom} style={{ background: KIND_COLOR[data.kind], width: 6, height: 6, border: 'none' }} />
    </div>
));
FeastNode.displayName = 'FeastNode';

const NODE_TYPES = { feast: FeastNode };

const FeastGraph: React.FC<{ registry: FeastRegistry }> = ({ registry }) => {
    const layout = useMemo(() => buildFeastGraph(registry), [registry]);
    const nodes: Node[] = layout.nodes.map((n) => ({ id: n.id, type: 'feast', position: { x: n.x, y: n.y }, data: { label: n.label, kind: n.kind } }));
    const edges: Edge[] = layout.edges.map((e) => ({ id: e.id, source: e.source, target: e.target }));

    if (nodes.length === 0) {
        return <div style={{ padding: 24, opacity: 0.5, fontSize: 12 }}>No entities, feature views, or services to graph yet.</div>;
    }

    return (
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} fitView minZoom={0.2} proOptions={{ hideAttribution: true }}>
            <Background color="#333" gap={20} />
            <Controls showInteractive={false} />
        </ReactFlow>
    );
};

export default FeastGraph;
