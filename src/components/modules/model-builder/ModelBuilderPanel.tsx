// Visual Model Builder — drag-and-drop PyTorch model graph editor. Shape
// inference and code generation are pure TS (application/modules/modelBuilder
// /service.ts); this panel only manages canvas/graph state and the hand-off
// to ML Studio (plan 02) for actual training. See catalog/plans/24-ml-training-ui.md.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactFlow, { Background, Controls, type Node, type Edge } from 'reactflow';
import 'reactflow/dist/style.css';
import { useStore } from '../../../store';
import { modelBuilderRepository } from '../../../infrastructure/modules/modelBuilder';
import { getMlConfig, saveMlConfig, validateMlModelFile } from '../../../application/ml/mlStudio';
import { MODELS_DIR } from '../../../domain/ml/runContract';
import type {
    GraphEdge,
    LayerNode as LayerNodeModel,
    LayerParamValue,
    LayerType,
    ModelGraph,
    ModelGraphSummary,
} from '../../../domain/modules/modelBuilder';
import { LAYER_SPECS, TEMPLATES, defaultParamsFor, generatePythonCode, propagateShapes, topologicalOrder } from '../../../application/modules/modelBuilder/service';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner } from '../ModulePanelShell';
import LayerPalette from './LayerPalette';
import LayerNodeComponent, { type LayerNodeData } from './LayerNode';
import Inspector, { type InspectorSelection } from './Inspector';
import ValidationStrip from './ValidationStrip';
import CodePreview from './CodePreview';

const MODULE_ID = 'ml-training-ui';
const NODE_TYPES = { mbNode: LayerNodeComponent };
const ROW_HEIGHT = 108;

function orderOf(graph: ModelGraph): string[] {
    const order = topologicalOrder(graph.nodes, graph.edges);
    return 'error' in order ? graph.nodes.map((n) => n.id) : order;
}

function blankGraph(): ModelGraph {
    return { name: 'model', inputShape: [20], outputShape: [2], nodes: [], edges: [] };
}

const ModelBuilderPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const setLayoutMode = useStore((s) => s.setLayoutMode);
    const open = activeModulePanel === MODULE_ID;

    const [graphName, setGraphName] = useState('model');
    const [graph, setGraph] = useState<ModelGraph>(blankGraph());
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [savedGraphs, setSavedGraphs] = useState<ModelGraphSummary[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [generating, setGenerating] = useState(false);
    const [writingCode, setWritingCode] = useState(false);
    const [writeMessage, setWriteMessage] = useState<string | undefined>();
    const nextIdRef = useRef(1);

    useEffect(() => {
        if (!open || !activeRoot) return;
        modelBuilderRepository.list(activeRoot).then(setSavedGraphs).catch(() => {});
    }, [open, activeRoot]);

    const applyTemplate = useCallback((id: string) => {
        const tmpl = TEMPLATES[id];
        if (!tmpl) return;
        setGraph(JSON.parse(JSON.stringify(tmpl)));
        setGraphName(id);
        setSelectedId(null);
    }, []);

    const loadGraph = useCallback(
        (name: string) => {
            if (!activeRoot || !name) return;
            modelBuilderRepository
                .graphGet(activeRoot, name)
                .then((g) => {
                    if (g) {
                        setGraph(g);
                        setGraphName(name);
                        setSelectedId(null);
                    }
                })
                .catch((e) => setError(String(e)));
        },
        [activeRoot],
    );

    const saveGraph = useCallback(() => {
        if (!activeRoot || !graphName) return;
        modelBuilderRepository
            .graphSave(activeRoot, graphName, graph)
            .then(() => modelBuilderRepository.list(activeRoot).then(setSavedGraphs))
            .catch((e) => setError(String(e)));
    }, [activeRoot, graphName, graph]);

    const addLayer = useCallback((type: LayerType) => {
        const id = `node-${nextIdRef.current++}`;
        setGraph((prev) => {
            const order = orderOf(prev);
            const newNode: LayerNodeModel = { id, type, params: defaultParamsFor(type) };
            const edges: GraphEdge[] = [...prev.edges];
            if (order.length > 0) edges.push({ from: order[order.length - 1], to: id });
            return { ...prev, nodes: [...prev.nodes, newNode], edges };
        });
        setSelectedId(id);
    }, []);

    const deleteLayer = useCallback((id: string) => {
        setGraph((prev) => {
            const order = orderOf(prev);
            const idx = order.indexOf(id);
            const pred = idx > 0 ? order[idx - 1] : null;
            const succ = idx >= 0 && idx < order.length - 1 ? order[idx + 1] : null;
            const nodes = prev.nodes.filter((n) => n.id !== id);
            let edges = prev.edges.filter((e) => e.from !== id && e.to !== id);
            if (pred && succ) edges = [...edges, { from: pred, to: succ }];
            return { ...prev, nodes, edges };
        });
        setSelectedId((sel) => (sel === id ? null : sel));
    }, []);

    const moveLayer = useCallback((id: string, direction: 'up' | 'down') => {
        setGraph((prev) => {
            const order = orderOf(prev);
            const idx = order.indexOf(id);
            const swapWith = direction === 'up' ? idx - 1 : idx + 1;
            if (idx < 0 || swapWith < 0 || swapWith >= order.length) return prev;
            const newOrder = [...order];
            [newOrder[idx], newOrder[swapWith]] = [newOrder[swapWith], newOrder[idx]];
            const edges: GraphEdge[] = [];
            for (let i = 0; i < newOrder.length - 1; i++) edges.push({ from: newOrder[i], to: newOrder[i + 1] });
            return { ...prev, edges };
        });
    }, []);

    const changeParam = useCallback((id: string, key: string, value: LayerParamValue) => {
        setGraph((prev) => ({ ...prev, nodes: prev.nodes.map((n) => (n.id === id ? { ...n, params: { ...n.params, [key]: value } } : n)) }));
    }, []);

    const changeInputShape = useCallback((shape: number[]) => setGraph((prev) => ({ ...prev, inputShape: shape })), []);
    const changeOutputShape = useCallback((shape: number[]) => setGraph((prev) => ({ ...prev, outputShape: shape })), []);

    const order = useMemo(() => orderOf(graph), [graph]);
    const nodesById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);
    const shapeResults = useMemo(() => propagateShapes(graph), [graph]);
    const shapeById = useMemo(() => new Map(shapeResults.map((r) => [r.nodeId, r])), [shapeResults]);
    const codegen = useMemo(() => generatePythonCode(graph), [graph]);
    const code = 'code' in codegen ? codegen.code : null;
    const codegenError = 'error' in codegen ? codegen.error : undefined;
    const codegenWarnings = 'warnings' in codegen ? codegen.warnings : [];

    const selection: InspectorSelection | null = useMemo(() => {
        if (!selectedId) return null;
        if (selectedId === '__input__') return { kind: 'input' };
        if (selectedId === '__output__') return { kind: 'output' };
        const node = nodesById.get(selectedId);
        return node ? { kind: 'layer', node } : null;
    }, [selectedId, nodesById]);

    const flowNodes: Node<LayerNodeData>[] = useMemo(() => {
        const out: Node<LayerNodeData>[] = [];
        out.push({
            id: '__input__',
            type: 'mbNode',
            position: { x: 0, y: 0 },
            draggable: false,
            data: {
                kind: 'input',
                label: 'Input',
                shapeText: `[B, ${graph.inputShape.join(', ')}]`,
                hasError: false,
                selected: selectedId === '__input__',
                onSelect: () => setSelectedId('__input__'),
            },
        });
        order.forEach((id, i) => {
            const node = nodesById.get(id);
            if (!node) return;
            const spec = LAYER_SPECS[node.type];
            const sr = shapeById.get(id);
            const summary = spec.paramSchema.map((f) => `${f.key}=${node.params[f.key] ?? f.default}`).join(', ');
            out.push({
                id,
                type: 'mbNode',
                position: { x: 0, y: (i + 1) * ROW_HEIGHT },
                draggable: false,
                data: {
                    kind: 'layer',
                    label: spec.label,
                    category: spec.category,
                    paramsSummary: summary || undefined,
                    shapeText: sr?.error ? 'shape error' : `[B, ${(sr?.outShape ?? []).join(', ')}]`,
                    hasError: !!sr?.error,
                    selected: selectedId === id,
                    onSelect: () => setSelectedId(id),
                    onDelete: () => deleteLayer(id),
                },
            });
        });
        out.push({
            id: '__output__',
            type: 'mbNode',
            position: { x: 0, y: (order.length + 1) * ROW_HEIGHT },
            draggable: false,
            data: {
                kind: 'output',
                label: 'Output',
                shapeText: `[B, ${graph.outputShape.join(', ')}]`,
                hasError: false,
                selected: selectedId === '__output__',
                onSelect: () => setSelectedId('__output__'),
            },
        });
        return out;
    }, [graph, order, nodesById, shapeById, selectedId, deleteLayer]);

    const flowEdges: Edge[] = useMemo(() => {
        const es: Edge[] = [];
        if (order.length > 0) {
            es.push({ id: 'e-input', source: '__input__', target: order[0] });
            for (let i = 0; i < order.length - 1; i++) es.push({ id: `e-${order[i]}-${order[i + 1]}`, source: order[i], target: order[i + 1] });
            es.push({ id: 'e-output', source: order[order.length - 1], target: '__output__' });
        } else {
            es.push({ id: 'e-empty', source: '__input__', target: '__output__' });
        }
        return es;
    }, [order]);

    const writeCode = useCallback(async () => {
        if (!activeRoot || !code) return;
        setWritingCode(true);
        try {
            await modelBuilderRepository.writeCode(activeRoot, graphName, code);
            setWriteMessage('Written.');
        } catch (e) {
            setWriteMessage(String(e));
        } finally {
            setWritingCode(false);
            setTimeout(() => setWriteMessage(undefined), 3000);
        }
    }, [activeRoot, graphName, code]);

    const generateAndTrain = useCallback(async () => {
        if (!activeRoot || !code) return;
        setGenerating(true);
        setError(null);
        try {
            await modelBuilderRepository.graphSave(activeRoot, graphName, graph);
            await modelBuilderRepository.writeCode(activeRoot, graphName, code);
            const path = `${MODELS_DIR}/${graphName}.py`;
            const validation = await validateMlModelFile(activeRoot, path);
            if (!validation.ok) {
                setError(`Generated model failed validation: ${validation.error ?? 'unknown error'}`);
                return;
            }
            const config = await getMlConfig(activeRoot);
            await saveMlConfig(activeRoot, { ...config, model_source: 'file', model_path: path });
            setLayoutMode('ml-studio');
        } catch (e) {
            setError(String(e));
        } finally {
            setGenerating(false);
        }
    }, [activeRoot, graphName, graph, code, setLayoutMode]);

    const hasShapeError = shapeResults.some((r) => r.error);
    const status = `${graphName} · ${graph.nodes.length} layer${graph.nodes.length === 1 ? '' : 's'} · shapes ${hasShapeError ? '✗' : '✓'}`;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="Model Builder"
            codicon="circuit-board"
            status={status}
            actions={
                <>
                    <input
                        className="settings-input"
                        style={{ width: 110, fontSize: 11 }}
                        value={graphName}
                        onChange={(e) => setGraphName(e.target.value)}
                        title="Model name"
                    />
                    <select
                        className="settings-select"
                        style={{ fontSize: 11 }}
                        value=""
                        onChange={(e) => e.target.value && applyTemplate(e.target.value)}
                        title="Start from a template"
                    >
                        <option value="">Template…</option>
                        <option value="tabular-mlp">Tabular MLP</option>
                        <option value="small-cnn">Small CNN</option>
                        <option value="rnn-classifier">RNN Classifier</option>
                    </select>
                    {savedGraphs.length > 0 && (
                        <select
                            className="settings-select"
                            style={{ fontSize: 11 }}
                            value=""
                            onChange={(e) => e.target.value && loadGraph(e.target.value)}
                            title="Load a saved graph"
                        >
                            <option value="">Load…</option>
                            {savedGraphs.map((g) => (
                                <option key={g.name} value={g.name}>
                                    {g.name} ({g.layerCount})
                                </option>
                            ))}
                        </select>
                    )}
                    <button type="button" className="settings-button" onClick={saveGraph}>
                        Save
                    </button>
                    <button
                        type="button"
                        className="settings-button success"
                        disabled={!code || generating}
                        title={!code ? 'Fix the shape errors before generating' : 'Write the model, validate it, and open ML Studio pre-loaded with it'}
                        onClick={generateAndTrain}
                    >
                        {generating ? 'Generating…' : 'Generate & Train'}
                    </button>
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="circuit-board" message="Open a folder to use the Visual Model Builder." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
                        <LayerPalette onAdd={addLayer} />
                        <div
                            style={{ flex: 1, minHeight: 0 }}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => {
                                const t = e.dataTransfer.getData('application/dlway-layer-type');
                                if (t) addLayer(t as LayerType);
                            }}
                        >
                            <ReactFlow nodes={flowNodes} edges={flowEdges} nodeTypes={NODE_TYPES} fitView minZoom={0.2} proOptions={{ hideAttribution: true }}>
                                <Background color="#333" gap={20} />
                                <Controls showInteractive={false} />
                            </ReactFlow>
                        </div>
                        <Inspector
                            selection={selection}
                            shapeResult={selection?.kind === 'layer' ? shapeById.get(selection.node.id) : undefined}
                            inputShape={graph.inputShape}
                            outputShape={graph.outputShape}
                            onChangeParam={changeParam}
                            onChangeInputShape={changeInputShape}
                            onChangeOutputShape={changeOutputShape}
                            onMove={moveLayer}
                            onDelete={deleteLayer}
                        />
                    </div>
                    <ValidationStrip
                        shapeResults={shapeResults}
                        nodesById={nodesById}
                        codegenError={codegenError}
                        codegenWarnings={codegenWarnings}
                        onJumpToNode={setSelectedId}
                    />
                    <CodePreview code={code} error={codegenError} onWrite={writeCode} writing={writingCode} writeMessage={writeMessage} />
                </div>
            )}
        </ModulePanelShell>
    );
};

export default ModelBuilderPanel;
