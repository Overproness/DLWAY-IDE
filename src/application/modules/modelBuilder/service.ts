// Visual Model Builder — the actual deliverable per the plan's design
// note: shape inference + code generation are pure TS here (instant
// feedback, fully testable); the backend only persists files.

import type { GraphEdge, LayerNode, LayerParamValue, LayerType, ModelGraph, ShapeResult } from '../../../domain/modules/modelBuilder';

// --- layer parameter schema -----------------------------------------

export interface ParamFieldSpec {
    key: string;
    label: string;
    kind: 'number' | 'boolean';
    default: LayerParamValue;
}

export interface LayerSpec {
    type: LayerType;
    label: string;
    category: 'Core' | 'Activation' | 'Norm/Reg' | 'Conv/Pool' | 'Sequence';
    pytorchClass: string;
    paramSchema: ParamFieldSpec[];
    /** Ordered Python constructor argument source fragments. */
    ctorArgs: (inShape: number[], params: Record<string, LayerParamValue>) => string[];
    shapeTransform: (inShape: number[], params: Record<string, LayerParamValue>) => number[] | { error: string };
    /** One or more Python forward-pass statements (indentation added by the caller). */
    forwardLines: (attr: string) => string[];
}

function num(params: Record<string, LayerParamValue>, key: string): number {
    return typeof params[key] === 'number' ? (params[key] as number) : Number(params[key]);
}

function bool(params: Record<string, LayerParamValue>, key: string): boolean {
    return Boolean(params[key]);
}

