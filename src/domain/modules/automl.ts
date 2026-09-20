// AutoML Integration domain types — see catalog/plans/30-automl.md.
// camelCase fields to match the Rust structs' `#[serde(rename_all =
// "camelCase")]` (same convention as the other Track E ai-ml modules).
//
// The native engine reuses ML Studio's own, already-shipped
// hyperparameter search (`scripts/ml/ml_toolkit.py hpo`, exposed as the
// existing `ml_studio_hpo` command) — this module is a leaderboard-history
// wrapper around it, not a reimplementation. FLAML/auto-sklearn/H2O run
// generated scripts through the shared module job runner.

export type AutoMlEngine = 'native' | 'flaml' | 'auto-sklearn' | 'h2o';

export interface AutoMlCapabilities {
    python: boolean;
    pythonExecutable?: string;
    flaml: boolean;
    autosklearn: boolean;
    h2o: boolean;
    java: boolean;
}

export interface Budget {
    kind: 'time' | 'trials';
    value: number;
}

export interface AutoMlConfig {
    engine: AutoMlEngine;
    datasetPath: string;
    task: 'classification' | 'regression';
    target: string;
    budget: Budget;
    metric: string;
    cvFolds: number;
}

export interface LeaderboardEntry {
    rank: number;
    modelId: string;
    modelType: string;
    params: Record<string, unknown>;
    metric: number;
    extraMetrics: Record<string, number>;
    trainTimeMs: number;
}

export interface AutoMlRun {
    id: string;
    config: AutoMlConfig;
    status: string;
    leaderboard: LeaderboardEntry[];
    scriptPath: string;
    startedAt: string;
}

export interface IAutoMlRepository {
    detect(): Promise<AutoMlCapabilities>;
    createRun(root: string, config: AutoMlConfig): Promise<AutoMlRun>;
    runs(root: string): Promise<AutoMlRun[]>;
    run(root: string, runId: string): Promise<AutoMlRun>;
    writeScript(root: string, runId: string, code: string): Promise<string>;
    readNativeHpoResults(root: string): Promise<LeaderboardEntry[]>;
    readGenericLeaderboard(path: string): Promise<LeaderboardEntry[]>;
    saveLeaderboard(root: string, runId: string, leaderboard: LeaderboardEntry[]): Promise<AutoMlRun>;
    promote(root: string, runId: string, modelId: string): Promise<{ promoted: boolean; message: string }>;
}
