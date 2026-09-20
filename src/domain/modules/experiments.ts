// Experiment Tracker domain types — see catalog/plans/26-mlflow-tracker.md.
// Field names are camelCase to match the Rust structs' `#[serde(rename_all
// = "camelCase")]` (same convention as modelBuilder.ts/dvc.ts).
//
// `'mlflow-server'` and `'wandb'` are reserved TrackerBackend values for
// forward compatibility with the plan's data model — neither backend is
// implemented yet (see the Rust module doc for why); `detect()` never
// returns them, and calling any other method with them rejects with a
// clear "not implemented" error rather than silently returning nothing.

export type TrackerBackend = 'mlflow-local' | 'mlflow-server' | 'mlflow-sqlite' | 'wandb' | 'ml-studio';

export interface Experiment {
    id: string;
    name: string;
    backend: TrackerBackend;
    runCount: number;
}

export interface Run {
    id: string;
    experimentId: string;
    name: string;
    status: string;
    startedAt: string;
    durationMs?: number;
    params: Record<string, string>;
    metrics: Record<string, number>;
    tags: Record<string, string>;
}

export interface MetricPoint {
    step: number;
    value: number;
    ts?: number;
}

export interface MetricHistory {
    key: string;
    points: MetricPoint[];
}

export interface ArtifactEntry {
    path: string;
    sizeBytes?: number;
    isDir: boolean;
}

export interface IExperimentTrackerRepository {
    detect(root: string): Promise<TrackerBackend[]>;
    defaultSqlitePath(root: string): Promise<string | null>;
    listExperiments(root: string, backend: TrackerBackend, sqlitePath?: string): Promise<Experiment[]>;
    listRuns(root: string, backend: TrackerBackend, experimentId: string, sqlitePath?: string): Promise<Run[]>;
    runDetail(root: string, backend: TrackerBackend, runId: string, sqlitePath?: string): Promise<Run | null>;
    metricHistory(root: string, backend: TrackerBackend, runId: string, key: string, sqlitePath?: string): Promise<MetricHistory>;
    artifacts(root: string, backend: TrackerBackend, runId: string, sqlitePath?: string): Promise<ArtifactEntry[]>;
}
