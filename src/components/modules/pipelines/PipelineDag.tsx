// Interactive DAG canvas — click a palette step to add it, drag to
// connect. Positions are UI-only (not part of the persisted Pipeline
// type, same convention as ModelBuilderPanel's canvas). Reused read-only
// for the Runs tab's live graph via `nodeStatuses`.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import ReactFlow, { Background, Controls, applyNodeChanges, type Node, type Edge, type Connection, type NodeChange } from 'reactflow';
import 'reactflow/dist/style.css';
import type { NodeStatus, PipelineEdge, PipelineStep } from '../../../domain/modules/pipelines';
import { STEP_NODE_TYPES, type StepNodeData } from './StepNode';

export interface PipelineDagProps {
    steps: PipelineStep[];
    edges: PipelineEdge[];
    selectedId: string | null;
    onSelect: (id: string) => void;
    onConnect: (from: string, to: string) => void;
    nodeStatuses?: Record<string, NodeStatus>;
    readOnly?: boolean;
}

const ROW_H = 110;
const COL_W = 200;

const PipelineDag: React.FC<PipelineDagProps> = ({ steps, edges, selectedId, onSelect, onConnect, nodeStatuses, readOnly }) => {
    const positionsRef = useRef<Record<string, { x: number; y: number }>>({});
    const [nodes, setNodes] = useState<Node<StepNodeData>[]>([]);

    useEffect(() => {
        steps.forEach((s, i) => {
            if (!positionsRef.current[s.id]) {
                positionsRef.current[s.id] = { x: (i % 4) * COL_W, y: Math.floor(i / 4) * ROW_H };
            }
        });
        setNodes(
            steps.map((s) => ({
                id: s.id,
                type: 'step',
                position: positionsRef.current[s.id],
                draggable: !readOnly,
                data: { label: s.name, kind: s.kind, status: nodeStatuses?.[s.id], selected: selectedId === s.id, onSelect: () => onSelect(s.id) },
            })),
        );
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [steps, selectedId, nodeStatuses, readOnly]);

    const onNodesChange = useCallback((changes: NodeChange[]) => {
        setNodes((nds) => applyNodeChanges(changes, nds));
        changes.forEach((c) => {
            if (c.type === 'position' && c.position) positionsRef.current[c.id] = c.position;
        });
    }, []);

    const flowEdges: Edge[] = edges.map((e) => ({ id: `${e.from}-${e.to}`, source: e.from, target: e.to }));

    const handleConnect = useCallback(
        (connection: Connection) => {
            if (connection.source && connection.target) onConnect(connection.source, connection.target);
        },
        [onConnect],
    );

    return (
        <ReactFlow
            nodes={nodes}
            edges={flowEdges}
            nodeTypes={STEP_NODE_TYPES}
            onNodesChange={onNodesChange}
            onConnect={readOnly ? undefined : handleConnect}
            fitView
            minZoom={0.2}
            proOptions={{ hideAttribution: true }}
        >
            <Background color="#333" gap={20} />
            <Controls showInteractive={false} />
        </ReactFlow>
    );
};

export default PipelineDag;