export const LAYER_SPECS: Record<LayerType, LayerSpec> = {
    linear: {
        type: 'linear',
        label: 'Linear',
        category: 'Core',
        pytorchClass: 'nn.Linear',
        paramSchema: [
            { key: 'out_features', label: 'Output features', kind: 'number', default: 64 },
            { key: 'bias', label: 'Bias', kind: 'boolean', default: true },
        ],
        ctorArgs: (inShape, params) => {
            const inFeatures = inShape[inShape.length - 1];
            return [`${inFeatures}`, `${num(params, 'out_features')}`, `bias=${bool(params, 'bias') ? 'True' : 'False'}`];
        },
        shapeTransform: (inShape, params) => {
            if (inShape.length < 1) return { error: 'Linear requires at least a 1-D input shape' };
            return [...inShape.slice(0, -1), num(params, 'out_features')];
        },
        forwardLines: (attr) => [`x = self.${attr}(x)`],
    },
    conv2d: {
        type: 'conv2d',
        label: 'Conv2d',
        category: 'Conv/Pool',
        pytorchClass: 'nn.Conv2d',
        paramSchema: [
            { key: 'out_channels', label: 'Output channels', kind: 'number', default: 16 },
            { key: 'kernel_size', label: 'Kernel size', kind: 'number', default: 3 },
            { key: 'stride', label: 'Stride', kind: 'number', default: 1 },
            { key: 'padding', label: 'Padding', kind: 'number', default: 0 },
        ],
        ctorArgs: (inShape, params) => [`${inShape[0]}`, `${num(params, 'out_channels')}`, `${num(params, 'kernel_size')}`, `stride=${num(params, 'stride')}`, `padding=${num(params, 'padding')}`],
        shapeTransform: (inShape, params) => {
            if (inShape.length !== 3) return { error: 'Conv2d requires a [C, H, W] input shape' };
            const [, h, w] = inShape;
            const k = num(params, 'kernel_size');
            const s = num(params, 'stride');
            const p = num(params, 'padding');
            const newH = Math.floor((h + 2 * p - k) / s) + 1;
            const newW = Math.floor((w + 2 * p - k) / s) + 1;
            if (newH <= 0 || newW <= 0) return { error: 'Conv2d output spatial size is <= 0 — kernel/stride/padding too aggressive for this input' };
            return [num(params, 'out_channels'), newH, newW];
        },
        forwardLines: (attr) => [`x = self.${attr}(x)`],
    },
    maxpool2d: {
        type: 'maxpool2d',
        label: 'MaxPool2d',
        category: 'Conv/Pool',
        pytorchClass: 'nn.MaxPool2d',
        paramSchema: [
            { key: 'kernel_size', label: 'Kernel size', kind: 'number', default: 2 },
            { key: 'stride', label: 'Stride', kind: 'number', default: 2 },
            { key: 'padding', label: 'Padding', kind: 'number', default: 0 },
        ],
        ctorArgs: (_inShape, params) => [`${num(params, 'kernel_size')}`, `stride=${num(params, 'stride')}`, `padding=${num(params, 'padding')}`],
        shapeTransform: (inShape, params) => {
            if (inShape.length !== 3) return { error: 'MaxPool2d requires a [C, H, W] input shape' };
            const [c, h, w] = inShape;
            const k = num(params, 'kernel_size');
            const s = num(params, 'stride');
            const p = num(params, 'padding');
            const newH = Math.floor((h + 2 * p - k) / s) + 1;
            const newW = Math.floor((w + 2 * p - k) / s) + 1;
            if (newH <= 0 || newW <= 0) return { error: 'MaxPool2d output spatial size is <= 0 — kernel/stride/padding too aggressive for this input' };
            return [c, newH, newW];
        },
        forwardLines: (attr) => [`x = self.${attr}(x)`],
    },
    avgpool2d: {
        type: 'avgpool2d',
        label: 'AvgPool2d',
        category: 'Conv/Pool',
        pytorchClass: 'nn.AvgPool2d',
        paramSchema: [
            { key: 'kernel_size', label: 'Kernel size', kind: 'number', default: 2 },
            { key: 'stride', label: 'Stride', kind: 'number', default: 2 },
            { key: 'padding', label: 'Padding', kind: 'number', default: 0 },
        ],
        ctorArgs: (_inShape, params) => [`${num(params, 'kernel_size')}`, `stride=${num(params, 'stride')}`, `padding=${num(params, 'padding')}`],
        shapeTransform: (inShape, params) => {
            if (inShape.length !== 3) return { error: 'AvgPool2d requires a [C, H, W] input shape' };
            const [c, h, w] = inShape;
            const k = num(params, 'kernel_size');
            const s = num(params, 'stride');
            const p = num(params, 'padding');
            const newH = Math.floor((h + 2 * p - k) / s) + 1;
            const newW = Math.floor((w + 2 * p - k) / s) + 1;
            if (newH <= 0 || newW <= 0) return { error: 'AvgPool2d output spatial size is <= 0 — kernel/stride/padding too aggressive for this input' };
            return [c, newH, newW];
        },
        forwardLines: (attr) => [`x = self.${attr}(x)`],
    },
    flatten: {
        type: 'flatten',
        label: 'Flatten',
        category: 'Core',
        pytorchClass: 'nn.Flatten',
        paramSchema: [],
        ctorArgs: () => [],
        shapeTransform: (inShape) => [inShape.reduce((a, b) => a * b, 1)],
        forwardLines: (attr) => [`x = self.${attr}(x)`],
    },
    relu: passthroughSpec('relu', 'ReLU', 'nn.ReLU'),
    gelu: passthroughSpec('gelu', 'GELU', 'nn.GELU'),
    sigmoid: passthroughSpec('sigmoid', 'Sigmoid', 'nn.Sigmoid'),
    tanh: passthroughSpec('tanh', 'Tanh', 'nn.Tanh'),
    dropout: {
        type: 'dropout',
        label: 'Dropout',
        category: 'Norm/Reg',
        pytorchClass: 'nn.Dropout',
        paramSchema: [{ key: 'p', label: 'Drop probability', kind: 'number', default: 0.5 }],
        ctorArgs: (_inShape, params) => [`p=${num(params, 'p')}`],
        shapeTransform: (inShape) => inShape,
        forwardLines: (attr) => [`x = self.${attr}(x)`],
    },
    batchnorm1d: {
        type: 'batchnorm1d',
        label: 'BatchNorm1d',
        category: 'Norm/Reg',
        pytorchClass: 'nn.BatchNorm1d',
        paramSchema: [],
        ctorArgs: (inShape) => [`${inShape[0]}`],
        shapeTransform: (inShape) => {
            if (inShape.length !== 1) return { error: 'BatchNorm1d requires a 1-D [features] input shape' };
            return inShape;
        },
        forwardLines: (attr) => [`x = self.${attr}(x)`],
    },
    batchnorm2d: {
        type: 'batchnorm2d',
        label: 'BatchNorm2d',
        category: 'Norm/Reg',
        pytorchClass: 'nn.BatchNorm2d',
        paramSchema: [],
        ctorArgs: (inShape) => [`${inShape[0]}`],
        shapeTransform: (inShape) => {
            if (inShape.length !== 3) return { error: 'BatchNorm2d requires a [C, H, W] input shape' };
            return inShape;
        },
        forwardLines: (attr) => [`x = self.${attr}(x)`],
    },
    embedding: {
        type: 'embedding',
        label: 'Embedding',
        category: 'Sequence',
        pytorchClass: 'nn.Embedding',
        paramSchema: [
            { key: 'num_embeddings', label: 'Vocabulary size', kind: 'number', default: 10000 },
            { key: 'embedding_dim', label: 'Embedding dim', kind: 'number', default: 64 },
        ],
        ctorArgs: (_inShape, params) => [`${num(params, 'num_embeddings')}`, `${num(params, 'embedding_dim')}`],
        shapeTransform: (inShape, params) => {
            if (inShape.length !== 1) return { error: 'Embedding requires a 1-D [seq_len] input shape' };
            return [inShape[0], num(params, 'embedding_dim')];
        },
        forwardLines: (attr) => [`x = self.${attr}(x)`],
    },
    lstm: {
        type: 'lstm',
        label: 'LSTM',
        category: 'Sequence',
        pytorchClass: 'nn.LSTM',
        paramSchema: [{ key: 'hidden_size', label: 'Hidden size', kind: 'number', default: 64 }],
        ctorArgs: (inShape, params) => [`${inShape[1]}`, `${num(params, 'hidden_size')}`, 'batch_first=True'],
        shapeTransform: (inShape, params) => {
            if (inShape.length !== 2) return { error: 'LSTM requires a [seq_len, features] input shape (e.g. after Embedding)' };
            // Takes the last timestep's hidden state for classification, so
            // the sequence dimension is dropped after this layer — the
            // generated forward pass slices `x[:, -1, :]` accordingly.
            return [num(params, 'hidden_size')];
        },
        forwardLines: (attr) => [`x, _ = self.${attr}(x)`, 'x = x[:, -1, :]'],
    },
    gru: {
        type: 'gru',
        label: 'GRU',
        category: 'Sequence',
        pytorchClass: 'nn.GRU',
        paramSchema: [{ key: 'hidden_size', label: 'Hidden size', kind: 'number', default: 64 }],
        ctorArgs: (inShape, params) => [`${inShape[1]}`, `${num(params, 'hidden_size')}`, 'batch_first=True'],
        shapeTransform: (inShape, params) => {
            if (inShape.length !== 2) return { error: 'GRU requires a [seq_len, features] input shape (e.g. after Embedding)' };
            return [num(params, 'hidden_size')];
        },
        forwardLines: (attr) => [`x, _ = self.${attr}(x)`, 'x = x[:, -1, :]'],
    },
    softmax: {
        type: 'softmax',
        label: 'Softmax',
        category: 'Activation',
        pytorchClass: 'nn.Softmax',
        paramSchema: [],
        ctorArgs: () => ['dim=-1'],
        shapeTransform: (inShape) => inShape,
        forwardLines: (attr) => [`x = self.${attr}(x)`],
    },
};

