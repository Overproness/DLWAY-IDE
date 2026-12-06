// MLOps Pipelines domain types — see catalog/plans/31-mlops-pipelines.md.
// camelCase fields to match the Rust structs' `#[serde(rename_all =
// "camelCase")]` (same convention as the other Track E ai-ml modules).
//
// This is the Track E "composer" — its DAG validation, KFP/TFX/native
// manifest generation, and step→sibling-module execution mapping are all
// pure TS reusing plans 25/27/29/30's own JobSpec builders and repositories
// directly (`application/modules/pipelines/service.ts`). The native runner
// is orchestrated by the panel through the existing shared job runner
// (`useModuleJob`), exactly like every other Track E module — this Rust
// backend only detects tools and persists pipelines/runs/generated code.

export type PipelineTarget = 'native' | 'kfp' | 'tfx';

/** `ml-studio-train` is only read from pipelines saved before decision D-23 (the PyTorch ML Studio's removal); such a
 * step does not run and says to use `model-builder-train` instead. */
export type PipelineStepKind = 'shell' | 'python' | 'dvc-pull' | 'model-builder-train' | 'automl' | 'serving-deploy' | 'monitoring-score' | 'ml-studio-train';

export interface PipelineStep {
    id: string;
    kind: PipelineStepKind;
    name: string;
    params: Record<string, unknown>;
    inputs: string[];
    outputs: string[];
}

export interface PipelineEdge {
    from: string;
    to: string;
}

export interface Pipeline {
    id: string;
    name: string;
    target: PipelineTarget;
    steps: PipelineStep[];
    edges: PipelineEdge[];
}

export type NodeStatus = 'pending' | 'running' | 'done' | 'failed' | 'blocked' | 'cancelled';

export interface NodeState {
    status: NodeStatus;
    jobId?: string;
    logPath?: string;
}

export interface PipelineArtifact {
    step: string;
    path: string;
}

export interface PipelineRun {
    id: string;
    pipelineId: string;
    status: string;
    startedAt: string;
    nodeStates: Record<string, NodeState>;
    artifacts: PipelineArtifact[];
}

export interface PipelinesCapabilities {
    python: boolean;
    pythonExecutable?: string;
    kfp: boolean;
    tfx: boolean;
}

export interface IPipelinesRepository {
    /** What the module can use; `root` is the open folder, whose Python (the project's environment) is the one looked in. */
    detect(root?: string | null): Promise<PipelinesCapabilities>;
    save(root: string, pipeline: Pipeline): Promise<void>;
    get(root: string, pipelineId: string): Promise<Pipeline>;
    list(root: string): Promise<Pipeline[]>;
    delete(root: string, pipelineId: string): Promise<void>;
    writeGeneratedCode(root: string, pipelineId: string, filename: string, code: string): Promise<string>;
    saveRun(root: string, run: PipelineRun): Promise<void>;
    runs(root: string, pipelineId: string): Promise<PipelineRun[]>;
    run(root: string, pipelineId: string, runId: string): Promise<PipelineRun>;
}
