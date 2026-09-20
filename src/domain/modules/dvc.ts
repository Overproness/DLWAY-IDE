// Dataset Versioning (DVC) domain types — see catalog/plans/25-dvc-integration.md.
// Field names are camelCase to match the Rust structs' `#[serde(rename_all
// = "camelCase")]` (same convention as modelBuilder.ts, plan 24).

export interface DvcStatus {
    installed: boolean;
    version?: string;
    initialized: boolean;
}

export type DvcTrackedState = 'clean' | 'modified' | 'not-in-cache';

export interface DvcTracked {
    path: string;
    size?: number;
    hash: string;
    cached: boolean;
    remoteCached?: boolean;
    state: DvcTrackedState;
}

export interface DvcStage {
    name: string;
    cmd?: string;
    deps: string[];
    outs: string[];
    inSync: boolean;
}

export interface DvcRemote {
    name: string;
    url: string;
    default: boolean;
}

export interface DvcLocalModel {
    tracked: DvcTracked[];
    stages: DvcStage[];
    remotes: DvcRemote[];
}

export interface DvcMetric {
    path: string;
    values: Record<string, number>;
}

export interface DvcStageStatus {
    stage: string;
    changes: string[];
}

export interface DvcDag {
    nodes: string[];
    edges: Array<[string, string]>;
}

export interface IDvcRepository {
    detect(root: string): Promise<DvcStatus>;
    parseLocal(root: string): Promise<DvcLocalModel>;
    parseJson(kind: 'status' | 'dag' | 'metrics', json: string): Promise<unknown>;
}