function passthroughSpec(type: LayerType, label: string, pytorchClass: string): LayerSpec {
    return {
        type,
        label,
        category: 'Activation',
        pytorchClass,
        paramSchema: [],
        ctorArgs: () => [],
        shapeTransform: (inShape) => inShape,
        forwardLines: (attr) => [`x = self.${attr}(x)`],
    };
}

export function defaultParamsFor(type: LayerType): Record<string, LayerParamValue> {
    const out: Record<string, LayerParamValue> = {};
    for (const field of LAYER_SPECS[type].paramSchema) {
        out[field.key] = field.default;
    }
    return out;
}

// --- topological ordering (chain-friendly, DAG-tolerant) -----------------

/** Kahn's algorithm; returns node ids in dependency order, or an error if
 * the edges describe a cycle. Codegen additionally requires the result to
 * form a strict linear chain (checked separately in `generatePythonCode`). */
export function topologicalOrder(nodes: LayerNode[], edges: GraphEdge[]): string[] | { error: string } {
    const ids = nodes.map((n) => n.id);
    const inDegree = new Map<string, number>(ids.map((id) => [id, 0]));
    const adjacency = new Map<string, string[]>(ids.map((id) => [id, []]));

    for (const edge of edges) {
        if (!inDegree.has(edge.from) || !inDegree.has(edge.to)) continue;
        adjacency.get(edge.from)!.push(edge.to);
        inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
    }

    const queue = ids.filter((id) => inDegree.get(id) === 0);
    const order: string[] = [];
    while (queue.length > 0) {
        const id = queue.shift()!;
        order.push(id);
        for (const next of adjacency.get(id) ?? []) {
            inDegree.set(next, (inDegree.get(next) ?? 0) - 1);
            if (inDegree.get(next) === 0) queue.push(next);
        }
    }

    if (order.length !== ids.length) {
        return { error: 'The graph contains a cycle — model graphs must be acyclic.' };
    }
    return order;
}

