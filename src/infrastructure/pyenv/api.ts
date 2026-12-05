// The Tauri commands behind DLWAY's managed Python (src-tauri/src/application/commands/pyenv.rs), typed.
// Used by the IDE's Python view and, in the Studio frame, by the code runner. Only this layer calls `invoke`.
import { ipc } from '../tauri/ipc';

// In the Studio frame these go through the IDE window's bridge (see ../tauri/ipc.ts).
const invoke = <T>(command: string, args?: Record<string, unknown>) => ipc().invoke<T>(command, args);
const listen = <T>(event: string, handler: (event: { payload: T }) => void) => ipc().listen<T>(event, handler as never);

export type EnvKind = 'venv' | 'conda' | 'system';

export interface PyEnvironment {
    id: string;
    kind: EnvKind;
    name: string;
    prefix: string;
    python: string;
    version: string;
    /** DLWAY created it and may delete it. */
    managed: boolean;
    inProject: boolean;
}

export interface PythonBuild {
    version: string;
    installed: boolean;
    path: string | null;
}

export interface PyPackage {
    name: string;
    version: string;
    latestVersion?: string;
}

export interface PackageInfo {
    name: string;
    version: string;
    summary: string;
    requiresPython: string | null;
}

export interface ToolInfo {
    path: string;
    version: string | null;
}

export interface Gpu {
    name: string;
    driver: string;
    cuda: string | null;
    utilization: number | null;
    memoryUsedMb: number | null;
    memoryTotalMb: number | null;
}

export interface PyStatus {
    home: string;
    uv: ToolInfo | null;
    micromamba: ToolInfo | null;
    conda: ToolInfo | null;
    gpu: Gpu | null;
}

export interface CreateEnvironmentSpec {
    root: string;
    manager: 'venv' | 'conda';
    pythonVersion: string;
    location?: string;
    preset: 'base' | 'minimal' | 'none';
    torch: 'auto' | 'cpu' | 'cuda' | 'none';
}

export interface JobLine {
    jobId: string;
    stream: 'stdout' | 'stderr' | 'status';
    text: string;
}

let jobCounter = 0;
export const newJobId = (kind: string) => `${kind}-${Date.now().toString(36)}-${++jobCounter}`;

/** Lines a job reports. Returns the function that stops listening. */
export async function onJobLine(jobId: string, handler: (line: JobLine) => void): Promise<() => void> {
    return listen<JobLine>('pyenv-job', (event) => {
        if (event.payload.jobId === jobId) handler(event.payload);
    });
}

/** Runs a job, passing its lines to `onLine`; the job id is returned through `started` so it can be cancelled. */
export async function withJob<T>(kind: string, run: (jobId: string) => Promise<T>, onLine?: (line: JobLine) => void, started?: (jobId: string) => void): Promise<T> {
    const jobId = newJobId(kind);
    const stop = onLine ? await onJobLine(jobId, onLine) : () => {};
    started?.(jobId);
    try {
        return await run(jobId);
    } finally {
        stop();
    }
}

type Target = { root?: string | null; python?: string | null };
const target = ({ root, python }: Target) => ({ root: root ?? null, python: python ?? null });

