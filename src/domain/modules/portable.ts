// Portable DLWAY projects ("Open in Desktop" / "Scale to GPU", M3): the shapes the Rust side (`domain::portable`) sends. The format is specified in the web Studio's
// docs/project-format.md; this file only names what the panel reads.

export interface PortableDesign {
    id: string;
    slug: string;
    path: string;
    irHash: string | null;
    portable: boolean;
    /** One sentence per layer the portable format cannot carry. */
    notPortable: string[];
}

export interface PortableDataset {
    id: string;
    slug: string;
    versions: number;
    rows: number | null;
}

export interface PortableProject {
    root: string;
    id: string;
    name: string;
    formatVersion: number;
    revision: number;
    writerApp: string;
    designs: PortableDesign[];
    datasets: PortableDataset[];
    problems: string[];
}

export type PortableRunState = 'finished' | 'not-started' | 'running' | 'incomplete' | 'unreadable';

export interface PortableRun {
    id: string;
    state: PortableRunState;
    designId: string | null;
    /** completed, failed or stopped, for a finished run. */
    status: string | null;
    runtime: string | null;
    device: string | null;
    epochsDone: number | null;
    totalEpochs: number | null;
    loss: number | null;
    valLoss: number | null;
    accuracy: number | null;
    valAccuracy: number | null;
    durationMs: number | null;
    updatedMs: number | null;
    canResume: boolean;
    note: string | null;
    /** The run's ONNX model, from the project folder, when run.json names one and it is there. */
    onnx: string | null;
}

export interface RememberedProject {
    id: string;
    path: string;
    name: string;
    lastOpened: number;
}

export interface PortableEvent {
    kind: string;
    t?: number;
    [key: string]: unknown;
}

export interface EventsChunk {
    events: PortableEvent[];
    offset: number;
}

export type EnvAdvice = 'ready' | 'install-requirements' | 'install-cuda-torch' | 'cpu-only';

export interface PortableEnv {
    python: string;
    pythonPath: string;
    version: string;
    packages: Record<string, string | null>;
    torch?: { version: string; cudaBuild: string | null; cudaAvailable: boolean };
    device?: { name: string; memoryBytes: number; capability: string };
    mps?: boolean;
    missing: string[];
    nvidiaGpu: string | null;
    recommend: EnvAdvice;
}

export interface StartedRun {
    run: { runId: string; designSlug: string; runPath: string; trainScript: string; reused: boolean };
    pid: number;
    device: string;
    command: string;
}

export interface DeepLink {
    project: string;
    run: string | null;
}

export interface RunExit {
    path: string;
    runId: string;
    exitCode: number | null;
    recorded: boolean;
}

export type PortableDevice = 'auto' | 'cuda' | 'cpu' | 'mps';

export interface IPortableRepository {
    open(path: string): Promise<PortableProject>;
    pickFolder(): Promise<string | null>;
    pickZip(): Promise<string | null>;
    /** Unpacks a project zip next to itself and opens the folder it made. */
    openZip(path: string): Promise<PortableProject>;
    registryList(): Promise<RememberedProject[]>;
    resolve(projectId: string): Promise<string | null>;
    forget(projectId: string): Promise<void>;
    takeLink(): Promise<string | null>;
    parseLink(url: string): Promise<DeepLink>;
    webUrl(projectId: string, base?: string): Promise<string>;
    runs(path: string): Promise<PortableRun[]>;
    events(path: string, runId: string, offset: number): Promise<EventsChunk>;
    envCheck(path: string, python?: string): Promise<PortableEnv>;
    envInstall(path: string, designId?: string, python?: string): Promise<{ ok: boolean; stdout: string; stderr: string }>;
    start(args: { path: string; designId?: string; runId?: string; device: PortableDevice; resume?: boolean; python?: string }): Promise<StartedRun>;
    stop(path: string, runId: string): Promise<void>;
    kill(path: string, runId: string): Promise<boolean>;
    running(): Promise<string[]>;
    /** A dlway:// link reached the app. Returns the function that stops listening. */
    onLink(handler: () => void): Promise<() => void>;
    /** A process the app started has ended. */
    onRunExit(handler: (exit: RunExit) => void): Promise<() => void>;
}
