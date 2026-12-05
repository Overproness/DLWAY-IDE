import { describe, it, expect } from 'vitest';
import {
    validateDag,
    generateKfpPipeline,
    generateTfxPipeline,
    generateNativeManifest,
    resolveStepExecution,
    PIPELINE_TEMPLATES,
} from '../service';
import type { Pipeline, PipelineStep } from '../../../../domain/modules/pipelines';

function step(overrides: Partial<PipelineStep>): PipelineStep {
    return { id: 's1', kind: 'shell', name: 'step', params: {}, inputs: [], outputs: [], ...overrides };
}

describe('validateDag', () => {
    it('orders a simple linear chain topologically', () => {
        const steps = [step({ id: 'a' }), step({ id: 'b' }), step({ id: 'c' })];
        const edges = [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }];
        const result = validateDag(steps, edges);
        expect(result.errors).toEqual([]);
        expect(result.order).toEqual(['a', 'b', 'c']);
    });

    it('detects a cycle and returns no order', () => {
        const steps = [step({ id: 'a' }), step({ id: 'b' })];
        const edges = [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }];
        const result = validateDag(steps, edges);
        expect(result.errors.some((e) => e.includes('cycle'))).toBe(true);
        expect(result.order).toEqual([]);
    });

    it('flags an edge referencing an unknown step', () => {
        const steps = [step({ id: 'a' })];
        const edges = [{ from: 'a', to: 'ghost' }];
        const result = validateDag(steps, edges);
        expect(result.errors.some((e) => e.includes('ghost'))).toBe(true);
    });

    it('accepts an input satisfied by an upstream step output', () => {
        const steps = [step({ id: 'a', outputs: ['data'] }), step({ id: 'b', inputs: ['data'] })];
        const edges = [{ from: 'a', to: 'b' }];
        expect(validateDag(steps, edges).errors).toEqual([]);
    });

    it('accepts an input that looks like an external file path with no producer', () => {
        const steps = [step({ id: 'a', inputs: ['data/reference.csv'] })];
        expect(validateDag(steps, []).errors).toEqual([]);
    });

    it('flags a logical-name input with no upstream producer and no file-like shape', () => {
        const steps = [step({ id: 'a', inputs: ['processed_data'] })];
        const result = validateDag(steps, []);
        expect(result.errors.some((e) => e.includes('processed_data'))).toBe(true);
    });
});

describe('generateKfpPipeline', () => {
    const pipeline: Pipeline = {
        id: 'p1',
        name: 'my-pipeline',
        target: 'kfp',
        steps: [
            { id: 'prep', kind: 'shell', name: 'prep', params: { command: 'prep.sh', args: ['--fast'] }, inputs: [], outputs: ['data'] },
            { id: 'train', kind: 'model-builder-train', name: 'train', params: {}, inputs: ['data'], outputs: ['model'] },
        ],
        edges: [{ from: 'prep', to: 'train' }],
    };

    it('generates a real KFP v2 component + pipeline for a shell step', () => {
        const code = generateKfpPipeline(pipeline, ['prep', 'train']);
        expect(code).toContain('from kfp import compiler, dsl');
        expect(code).toContain('@dsl.component');
        expect(code).toContain('subprocess.run(["prep.sh","--fast"], check=True)');
        expect(code).toContain('@dsl.pipeline(name="my-pipeline")');
    });

    it('wires task dependencies with .after()', () => {
        const code = generateKfpPipeline(pipeline, ['prep', 'train']);
        expect(code).toContain('train_task = train().after(prep_task)');
    });

    it('emits an honest NotImplementedError for integration steps with no cluster equivalent', () => {
        const code = generateKfpPipeline(pipeline, ['prep', 'train']);
        expect(code).toContain('raise NotImplementedError');
        expect(code).toContain("only run on the Native target");
    });
});

describe('generateTfxPipeline', () => {
    const pipeline: Pipeline = {
        id: 'p1',
        name: 'my-pipeline',
        target: 'tfx',
        steps: [{ id: 'pull', kind: 'dvc-pull', name: 'pull', params: {}, inputs: [], outputs: ['data'] }],
        edges: [],
    };

    it('uses the real TFX custom-component decorator', () => {
        const code = generateTfxPipeline(pipeline, ['pull']);
        expect(code).toContain('from tfx.dsl.component.experimental.decorators import component');
        expect(code).toContain('@component');
        expect(code).toContain('subprocess.run(["dvc","pull"], check=True)');
    });

    it('builds a tfx.dsl.Pipeline from the components list', () => {
        const code = generateTfxPipeline(pipeline, ['pull']);
        expect(code).toContain('tfx.dsl.Pipeline(');
        expect(code).toContain('components = [pull_component()]');
    });
});

describe('generateNativeManifest', () => {
    it('lists each step with its real command when available', () => {
        const pipeline: Pipeline = {
            id: 'p1',
            name: 'my-pipeline',
            target: 'native',
            steps: [{ id: 'pull', kind: 'dvc-pull', name: 'DVC pull', params: {}, inputs: [], outputs: [] }],
            edges: [],
        };
        const manifest = generateNativeManifest(pipeline, ['pull']);
        expect(manifest).toContain('1. DVC pull (dvc-pull)');
        expect(manifest).toContain('$ dvc pull');
    });

    it('notes integration steps as handled directly rather than a shell command', () => {
        const pipeline: Pipeline = {
            id: 'p1',
            name: 'my-pipeline',
            target: 'native',
            steps: [{ id: 'train', kind: 'model-builder-train', name: 'Train', params: {}, inputs: [], outputs: [] }],
            edges: [],
        };
        const manifest = generateNativeManifest(pipeline, ['train']);
        expect(manifest).toContain('handled directly by this app');
    });
});

