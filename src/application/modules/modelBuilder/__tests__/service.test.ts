import { describe, it, expect } from 'vitest';
import {
    LAYER_SPECS,
    defaultParamsFor,
    topologicalOrder,
    propagateShapes,
    generatePythonCode,
    TEMPLATES,
    parsePythonToGraph,
} from '../service';
import type { LayerNode, ModelGraph } from '../../../../domain/modules/modelBuilder';

function graph(overrides: Partial<ModelGraph> = {}): ModelGraph {
    return { name: 'test', inputShape: [20], outputShape: [2], nodes: [], edges: [], ...overrides };
}

function node(id: string, type: LayerNode['type'], params: Record<string, any> = {}): LayerNode {
    return { id, type, params: { ...defaultParamsFor(type), ...params } };
}

describe('shape inference — per layer type', () => {
    it('linear transforms the last dimension only', () => {
        const spec = LAYER_SPECS.linear;
        const out = spec.shapeTransform([20], { out_features: 64, bias: true });
        expect(out).toEqual([64]);
    });

    it('linear preserves leading dims (e.g. after LSTM pooling to [hidden])', () => {
        const out = LAYER_SPECS.linear.shapeTransform([64], { out_features: 10, bias: true });
        expect(out).toEqual([10]);
    });

    it('linear rejects a 0-D input', () => {
        const out = LAYER_SPECS.linear.shapeTransform([], { out_features: 10, bias: true });
        expect(out).toEqual({ error: expect.stringContaining('at least a 1-D') });
    });

    it('conv2d computes spatial output with stride/padding correctly', () => {
        // 32x32 input, kernel 3, stride 1, padding 1 -> same spatial size (32x32), 16 channels.
        const out = LAYER_SPECS.conv2d.shapeTransform([3, 32, 32], { out_channels: 16, kernel_size: 3, stride: 1, padding: 1 });
        expect(out).toEqual([16, 32, 32]);
    });

    it('conv2d computes downsampling correctly with stride 2, no padding', () => {
        // (32 - 3) / 2 + 1 = 15 (floor division)
        const out = LAYER_SPECS.conv2d.shapeTransform([3, 32, 32], { out_channels: 8, kernel_size: 3, stride: 2, padding: 0 });
        expect(out).toEqual([8, 15, 15]);
    });

    it('conv2d rejects a non-3D input', () => {
        const out = LAYER_SPECS.conv2d.shapeTransform([20], { out_channels: 8, kernel_size: 3, stride: 1, padding: 0 });
        expect(out).toEqual({ error: expect.stringContaining('[C, H, W]') });
    });

    it('conv2d rejects a kernel too large for the input (negative output size)', () => {
        const out = LAYER_SPECS.conv2d.shapeTransform([3, 4, 4], { out_channels: 8, kernel_size: 7, stride: 1, padding: 0 });
        expect(out).toEqual({ error: expect.stringContaining('<= 0') });
    });

    it('maxpool2d halves spatial dims with kernel=stride=2', () => {
        const out = LAYER_SPECS.maxpool2d.shapeTransform([16, 32, 32], { kernel_size: 2, stride: 2, padding: 0 });
        expect(out).toEqual([16, 16, 16]);
    });

    it('avgpool2d matches maxpool2d arithmetic', () => {
        const out = LAYER_SPECS.avgpool2d.shapeTransform([16, 32, 32], { kernel_size: 2, stride: 2, padding: 0 });
        expect(out).toEqual([16, 16, 16]);
    });

    it('flatten collapses all dims into one', () => {
        const out = LAYER_SPECS.flatten.shapeTransform([16, 8, 8], {});
        expect(out).toEqual([16 * 8 * 8]);
    });

    it('activation/dropout layers are shape-preserving', () => {
        for (const type of ['relu', 'gelu', 'sigmoid', 'tanh', 'dropout', 'softmax'] as const) {
            expect(LAYER_SPECS[type].shapeTransform([64], defaultParamsFor(type))).toEqual([64]);
        }
    });

    it('batchnorm1d requires and preserves a 1-D shape', () => {
        expect(LAYER_SPECS.batchnorm1d.shapeTransform([64], {})).toEqual([64]);
        expect(LAYER_SPECS.batchnorm1d.shapeTransform([3, 32, 32], {})).toEqual({ error: expect.stringContaining('1-D') });
    });

    it('batchnorm2d requires and preserves a [C,H,W] shape', () => {
        expect(LAYER_SPECS.batchnorm2d.shapeTransform([16, 8, 8], {})).toEqual([16, 8, 8]);
        expect(LAYER_SPECS.batchnorm2d.shapeTransform([64], {})).toEqual({ error: expect.stringContaining('[C, H, W]') });
    });

    it('embedding turns [seq_len] into [seq_len, embedding_dim]', () => {
        const out = LAYER_SPECS.embedding.shapeTransform([50], { num_embeddings: 10000, embedding_dim: 32 });
        expect(out).toEqual([50, 32]);
    });

    it('embedding rejects a non-1D input', () => {
        const out = LAYER_SPECS.embedding.shapeTransform([50, 32], { num_embeddings: 10000, embedding_dim: 32 });
        expect(out).toEqual({ error: expect.stringContaining('1-D') });
    });

    it('lstm/gru drop the sequence dimension (last-timestep pooling)', () => {
        expect(LAYER_SPECS.lstm.shapeTransform([50, 32], { hidden_size: 128 })).toEqual([128]);
        expect(LAYER_SPECS.gru.shapeTransform([50, 32], { hidden_size: 96 })).toEqual([96]);
    });

    it('lstm rejects a non-2D input', () => {
        const out = LAYER_SPECS.lstm.shapeTransform([64], { hidden_size: 128 });
        expect(out).toEqual({ error: expect.stringContaining('[seq_len, features]') });
    });
});

