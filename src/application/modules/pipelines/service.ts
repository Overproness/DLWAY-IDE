// MLOps Pipelines — the Track E composer. DAG validation (cycle
// detection + IO wiring), KFP v2 / TFX / native-manifest generation, and
// the step→execution mapping — the last one reuses plans 25/27's own
// JobSpec builders DIRECTLY (never re-implementing "how do I pull with
// dvc" or "how do I start a native server" a second time), the same
// cross-module-reuse pattern Track D's NIST/Compliance Reports/Exec
// Summary established for reading each other's data.
//
// KFP/TFX targets are for CLUSTER execution, where this app's Rust
// backend and `.dlway/` conventions don't exist — so the `model-builder-
// train`/`automl`/`monitoring-score` integration step kinds (which are
// inherently local to this app) generate an honest `NotImplementedError`
// placeholder for those two targets rather than a command that looks
// plausible but wouldn't actually run anywhere. Only `shell`/`python`/
// `dvc-pull` steps have a real cluster-portable command.

import type { JobSpec } from '../../../domain/modules/jobs';
import type { AutoMlConfig } from '../../../domain/modules/automl';
import type { Pipeline, PipelineEdge, PipelineStep } from '../../../domain/modules/pipelines';
import { buildPullJobSpec } from '../dvc/service';
import { buildNativeStartJobSpec, buildTorchserveStartJobSpec } from '../serving/service';

// --- DAG validation --------------------------------------------------

export interface DagValidation {
    errors: string[];
    /** Topological order of step ids; empty when the DAG is cyclic. */
    order: string[];
}

function looksLikeExternalFile(name: string): boolean {
    return name.includes('/') || name.includes('\\') || name.includes('.');
}

/** Cycle detection (Kahn's algorithm) + an IO-wiring check: every step's
 * declared input must either be produced by an upstream step's outputs,
 * or look like an external file path (a dataset/reference file the
 * pipeline reads but was never asked to produce) — a pragmatic, testable
 * rule given step inputs/outputs are plain string labels, not a typed
 * schema. */
export function validateDag(steps: PipelineStep[], edges: PipelineEdge[]): DagValidation {
    const errors: string[] = [];
    const ids = steps.map((s) => s.id);
    const idSet = new Set(ids);

    for (const e of edges) {
        if (!idSet.has(e.from)) errors.push(`Edge references unknown step '${e.from}'.`);
        if (!idSet.has(e.to)) errors.push(`Edge references unknown step '${e.to}'.`);
    }

    const inDegree = new Map<string, number>(ids.map((id) => [id, 0]));
    const adjacency = new Map<string, string[]>(ids.map((id) => [id, []]));
    for (const e of edges) {
        if (!idSet.has(e.from) || !idSet.has(e.to)) continue;
        adjacency.get(e.from)!.push(e.to);
        inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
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
        errors.push('The pipeline contains a cycle — steps must form a DAG.');
        return { errors, order: [] };
    }

    const byId = new Map(steps.map((s) => [s.id, s]));
    const producedSoFar = new Set<string>();
    for (const id of order) {
        const step = byId.get(id)!;
        for (const input of step.inputs) {
            if (producedSoFar.has(input) || looksLikeExternalFile(input)) continue;
            errors.push(`Step '${step.name}' expects input '${input}', which no upstream step produces (and it isn't an external file path).`);
        }
        for (const output of step.outputs) producedSoFar.add(output);
    }

    return { errors, order };
}

// --- step -> real command preview (shell/python/dvc-pull only) ---------

function stepCommandPreview(step: PipelineStep): string[] | null {
    switch (step.kind) {
        case 'shell': {
            const command = typeof step.params.command === 'string' ? step.params.command : '';
            const args = Array.isArray(step.params.args) ? step.params.args.map(String) : [];
            return command ? [command, ...args] : null;
        }
        case 'python': {
            const script = typeof step.params.script === 'string' ? step.params.script : '';
            const args = Array.isArray(step.params.args) ? step.params.args.map(String) : [];
            return script ? ['python', script, ...args] : null;
        }
        case 'dvc-pull': {
            const remote = typeof step.params.remote === 'string' ? step.params.remote : undefined;
            return ['dvc', 'pull', ...(remote ? ['-r', remote] : [])];
        }
        default:
            return null;
    }
}