describe('resolveStepExecution', () => {
    const root = '/root';
    const python = 'python3';

    it('resolves a shell step to a job', () => {
        const s = step({ kind: 'shell', params: { command: 'echo', args: ['hi'] } });
        const result = resolveStepExecution(s, root, python);
        expect(result).toEqual({ kind: 'job', spec: { label: 'step', program: 'echo', args: ['hi'], cwd: root } });
    });

    it('rejects a shell step missing params.command', () => {
        const result = resolveStepExecution(step({ kind: 'shell' }), root, python);
        expect(result.kind).toBe('unsupported');
    });

    it('resolves a python step to a job running the script via the detected python', () => {
        const s = step({ kind: 'python', params: { script: 'run.py', args: ['--x'] } });
        const result = resolveStepExecution(s, root, python);
        expect(result).toEqual({ kind: 'job', spec: { label: 'step', program: 'python3', args: ['run.py', '--x'], cwd: root } });
    });

    it('resolves a dvc-pull step by reusing the real DVC JobSpec builder', () => {
        const result = resolveStepExecution(step({ kind: 'dvc-pull' }), root, python);
        expect(result.kind).toBe('job');
        if (result.kind === 'job') expect(result.spec.args).toEqual(['pull']);
    });

    it('resolves a native serving-deploy step by reusing the real Model Serving JobSpec builder', () => {
        const s = step({ kind: 'serving-deploy', params: { setupName: 'my-model', server: 'native', port: 9090 } });
        const result = resolveStepExecution(s, root, python);
        expect(result.kind).toBe('job');
        if (result.kind === 'job') {
            expect(result.spec.args).toEqual(['/root/.dlway/modules/model-serving/my-model/serve.py', '--port', '9090']);
        }
    });

    it('resolves a torchserve serving-deploy step', () => {
        const s = step({ kind: 'serving-deploy', params: { setupName: 'my-model', server: 'torchserve' } });
        const result = resolveStepExecution(s, root, python);
        expect(result.kind).toBe('job');
        if (result.kind === 'job') expect(result.spec.program).toBe('torchserve');
    });

    it('resolves an automl step to the AutoML config its generated script is made from', () => {
        const s = step({ kind: 'automl', params: { engine: 'h2o', datasetPath: 'data.csv', target: 'price', task: 'regression', budgetSeconds: 120 } });
        expect(resolveStepExecution(s, root, python)).toEqual({
            kind: 'automl',
            config: { engine: 'h2o', datasetPath: 'data.csv', task: 'regression', target: 'price', budget: { kind: 'time', value: 120 }, metric: 'r2', cvFolds: 5 },
        });
    });

    it('defaults an automl step to FLAML, classification, accuracy and a minute', () => {
        const result = resolveStepExecution(step({ kind: 'automl', params: { datasetPath: 'd.csv', target: 'y' } }), root, python);
        expect(result).toMatchObject({ kind: 'automl', config: { engine: 'flaml', task: 'classification', metric: 'accuracy', budget: { kind: 'time', value: 60 } } });
    });

    it('rejects an automl step without a dataset and target, and the retired native engine', () => {
        expect(resolveStepExecution(step({ kind: 'automl', params: { engine: 'flaml' } }), root, python).kind).toBe('unsupported');
        const native = resolveStepExecution(step({ kind: 'automl', params: { engine: 'native', datasetPath: 'd.csv', target: 'y' } }), root, python);
        expect(native.kind).toBe('unsupported');
        if (native.kind === 'unsupported') expect(native.reason).toContain('ML Studio');
    });

    it('resolves a monitoring-score step', () => {
        const s = step({ kind: 'monitoring-score', params: { monitorId: 'm1', dataPath: 'batch.csv' } });
        expect(resolveStepExecution(s, root, python)).toEqual({ kind: 'monitoring-score', monitorId: 'm1', dataPath: 'batch.csv', labelsPath: undefined, predsPath: undefined });
    });

    it('rejects a monitoring-score step missing required params', () => {
        const result = resolveStepExecution(step({ kind: 'monitoring-score' }), root, python);
        expect(result.kind).toBe('unsupported');
    });

    it('resolves a model-builder-train step to the design and device the runner is started with', () => {
        expect(resolveStepExecution(step({ kind: 'model-builder-train' }), root, python)).toEqual({ kind: 'model-builder-train', designId: undefined, device: 'auto' });
        expect(resolveStepExecution(step({ kind: 'model-builder-train', params: { designId: ' mg_1 ', device: 'cuda' } }), root, python)).toEqual({ kind: 'model-builder-train', designId: 'mg_1', device: 'cuda' });
    });

    it('says what to use instead of a step saved from the retired ML Studio', () => {
        const result = resolveStepExecution(step({ kind: 'ml-studio-train' }), root, python);
        expect(result.kind).toBe('unsupported');
        if (result.kind === 'unsupported') expect(result.reason).toContain('Train (Model Builder)');
    });
});

describe('PIPELINE_TEMPLATES', () => {
    it('every template is a valid, acyclic DAG with satisfied IO', () => {
        for (const [id, pipeline] of Object.entries(PIPELINE_TEMPLATES)) {
            const result = validateDag(pipeline.steps, pipeline.edges);
            expect(result.errors, `template ${id} should validate cleanly`).toEqual([]);
            expect(result.order.length).toBe(pipeline.steps.length);
        }
    });
});
