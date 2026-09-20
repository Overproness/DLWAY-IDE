// Shared types for the module job runner (Phase 0 §4.4). Every CLI-wrapping
// module (Lighthouse, DVC, MLflow, OWASP Dependency-Check, TorchServe,
// Feast, KFP/TFX, …) builds a JobSpec and drives it through these types
// instead of talking to Tauri directly.
//
// Field names are snake_case to match the Rust wire format exactly (same
// convention as CatalogModuleRow in moduleSlice.ts) — no camelCase
// translation layer.

export interface JobSpec {
    module_id: string;
    /** Human-readable label shown in the console header, e.g. "Lighthouse: https://…". */
    label: string;
    /** Must be one of the backend's allowlisted programs (see module_jobs.rs). */
    program: string;
    args: string[];
    cwd?: string;
    env?: Array<[string, string]>;
    /** Defaults to 1800s on the backend. */
    timeout_secs?: number;
}

export interface JobHandle {
    job_id: string;
    pid: number;
}

export type JobState = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timed_out';

export interface JobRecord {
    id: string;
    module_id: string;
    label: string;
    state: JobState;
    started_at: string;
    finished_at?: string | null;
    log_path: string;
    exit_code?: number | null;
    pid?: number | null;
}

export interface JobOutputEvent {
    job_id: string;
    module_id: string;
    stream: 'out' | 'err';
    lines: string[];
}

export interface JobDoneEvent {
    job_id: string;
    module_id: string;
    state: JobState;
    exit_code?: number | null;
}

export interface IModuleJobsRepository {
    start(spec: JobSpec): Promise<JobHandle>;
    cancel(jobId: string): Promise<void>;
    status(jobId: string): Promise<JobRecord>;
    list(moduleId: string): Promise<JobRecord[]>;
    tail(jobId: string, lines: number): Promise<string[]>;
    onOutput(handler: (event: JobOutputEvent) => void): Promise<() => void>;
    onDone(handler: (event: JobDoneEvent) => void): Promise<() => void>;
}