function pyIdentifier(id: string): string {
    const cleaned = id.replace(/[^a-zA-Z0-9_]/g, '_');
    return /^[0-9]/.test(cleaned) ? `s_${cleaned}` : cleaned;
}

// --- KFP v2 generator ------------------------------------------------

export function generateKfpPipeline(pipeline: Pipeline, order: string[]): string {
    const byId = new Map(pipeline.steps.map((s) => [s.id, s]));
    const componentDefs = order
        .map((id) => {
            const step = byId.get(id)!;
            const command = stepCommandPreview(step);
            const body = command
                ? `    import subprocess\n    subprocess.run(${JSON.stringify(command)}, check=True)`
                : `    raise NotImplementedError(${JSON.stringify(`'${step.kind}' steps only run on the Native target in this version — see application/modules/pipelines/service.ts.`)})`;
            return `@dsl.component
def ${pyIdentifier(step.id)}():
${body}
`;
        })
        .join('\n');

    const taskLines = order
        .map((id) => {
            const step = byId.get(id)!;
            const varName = `${pyIdentifier(step.id)}_task`;
            const upstream = pipeline.edges.filter((e) => e.to === id).map((e) => `${pyIdentifier(e.from)}_task`);
            const afterClause = upstream.length > 0 ? `.after(${upstream.join(', ')})` : '';
            return `    ${varName} = ${pyIdentifier(step.id)}()${afterClause}`;
        })
        .join('\n');

    return `from kfp import compiler, dsl

${componentDefs}
@dsl.pipeline(name=${JSON.stringify(pipeline.name)})
def pipeline():
${taskLines}


if __name__ == "__main__":
    compiler.Compiler().compile(pipeline, ${JSON.stringify(`${pipeline.name}.yaml`)})
`;
}

// --- TFX generator (real `@component`-decorated custom components) -----

export function generateTfxPipeline(pipeline: Pipeline, order: string[]): string {
    const byId = new Map(pipeline.steps.map((s) => [s.id, s]));
    const componentDefs = order
        .map((id) => {
            const step = byId.get(id)!;
            const command = stepCommandPreview(step);
            const body = command
                ? `    import subprocess\n    subprocess.run(${JSON.stringify(command)}, check=True)`
                : `    raise NotImplementedError(${JSON.stringify(`'${step.kind}' steps only run on the Native target in this version — see application/modules/pipelines/service.ts.`)})`;
            return `@component
def ${pyIdentifier(step.id)}_component():
${body}
`;
        })
        .join('\n');

    const componentInstances = order.map((id) => `${pyIdentifier(id)}_component()`).join(', ');

    return `from tfx import v1 as tfx
from tfx.dsl.component.experimental.decorators import component

${componentDefs}

def create_pipeline(pipeline_name: str, pipeline_root: str) -> tfx.dsl.Pipeline:
    # Dependency order is preserved via this list's order only — no
    # artifact channels are wired between these custom components in this
    # version (a documented simplification; TFX's own channel-based data
    # dependency wiring between arbitrary custom components is materially
    # more work than reusing KFP's simple ".after()").
    components = [${componentInstances}]
    return tfx.dsl.Pipeline(
        pipeline_name=pipeline_name,
        pipeline_root=pipeline_root,
        components=components,
    )
`;
}

// --- native run manifest (transparency for the Native target) ----------

export function generateNativeManifest(pipeline: Pipeline, order: string[]): string {
    const byId = new Map(pipeline.steps.map((s) => [s.id, s]));
    const lines = order.map((id, i) => {
        const step = byId.get(id)!;
        const command = stepCommandPreview(step);
        const detail = command ? `\n   $ ${command.join(' ')}` : '\n   (an integration step — handled directly by this app, not a shell command)';
        return `${i + 1}. ${step.name} (${step.kind})${detail}`;
    });
    return `# Native run manifest for "${pipeline.name}"\n# Executed top-to-bottom in this topological order.\n\n${lines.join('\n\n')}\n`;
}