// --- shape propagation -----------------------------------------------

export function propagateShapes(graph: ModelGraph): ShapeResult[] {
    const order = topologicalOrder(graph.nodes, graph.edges);
    if ('error' in order) {
        return graph.nodes.map((n) => ({ nodeId: n.id, outShape: null, error: order.error }));
    }

    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const results: ShapeResult[] = [];
    let currentShape: number[] | null = graph.inputShape;

    for (const nodeId of order) {
        const node = byId.get(nodeId);
        if (!node) continue;
        if (currentShape === null) {
            results.push({ nodeId, outShape: null, error: 'unreachable — upstream shape error' });
            continue;
        }
        const spec = LAYER_SPECS[node.type];
        const transformed = spec.shapeTransform(currentShape, node.params);
        if ('error' in transformed) {
            results.push({ nodeId, outShape: null, error: transformed.error });
            currentShape = null;
        } else {
            results.push({ nodeId, outShape: transformed });
            currentShape = transformed;
        }
    }
    return results;
}

// --- code generation ---------------------------------------------------

export interface CodegenResult {
    code: string;
    warnings: string[];
}

export type CodegenOutcome = CodegenResult | { error: string };

function isLinearChain(nodes: LayerNode[], edges: GraphEdge[], order: string[]): boolean {
    const outDegree = new Map<string, number>(nodes.map((n) => [n.id, 0]));
    const inDegree = new Map<string, number>(nodes.map((n) => [n.id, 0]));
    for (const e of edges) {
        outDegree.set(e.from, (outDegree.get(e.from) ?? 0) + 1);
        inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
    }
    return order.every((id) => (outDegree.get(id) ?? 0) <= 1 && (inDegree.get(id) ?? 0) <= 1);
}

/** Generates a `build_model(input_dim, output_dim, config) -> nn.Module`
 * Python file matching ML Studio's real custom-model contract
 * (`scripts/ml/train_classifier.py`). Requires the graph to be shape-valid
 * and a strict linear chain (v1 scope — see this file's module doc). */