export const pyenv = {
    status: () => invoke<PyStatus>('pyenv_status'),
    gpu: () => invoke<Gpu | null>('pyenv_gpu'),
    environments: (root: string | null) => invoke<PyEnvironment[]>('pyenv_env_list', { root }),
    current: (root: string) => invoke<PyEnvironment | null>('pyenv_env_current', { root }),
    pythonVersions: (jobId: string) => invoke<PythonBuild[]>('pyenv_python_available', { jobId }),
    installPython: (jobId: string, version: string) => invoke<void>('pyenv_python_install', { jobId, version }),
    create: (jobId: string, spec: CreateEnvironmentSpec) => invoke<PyEnvironment>('pyenv_env_create', { jobId, spec }),
    select: (root: string, python: string) => invoke<PyEnvironment>('pyenv_env_select', { root, python }),
    clear: (root: string) => invoke<void>('pyenv_env_clear', { root }),
    remove: (root: string | null, prefix: string) => invoke<void>('pyenv_env_remove', { root, prefix }),
    packages: (t: Target) => invoke<PyPackage[]>('pyenv_packages', target(t)),
    outdated: (jobId: string, t: Target) => invoke<PyPackage[]>('pyenv_outdated', { jobId, ...target(t) }),
    install: (jobId: string, t: Target, specs: string[], indexUrl?: string) => invoke<void>('pyenv_install', { jobId, ...target(t), specs, indexUrl: indexUrl ?? null }),
    uninstall: (jobId: string, t: Target, names: string[]) => invoke<void>('pyenv_uninstall', { jobId, ...target(t), names }),
    installRequirements: (jobId: string, t: Target, file: string) => invoke<void>('pyenv_install_requirements', { jobId, ...target(t), file }),
    installTorch: (jobId: string, t: Target, mode: 'auto' | 'cuda' | 'cpu' | 'rocm') => invoke<boolean>('pyenv_install_torch', { jobId, ...target(t), mode }),
    /** An AMD Radeon GPU's name (for PyTorch's ROCm build), or null. */
    amdGpu: () => invoke<string | null>('pyenv_amd_gpu'),
    packageInfo: (name: string) => invoke<PackageInfo>('pyenv_package_info', { name }),
    /** Runs `python <args>` in the project's environment; resolves to the exit code. */
    run: (jobId: string, root: string, args: string[], options: { cwd?: string; python?: string } = {}) =>
        invoke<number | null>('pyenv_run', { jobId, root, python: options.python ?? null, args, cwd: options.cwd ?? null }),
    cancel: (jobId: string) => invoke<void>('pyenv_cancel', { jobId }),
    /** "This computer": a local Jupyter server for the project's Python (docs/native-port/06). */
    jupyterStart: (root: string, python?: string) => invoke<JupyterInfo>('jupyter_start', { root, python: python ?? null }),
    jupyterStop: () => invoke<void>('jupyter_stop'),
    /** Settings → DLWAY Studio → Hardware acceleration (docs/native-port/12). */
    accelGet: () => invoke<Acceleration>('accel_get'),
    accelSet: (choice: Acceleration) => invoke<void>('accel_set', { choice }),
    accelStatus: (root: string | null) => invoke<AccelStatus>('accel_status', { root }),
};

export type Acceleration = 'auto' | 'prefer-gpu' | 'cpu-only';

export interface AccelStatus {
    choice: Acceleration;
    gpu: Gpu | null;
    cpuThreads: number;
    python: { python: string; torch: string | null; cudaBuild: string | null; cudaAvailable: boolean; mpsAvailable: boolean; deviceName: string | null } | null;
    trainingDevice: 'cuda' | 'mps' | 'cpu';
    training: string;
    analytics: string;
    inference: string;
    advice: string | null;
}

export interface JupyterInfo {
    url: string;
    /** Random per start; never stored or logged by DLWAY. */
    token: string;
    python: string;
    displayName: string;
}

// ── Kernels ─────────────────────────────────────────────────────────────────

export type KernelMessage = { type: string; id?: number | string; [key: string]: unknown };

/** A Python process for the Studio's code runner: messages in and out are JSON (see kernel.py). */
export async function startKernel(root: string, kernelId: string, onMessage: (message: KernelMessage) => void, python?: string): Promise<void> {
    const events = new (ipc().Channel)<KernelMessage>();
    events.onmessage = onMessage;
    await invoke('kernel_start', { root, python: python ?? null, kernelId, events });
}

export const sendToKernel = (kernelId: string, message: Record<string, unknown>) => invoke<void>('kernel_send', { kernelId, line: JSON.stringify(message) });
export const stopKernel = (kernelId: string) => invoke<void>('kernel_stop', { kernelId });