// --- step -> execution mapping (native runner) --------------------------

export type StepExecution =
    | { kind: 'job'; spec: Omit<JobSpec, 'module_id'> }
    /** Train a Model Builder design with PyTorch through the project's runner (`portable_run_start`); no design id
     * means the project's first design. The design is in the project folder once the Model Builder has trained it. */
    | { kind: 'model-builder-train'; designId?: string; device: 'auto' | 'cuda' | 'cpu' }
    | { kind: 'monitoring-score'; monitorId: string; dataPath: string; labelsPath?: string; predsPath?: string }
    /** Generate the engine's search script, run it, and keep its leaderboard as an AutoML run. */
    | { kind: 'automl'; config: AutoMlConfig }
    | { kind: 'unsupported'; reason: string };

const AUTOML_ENGINES = ['flaml', 'auto-sklearn', 'h2o'] as const;

export function resolveStepExecution(step: PipelineStep, root: string, pythonProgram: string): StepExecution {
    switch (step.kind) {
        case 'shell': {
            const command = typeof step.params.command === 'string' ? step.params.command : '';
            if (!command) return { kind: 'unsupported', reason: "shell step requires params.command" };
            const args = Array.isArray(step.params.args) ? step.params.args.map(String) : [];
            return { kind: 'job', spec: { label: step.name, program: command, args, cwd: root } };
        }
        case 'python': {
            const script = typeof step.params.script === 'string' ? step.params.script : '';
            if (!script) return { kind: 'unsupported', reason: "python step requires params.script" };
            const args = Array.isArray(step.params.args) ? step.params.args.map(String) : [];
            return { kind: 'job', spec: { label: step.name, program: pythonProgram, args: [script, ...args], cwd: root } };
        }
        case 'dvc-pull': {
            const remote = typeof step.params.remote === 'string' ? step.params.remote : undefined;
            return { kind: 'job', spec: buildPullJobSpec(root, remote) };
        }
        case 'serving-deploy': {
            const setupName = typeof step.params.setupName === 'string' ? step.params.setupName : '';
            if (!setupName) return { kind: 'unsupported', reason: "serving-deploy step requires params.setupName" };
            const port = typeof step.params.port === 'number' ? step.params.port : 8080;
            const dir = `${root}/.dlway/modules/model-serving/${setupName}`;
            if (step.params.server === 'torchserve') {
                return { kind: 'job', spec: buildTorchserveStartJobSpec(root, `${dir}/model-store`, `${setupName}.mar`) };
            }
            return { kind: 'job', spec: buildNativeStartJobSpec(pythonProgram, root, setupName, `${dir}/serve.py`, port) };
        }
        case 'automl': {
            const engine = typeof step.params.engine === 'string' ? step.params.engine : 'flaml';
            if (!(AUTOML_ENGINES as readonly string[]).includes(engine)) {
                return {
                    kind: 'unsupported',
                    reason: engine === 'native' ? "The native sweep went with the PyTorch ML Studio (decision D-23): pick flaml, auto-sklearn or h2o for this step." : `'${engine}' is not an AutoML engine: pick flaml, auto-sklearn or h2o.`,
                };
            }
            const datasetPath = typeof step.params.datasetPath === 'string' ? step.params.datasetPath.trim() : '';
            const target = typeof step.params.target === 'string' ? step.params.target.trim() : '';
            if (!datasetPath || !target) return { kind: 'unsupported', reason: 'automl step requires params.datasetPath (a CSV) and params.target (its label column)' };
            const task = step.params.task === 'regression' ? 'regression' : 'classification';
            const seconds = typeof step.params.budgetSeconds === 'number' && step.params.budgetSeconds > 0 ? step.params.budgetSeconds : 60;
            const metric = typeof step.params.metric === 'string' && step.params.metric ? step.params.metric : task === 'regression' ? 'r2' : 'accuracy';
            return {
                kind: 'automl',
                config: { engine: engine as AutoMlConfig['engine'], datasetPath, task, target, budget: { kind: 'time', value: seconds }, metric, cvFolds: 5 },
            };
        }
        case 'monitoring-score': {
            const monitorId = typeof step.params.monitorId === 'string' ? step.params.monitorId : '';
            const dataPath = typeof step.params.dataPath === 'string' ? step.params.dataPath : '';
            if (!monitorId || !dataPath) return { kind: 'unsupported', reason: "monitoring-score step requires params.monitorId and params.dataPath" };
            return {
                kind: 'monitoring-score',
                monitorId,
                dataPath,
                labelsPath: typeof step.params.labelsPath === 'string' ? step.params.labelsPath : undefined,
                predsPath: typeof step.params.predsPath === 'string' ? step.params.predsPath : undefined,
            };
        }
        case 'model-builder-train': {
            const designId = typeof step.params.designId === 'string' && step.params.designId.trim() ? step.params.designId.trim() : undefined;
            const device = step.params.device === 'cuda' || step.params.device === 'cpu' ? step.params.device : 'auto';
            return { kind: 'model-builder-train', designId, device };
        }
        case 'ml-studio-train':
            return { kind: 'unsupported', reason: 'The PyTorch ML Studio was removed (decision D-23): replace this step with "Train (Model Builder)".' };
    }
}