export function generatePythonCode(graph: ModelGraph): CodegenOutcome {
    if (graph.nodes.length === 0) {
        return { error: 'Add at least one layer before generating code.' };
    }

    const order = topologicalOrder(graph.nodes, graph.edges);
    if ('error' in order) return order;
    if (!isLinearChain(graph.nodes, graph.edges, order)) {
        return { error: 'Code generation only supports a linear chain of layers in v1 — branching/merge nodes are not yet supported.' };
    }

    const shapes = propagateShapes(graph);
    const shapeError = shapes.find((s) => s.error);
    if (shapeError) {
        return { error: `Cannot generate code: ${shapeError.error} (node ${shapeError.nodeId})` };
    }

    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const shapeById = new Map(shapes.map((s) => [s.nodeId, s.outShape as number[]]));
    const warnings: string[] = [];

    let currentShape = graph.inputShape;
    const initLines: string[] = [];
    const forwardLines: string[] = [];
    const usedAttrCounts = new Map<LayerType, number>();

    order.forEach((nodeId, index) => {
        const node = byId.get(nodeId)!;
        const spec = LAYER_SPECS[node.type];
        const count = (usedAttrCounts.get(node.type) ?? 0) + 1;
        usedAttrCounts.set(node.type, count);
        const attr = `layer_${index}_${node.type}`;

        let args = spec.ctorArgs(currentShape, node.params);

        // Parameterize the entry/exit points so the generated model adapts
        // to whatever dataset it's actually trained on, matching the real
        // `build_model(input_dim, output_dim, config)` contract — rather
        // than baking in this graph's configured shapes as dead literals.
        if (index === 0 && (node.type === 'linear' || node.type === 'batchnorm1d' || node.type === 'embedding')) {
            args = [...args];
            args[0] = 'input_dim';
        } else if (index === 0) {
            warnings.push(`The first layer (${spec.label}) can't be parameterized by input_dim — this model expects a fixed input shape of [${graph.inputShape.join(', ')}].`);
        }

        const isLast = index === order.length - 1;
        const lastLinearIndex = [...order].reverse().find((id) => byId.get(id)!.type === 'linear');
        if (node.type === 'linear' && nodeId === lastLinearIndex) {
            args = [...args];
            args[1] = 'output_dim';
            if (!isLast) {
                warnings.push('output_dim was substituted into the last Linear layer, which is not the final layer in the chain — double check the layers after it preserve that shape.');
            }
        }

        initLines.push(`        self.${attr} = ${spec.pytorchClass}(${args.join(', ')})`);
        for (const line of spec.forwardLines(attr)) {
            forwardLines.push(`        ${line}`);
        }

        currentShape = shapeById.get(nodeId)!;
    });

    if (!order.some((id) => byId.get(id)!.type === 'linear')) {
        warnings.push('No Linear layer found — output_dim is not wired into this model; it always produces a fixed-size output regardless of the dataset.');
    }

    const code = `import torch
import torch.nn as nn


class GeneratedModel(nn.Module):
    def __init__(self, input_dim, output_dim, config):
        super().__init__()
${initLines.join('\n')}

    def forward(self, x):
${forwardLines.join('\n')}
        return x


def build_model(input_dim, output_dim, config):
    return GeneratedModel(input_dim, output_dim, config)
`;

    return { code, warnings };
}

// --- templates -----------------------------------------------------

function edge(from: string, to: string): GraphEdge {
    return { from, to };
}

export const TEMPLATES: Record<string, ModelGraph> = {
    'tabular-mlp': {
        name: 'tabular-mlp',
        inputShape: [20],
        outputShape: [2],
        nodes: [
            { id: 'n1', type: 'linear', params: { out_features: 64, bias: true } },
            { id: 'n2', type: 'relu', params: {} },
            { id: 'n3', type: 'dropout', params: { p: 0.3 } },
            { id: 'n4', type: 'linear', params: { out_features: 2, bias: true } },
            { id: 'n5', type: 'softmax', params: {} },
        ],
        edges: [edge('n1', 'n2'), edge('n2', 'n3'), edge('n3', 'n4'), edge('n4', 'n5')],
    },
    'small-cnn': {
        name: 'small-cnn',
        inputShape: [3, 32, 32],
        outputShape: [10],
        nodes: [
            { id: 'n1', type: 'conv2d', params: { out_channels: 16, kernel_size: 3, stride: 1, padding: 1 } },
            { id: 'n2', type: 'relu', params: {} },
            { id: 'n3', type: 'maxpool2d', params: { kernel_size: 2, stride: 2, padding: 0 } },
            { id: 'n4', type: 'flatten', params: {} },
            { id: 'n5', type: 'linear', params: { out_features: 10, bias: true } },
            { id: 'n6', type: 'softmax', params: {} },
        ],
        edges: [edge('n1', 'n2'), edge('n2', 'n3'), edge('n3', 'n4'), edge('n4', 'n5'), edge('n5', 'n6')],
    },
    'rnn-classifier': {
        name: 'rnn-classifier',
        inputShape: [50],
        outputShape: [4],
        nodes: [
            { id: 'n1', type: 'embedding', params: { num_embeddings: 10000, embedding_dim: 64 } },
            { id: 'n2', type: 'lstm', params: { hidden_size: 64 } },
            { id: 'n3', type: 'linear', params: { out_features: 4, bias: true } },
            { id: 'n4', type: 'softmax', params: {} },
        ],
        edges: [edge('n1', 'n2'), edge('n2', 'n3'), edge('n3', 'n4')],
    },
};

// --- import parser (best-effort round-trip of OUR OWN generated files) ---

export type ImportResult = { graph: ModelGraph } | { opaque: true; rawCode: string };

const CTOR_LINE_RE = /self\.layer_(\d+)_(\w+)\s*=\s*nn\.(\w+)\(([^)]*)\)/g;