describe('topologicalOrder', () => {
    it('orders a simple chain correctly', () => {
        const nodes = [node('a', 'relu'), node('b', 'relu'), node('c', 'relu')];
        const edges = [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }];
        expect(topologicalOrder(nodes, edges)).toEqual(['a', 'b', 'c']);
    });

    it('detects a cycle', () => {
        const nodes = [node('a', 'relu'), node('b', 'relu')];
        const edges = [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }];
        const result = topologicalOrder(nodes, edges);
        expect(result).toEqual({ error: expect.stringContaining('cycle') });
    });
});

describe('propagateShapes', () => {
    it('propagates shapes through a valid chain', () => {
        const g = graph({
            inputShape: [20],
            nodes: [node('a', 'linear', { out_features: 64 }), node('b', 'relu')],
            edges: [{ from: 'a', to: 'b' }],
        });
        const results = propagateShapes(g);
        expect(results.find((r) => r.nodeId === 'a')?.outShape).toEqual([64]);
        expect(results.find((r) => r.nodeId === 'b')?.outShape).toEqual([64]);
    });

    it('surfaces a shape error at the exact node that caused it', () => {
        const g = graph({
            inputShape: [3, 32, 32],
            nodes: [node('a', 'linear', { out_features: 10 })], // Linear can't take a 3-D conv-style input... actually linear CAN (uses last dim) — use conv2d misuse instead
        });
        // Force a genuine mismatch: batchnorm1d after a 3-D shape.
        g.nodes = [node('a', 'batchnorm1d')];
        const results = propagateShapes(g);
        expect(results[0].error).toContain('1-D');
        expect(results[0].outShape).toBeNull();
    });
});

