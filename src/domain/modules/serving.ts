// Model Serving domain types — see catalog/plans/27-model-serving.md.
// camelCase fields to match the Rust structs' `#[serde(rename_all =
// "camelCase")]` (same convention as the other Track E ai-ml modules).

export type ServerKind = 'native' | 'torchserve' | 'tfserving';

export interface ServingSetup {
    name: string;
    modelSource: 'ml-studio' | 'file';
    /** ML Studio run id, or an absolute/workspace-relative model file path. */
    modelRef: string;
    server: ServerKind;
    port: number;
}

export interface ServeTestResult {
    prediction: unknown;
    latencyMs: number;
    status: number;
}

export interface LoadResult {
    throughput: number;
    p50: number;
    p95: number;
    errors: number;
}

export interface ServingCapabilities {
    python: boolean;
    pythonVersion?: string;
    /** Resolved `sys.executable` absolute path — use this directly as a
     * JobSpec `program`, matching ML Studio's own python resolution. */
    pythonExecutable?: string;
    java: boolean;
    torchserve: boolean;
    docker: boolean;
}

export interface IServingRepository {
    detect(): Promise<ServingCapabilities>;
    packageFiles(root: string, name: string, files: Record<string, string>): Promise<{ dir: string; files: string[] }>;
    health(url: string): Promise<{ statusCode: number; latencyMs: number }>;
    test(url: string, input: unknown): Promise<ServeTestResult>;
    load(url: string, input: unknown, n: number, concurrency: number): Promise<LoadResult>;
    writeDeploy(root: string, files: Array<{ path: string; content: string }>): Promise<{ written: string[] }>;
    setupSave(root: string, setup: ServingSetup): Promise<void>;
    setupList(root: string): Promise<ServingSetup[]>;
    setupDelete(root: string, name: string): Promise<void>;
}