const CLASS_TO_TYPE: Record<string, LayerType> = {
    Linear: 'linear',
    Conv2d: 'conv2d',
    MaxPool2d: 'maxpool2d',
    AvgPool2d: 'avgpool2d',
    Flatten: 'flatten',
    ReLU: 'relu',
    GELU: 'gelu',
    Sigmoid: 'sigmoid',
    Tanh: 'tanh',
    Dropout: 'dropout',
    BatchNorm1d: 'batchnorm1d',
    BatchNorm2d: 'batchnorm2d',
    Embedding: 'embedding',
    LSTM: 'lstm',
    GRU: 'gru',
    Softmax: 'softmax',
};

/** Parses a Python constructor argument list back into an approximate
 * param record — only for the positions this module's own codegen
 * actually emits (see each layer's `ctorArgs`). `input_dim`/`output_dim`
 * placeholders (from the entry/exit parameterization) can't be resolved
 * to a concrete number here, so they fall back to that param's default. */
function parseArgsToParams(type: LayerType, argsStr: string): Record<string, LayerParamValue> {
    const defaults = defaultParamsFor(type);
    const rawArgs = argsStr.split(',').map((a) => a.trim()).filter(Boolean);
    const positional = rawArgs.filter((a) => !a.includes('='));
    const kwargs: Record<string, string> = {};
    for (const a of rawArgs) {
        const eq = a.indexOf('=');
        if (eq !== -1) kwargs[a.slice(0, eq).trim()] = a.slice(eq + 1).trim();
    }
    const asNumber = (s: string | undefined, fallback: LayerParamValue): LayerParamValue => {
        if (s === undefined || s === 'input_dim' || s === 'output_dim') return fallback;
        const n = Number(s);
        return Number.isFinite(n) ? n : fallback;
    };
    const asBool = (s: string | undefined, fallback: LayerParamValue): LayerParamValue => (s === undefined ? fallback : s === 'True');

    switch (type) {
        case 'linear':
            return { out_features: asNumber(positional[1], defaults.out_features), bias: asBool(kwargs.bias, defaults.bias) };
        case 'conv2d':
            return { out_channels: asNumber(positional[1], defaults.out_channels), kernel_size: asNumber(positional[2], defaults.kernel_size), stride: asNumber(kwargs.stride, defaults.stride), padding: asNumber(kwargs.padding, defaults.padding) };
        case 'maxpool2d':
        case 'avgpool2d':
            return { kernel_size: asNumber(positional[0], defaults.kernel_size), stride: asNumber(kwargs.stride, defaults.stride), padding: asNumber(kwargs.padding, defaults.padding) };
        case 'dropout':
            return { p: asNumber(kwargs.p, defaults.p) };
        case 'embedding':
            return { num_embeddings: asNumber(positional[0], defaults.num_embeddings), embedding_dim: asNumber(positional[1], defaults.embedding_dim) };
        case 'lstm':
        case 'gru':
            return { hidden_size: asNumber(positional[1], defaults.hidden_size) };
        default:
            return defaults;
    }
}

/** Best-effort: recognizes only the shape this module's own codegen
 * produces (`self.layer_N_type = nn.Class(...)` lines, in order),
 * recovering both layer type and (where unambiguous) parameter values. A
 * hand-written file with custom ops falls back to a single opaque node
 * that round-trips the raw source but isn't editable — documented,
 * matching the plan's own edge case. */
export function parsePythonToGraph(name: string, code: string, inputShape: number[], outputShape: number[]): ImportResult {
    const matches = [...code.matchAll(CTOR_LINE_RE)];
    if (matches.length === 0) {
        return { opaque: true, rawCode: code };
    }

    const nodes: LayerNode[] = [];
    const edges: GraphEdge[] = [];
    let previousId: string | null = null;

    for (const match of matches) {
        const [, index, , pytorchClass, argsStr] = match;
        const type = CLASS_TO_TYPE[pytorchClass];
        if (!type) {
            return { opaque: true, rawCode: code };
        }
        const id = `n${index}`;
        nodes.push({ id, type, params: parseArgsToParams(type, argsStr) });
        if (previousId) edges.push(edge(previousId, id));
        previousId = id;
    }

    return { graph: { name, inputShape, outputShape, nodes, edges } };
}
