// Model Serving domain types — see catalog/plans/27-model-serving.md.
// camelCase fields to match the Rust structs' `#[serde(rename_all =
// "camelCase")]` (same convention as the other Track E ai-ml modules).

export type ServerKind = 'native' | 'torchserve' | 'tfserving';

/** A Model Builder run (its `model.onnx`), or a file path. Setups saved before decision D-23 may still say `ml-studio`. */
export type ModelSource = 'model-builder' | 'file';

export interface ServingSetup {
    name: string;
    modelSource: ModelSource;
    /** A Model Builder run id, or an absolute/workspace-relative model file path. */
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
     * JobSpec `program`. */
    pythonExecutable?: string;
    java: boolean;
    torchserve: boolean;
    docker: boolean;
}

export interface IServingRepository {
    /** What the module can use; `root` is the open folder, whose Python (the project's environment) is the one looked in. */
    detect(root?: string | null): Promise<ServingCapabilities>;
    packageFiles(root: string, name: string, files: Record<string, string>): Promise<{ dir: string; files: string[] }>;
    health(url: string): Promise<{ statusCode: number; latencyMs: number }>;
    test(url: string, input: unknown): Promise<ServeTestResult>;
    load(url: string, input: unknown, n: number, concurrency: number): Promise<LoadResult>;
    writeDeploy(root: string, files: Array<{ path: string; content: string }>): Promise<{ written: string[] }>;
    setupSave(root: string, setup: ServingSetup): Promise<void>;
    setupList(root: string): Promise<ServingSetup[]>;
    setupDelete(root: string, name: string): Promise<void>;
}
