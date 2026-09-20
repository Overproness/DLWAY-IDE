// EXPLAIN plan tree — reactflow, left-to-right (root left, deeper nodes to
// the right), matching this app's Architecture Visualizer aesthetic. Node
// fill is cost-relative heat (green cheap -> red expensive); a red ring
// marks nodes with warnings. Click a node for its details card.

import React, { useCallback, useMemo, useState } from 'react';
import ReactFlow, { Background, Controls, Handle, Position, type Edge, type Node } from 'reactflow';
import 'reactflow/dist/style.css';
import type { PlanNode } from '../../../domain/modules/dbOptimizer';
import { flattenPlan, planEdges, heatColor, formatRows, type PlanLayoutNode } from '../../../application/modules/dbOptimizer/service';
import PlanNodeCard from './PlanNodeCard';

export interface PlanTreeProps {
    root: PlanNode;
    height?: number;
}

const COLUMN_W = 220;
const ROW_H = 70;

const PlanNodeBox: React.FC<{ data: { layout: PlanLayoutNode } }> = ({ data }) => {
    const { layout } = data;
    return (
        <div
            style={{
                width: 190,
                padding: '8px 10px',
                borderRadius: 'var(--radius-md)',
                background: heatColor(layout.heat),
                opacity: 0.85,
                border: layout.hasWarnings ? '2px solid var(--color-accent-red)' : '1px solid var(--color-border)',
                color: '#1a1a1a',
                fontSize: 11,
                cursor: 'pointer',
            }}
        >
            <Handle type="target" position={Position.Left} style={{ background: '#333', width: 6, height: 6, border: 'none' }} />
            <div style={{ fontWeight: 700 }}>{layout.label}</div>
            {layout.relation && <div style={{ opacity: 0.8 }}>{layout.relation}</div>}
            <div>
                cost {layout.costTotal.toFixed(0)} · rows {formatRows(layout.rows)}
            </div>
            {layout.hasWarnings && <div style={{ fontWeight: 700 }}>⚠ {layout.warnings.length}</div>}
            <Handle type="source" position={Position.Right} style={{ background: '#333', width: 6, height: 6, border: 'none' }} />
        </div>
    );
};

const nodeTypes = { planNode: PlanNodeBox };

const PlanTree: React.FC<PlanTreeProps> = ({ root, height = 360 }) => {
    const layoutNodes = useMemo(() => flattenPlan(root), [root]);
    const [selectedId, setSelectedId] = useState<string | null>(null);

    const { nodes, edges } = useMemo<{ nodes: Node[]; edges: Edge[] }>(() => {
        const depthCounts = new Map<number, number>();
        const nodes: Node[] = layoutNodes.map((n) => {
            const rowIndex = depthCounts.get(n.depth) ?? 0;
            depthCounts.set(n.depth, rowIndex + 1);
            return {
                id: n.id,
                type: 'planNode',
                position: { x: n.depth * COLUMN_W, y: rowIndex * ROW_H },
                data: { layout: n },
                draggable: false,
            };
        });
        const edges: Edge[] = planEdges(layoutNodes).map((e) => ({ ...e, animated: false, style: { stroke: 'var(--color-border-focus)' } }));
        return { nodes, edges };
    }, [layoutNodes]);

    const selected = layoutNodes.find((n) => n.id === selectedId);
    const selectedExtra = useMemo(() => {
        if (!selected) return null;
        function find(node: PlanNode): PlanNode | null {
            if (node.id === selected.id) return node;
            for (const c of node.children) {
                const found = find(c);
                if (found) return found;
            }
            return null;
        }
        return find(root);
    }, [selected, root]);

    const onNodeClick = useCallback((_: unknown, node: Node) => setSelectedId(node.id), []);

    return (
        <div style={{ position: 'relative', width: '100%', height }}>
            <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                onNodeClick={onNodeClick}
                fitView
                proOptions={{ hideAttribution: true }}
            >
                <Background />
                <Controls showInteractive={false} />
            </ReactFlow>
            {selected && selectedExtra && (
                <PlanNodeCard node={selected} extra={selectedExtra.extra} onClose={() => setSelectedId(null)} />
            )}
        </div>
    );
};

export default PlanTree;