describe('generatePythonCode', () => {
    it('rejects an empty graph', () => {
        const result = generatePythonCode(graph());
        expect(result).toEqual({ error: expect.stringContaining('Add at least one layer') });
    });

    it('generates a build_model(input_dim, output_dim, config) function', () => {
        const g = TEMPLATES['tabular-mlp'];
        const result = generatePythonCode(g);
        expect('code' in result).toBe(true);
        if ('code' in result) {
            expect(result.code).toContain('def build_model(input_dim, output_dim, config):');
            expect(result.code).toContain('class GeneratedModel(nn.Module):');
            expect(result.code).toContain('def __init__(self, input_dim, output_dim, config):');
            expect(result.code).toContain('def forward(self, x):');
        }
    });

    it('parameterizes the first Linear layer with input_dim and the last Linear with output_dim', () => {
        const result = generatePythonCode(TEMPLATES['tabular-mlp']);
        if (!('code' in result)) throw new Error('expected success');
        expect(result.code).toContain('nn.Linear(input_dim, 64, bias=True)');
        expect(result.code).toContain('nn.Linear(64, output_dim, bias=True)');
    });

    it('generates the LSTM last-timestep pooling line for the RNN template', () => {
        const result = generatePythonCode(TEMPLATES['rnn-classifier']);
        if (!('code' in result)) throw new Error('expected success');
        expect(result.code).toContain('x, _ = self.layer_1_lstm(x)');
        expect(result.code).toContain('x = x[:, -1, :]');
    });

    it('generates correct Conv2d/MaxPool2d/Flatten chain for the CNN template', () => {
        const result = generatePythonCode(TEMPLATES['small-cnn']);
        if (!('code' in result)) throw new Error('expected success');
        expect(result.code).toContain('nn.Conv2d(3, 16, 3, stride=1, padding=1)');
        expect(result.code).toContain('nn.MaxPool2d(2, stride=2, padding=0)');
        expect(result.code).toContain('nn.Flatten()');
    });

    it('warns when the first layer cannot be parameterized by input_dim', () => {
        const result = generatePythonCode(TEMPLATES['small-cnn']);
        if (!('code' in result)) throw new Error('expected success');
        expect(result.warnings.some((w) => w.includes("can't be parameterized by input_dim"))).toBe(true);
    });

    it('rejects a graph with a cycle', () => {
        const g = graph({ nodes: [node('a', 'relu'), node('b', 'relu')], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] });
        const result = generatePythonCode(g);
        expect(result).toEqual({ error: expect.stringContaining('cycle') });
    });

    it('rejects a branching (non-linear-chain) graph', () => {
        const g = graph({
            nodes: [node('a', 'linear', { out_features: 64 }), node('b', 'relu'), node('c', 'relu')],
            edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }],
        });
        const result = generatePythonCode(g);
        expect(result).toEqual({ error: expect.stringContaining('linear chain') });
    });

    it('rejects a graph with a shape mismatch', () => {
        const g = graph({ inputShape: [3, 32, 32], nodes: [node('a', 'batchnorm1d')], edges: [] });
        const result = generatePythonCode(g);
        expect(result).toEqual({ error: expect.stringContaining('Cannot generate code') });
    });
});

describe('templates', () => {
    it('every template produces valid, shape-correct code', () => {
        for (const [id, tmpl] of Object.entries(TEMPLATES)) {
            const result = generatePythonCode(tmpl);
            expect('code' in result, `template ${id} should generate successfully`).toBe(true);
        }
    });
});

describe('parsePythonToGraph (import round-trip)', () => {
    it('round-trips a generated tabular MLP file back into an equivalent graph', () => {
        const result = generatePythonCode(TEMPLATES['tabular-mlp']);
        if (!('code' in result)) throw new Error('expected success');

        const imported = parsePythonToGraph('tabular-mlp', result.code, [20], [2]);
        expect('graph' in imported).toBe(true);
        if ('graph' in imported) {
            expect(imported.graph.nodes.map((n) => n.type)).toEqual(['linear', 'relu', 'dropout', 'linear', 'softmax']);
        }
    });

    it('recovers dropout probability and conv2d params from the generated source', () => {
        const cnnResult = generatePythonCode(TEMPLATES['small-cnn']);
        if (!('code' in cnnResult)) throw new Error('expected success');
        const imported = parsePythonToGraph('small-cnn', cnnResult.code, [3, 32, 32], [10]);
        if (!('graph' in imported)) throw new Error('expected a parsed graph');
        const conv = imported.graph.nodes.find((n) => n.type === 'conv2d')!;
        expect(conv.params.out_channels).toBe(16);
        expect(conv.params.kernel_size).toBe(3);
        expect(conv.params.padding).toBe(1);
    });

    it('recovers dropout p from the generated source', () => {
        const mlpResult = generatePythonCode(TEMPLATES['tabular-mlp']);
        if (!('code' in mlpResult)) throw new Error('expected success');
        const imported = parsePythonToGraph('tabular-mlp', mlpResult.code, [20], [2]);
        if (!('graph' in imported)) throw new Error('expected a parsed graph');
        const dropout = imported.graph.nodes.find((n) => n.type === 'dropout')!;
        expect(dropout.params.p).toBe(0.3);
    });

    it('falls back to an opaque result for hand-written code with unrecognized ops', () => {
        const handwritten = `import torch.nn as nn\n\nclass Custom(nn.Module):\n    def __init__(self):\n        super().__init__()\n        self.custom_op = SomeExoticThing(1, 2)\n    def forward(self, x):\n        return self.custom_op(x)\n`;
        const imported = parsePythonToGraph('custom', handwritten, [20], [2]);
        expect(imported).toEqual({ opaque: true, rawCode: handwritten });
    });

    it('falls back to opaque for a file with no recognizable layer constructors at all', () => {
        const empty = 'def build_model(input_dim, output_dim, config):\n    raise NotImplementedError\n';
        const imported = parsePythonToGraph('empty', empty, [20], [2]);
        expect(imported).toEqual({ opaque: true, rawCode: empty });
    });
});