// --- templates -----------------------------------------------------

export const PIPELINE_TEMPLATES: Record<string, Pipeline> = {
    'train-evaluate-deploy': {
        id: 'template-train-evaluate-deploy',
        name: 'train → evaluate → deploy',
        target: 'native',
        steps: [
            { id: 'train', kind: 'model-builder-train', name: 'Train (Model Builder)', params: { device: 'auto' }, inputs: [], outputs: ['model'] },
            { id: 'evaluate', kind: 'python', name: 'Evaluate', params: { script: 'evaluate.py' }, inputs: ['model'], outputs: ['metrics'] },
            { id: 'deploy', kind: 'serving-deploy', name: 'Deploy (Serving)', params: { setupName: 'promoted-model', server: 'native', port: 8080 }, inputs: ['model'], outputs: ['endpoint'] },
        ],
        edges: [
            { from: 'train', to: 'evaluate' },
            { from: 'evaluate', to: 'deploy' },
        ],
    },
    'dvc-train-monitor': {
        id: 'template-dvc-train-monitor',
        name: 'DVC pull → train → monitor',
        target: 'native',
        steps: [
            { id: 'pull', kind: 'dvc-pull', name: 'DVC pull', params: {}, inputs: [], outputs: ['data.csv'] },
            { id: 'train', kind: 'model-builder-train', name: 'Train (Model Builder)', params: { device: 'auto' }, inputs: ['data.csv'], outputs: ['model'] },
            { id: 'monitor', kind: 'monitoring-score', name: 'Score batch (Monitoring)', params: { monitorId: '', dataPath: 'data.csv' }, inputs: ['model', 'data.csv'], outputs: ['drift-report'] },
        ],
        edges: [
            { from: 'pull', to: 'train' },
            { from: 'train', to: 'monitor' },
        ],
    },
    'dvc-automl': {
        id: 'template-dvc-automl',
        name: 'DVC pull → AutoML search',
        target: 'native',
        steps: [
            { id: 'pull', kind: 'dvc-pull', name: 'DVC pull', params: {}, inputs: [], outputs: ['data.csv'] },
            { id: 'search', kind: 'automl', name: 'AutoML search (FLAML)', params: { engine: 'flaml', datasetPath: 'data.csv', target: '', task: 'classification', budgetSeconds: 60 }, inputs: ['data.csv'], outputs: ['leaderboard'] },
        ],
        edges: [{ from: 'pull', to: 'search' }],
    },
};
