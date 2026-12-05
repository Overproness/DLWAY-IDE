// Which engine the Model Builder's Train uses on the desktop (docs/native-port/02 A): "PyTorch · this computer" (the
// project's Python, on the GPU when PyTorch can use it), TF.js in the page, or Keras on an attached Jupyter kernel.
// PyTorch is the default when the project's Python has what the runner needs; otherwise TF.js, as on the website.
import { useEffect, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { currentFolder } from '../../../../host/project';

export type DesktopEngine = 'pytorch' | 'browser' | 'remote';

export interface PyTorchReadiness {
    root: string;
    /** The runner's packages are all there (numpy, pandas, pyarrow, safetensors, torch). */
    ready: boolean;
    /** What a run will use: "cuda", "mps" or "cpu". */
    device: 'cuda' | 'mps' | 'cpu';
    /** "PyTorch · NVIDIA GeForce RTX 3050 (CUDA)" or "PyTorch · CPU". */
    label: string;
    missing: string[];
    python: string | null;
    /** A sentence for the person when PyTorch cannot be used, or the GPU could but does not. */
    note: string | null;
}

interface EnvCheck {
    pythonPath?: string;
    missing?: string[];
    torch?: { version: string; cudaBuild: string | null; cudaAvailable: boolean };
    device?: { name: string };
    mps?: boolean;
    nvidiaGpu?: string | null;
    recommend?: string;
}

const KEY = 'dlway.builder.engine';
const listeners = new Set<() => void>();
let readiness: PyTorchReadiness | null = null;
let checking: Promise<PyTorchReadiness | null> | null = null;
let checkedFor: string | null = null;
let version = 0;

/** Called when the engine, the readiness or the debug choice changes. */
export function onTrainingChange(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

const notify = () => {
    version += 1;
    listeners.forEach((listener) => listener());
};

/** The engine the person chose, or null to let DLWAY choose. */
export function chosenEngine(): DesktopEngine | null {
    try {
        const value = localStorage.getItem(KEY);
        return value === 'pytorch' || value === 'browser' || value === 'remote' ? value : null;
    } catch {
        return null;
    }
}

export function chooseEngine(engine: DesktopEngine): void {
    try {
        localStorage.setItem(KEY, engine);
    } catch {
        // Kept for this session only.
    }
    notify();
}

let debugNext = false;

/** "Debug the next run in the IDE" (docs/native-port/16 step 4): the next PyTorch Train starts in the IDE's debugger. */
export function setDebugNextRun(on: boolean): void {
    debugNext = on;
    notify();
}

export function debugNextRun(): boolean {
    return debugNext;
}

/** Whether the run being started should go to the debugger; asking clears it (it is for one run). */
export function takeDebugNextRun(): boolean {
    const was = debugNext;
    if (was) setDebugNextRun(false);
    return was;
}

let measureNext = false;

/** "Measure GPU memory on the next Train": that Train measures the design at several batch sizes instead of training. */
export function setMeasureNextRun(on: boolean): void {
    measureNext = on;
    notify();
}

export function takeMeasureNextRun(): boolean {
    const was = measureNext;
    if (was) setMeasureNextRun(false);
    return was;
}

/** The engine Train uses now. */
export function effectiveEngine(): DesktopEngine {
    const chosen = chosenEngine();
    if (chosen === 'pytorch') return readiness?.ready === false ? 'browser' : 'pytorch';
    if (chosen) return chosen;
    return readiness?.ready ? 'pytorch' : 'browser';
}

/** What ModelBuilder's own runtime switch should be when the person has not chosen in it ("remote" only for Keras on Jupyter). */
export function desktopPreferredTarget(): 'browser' | 'remote' {
    return chosenEngine() === 'remote' ? 'remote' : 'browser';
}

export function describe(check: EnvCheck, root: string): PyTorchReadiness {
    const missing = check.missing ?? [];
    const cuda = !!check.torch?.cudaAvailable;
    const device: PyTorchReadiness['device'] = cuda ? 'cuda' : check.mps ? 'mps' : 'cpu';
    const name = check.device?.name ?? check.nvidiaGpu ?? 'GPU';
    const label = device === 'cuda' ? `PyTorch · ${name} (CUDA)` : device === 'mps' ? 'PyTorch · Apple GPU' : 'PyTorch · CPU';
    let note: string | null = null;
    if (missing.length > 0) note = `The project's Python lacks ${missing.join(', ')}. Install ${missing.length === 1 ? 'it' : 'them'} from the Python view, or choose an environment that has ${missing.length === 1 ? 'it' : 'them'}.`;
    else if (!cuda && check.nvidiaGpu) note = `${check.nvidiaGpu} is there, but this PyTorch is a CPU build: training runs on the CPU. The CUDA build (about 2.5 GB) can be installed from the Python view.`;
    return { root, ready: missing.length === 0, device, label, missing, python: check.pythonPath ?? null, note };
}

/** Asks the project's Python what the runner would find (cached per folder until `refresh`). */
export function checkPyTorch(force = false): Promise<PyTorchReadiness | null> {
    const root = currentFolder();
    if (!root) return Promise.resolve(null);
    if (!force && checkedFor === root && checking) return checking;
    checkedFor = root;
    checking = invoke<EnvCheck>('portable_env_check', { path: root, python: null })
        .then((check) => describe(check, root))
        .catch((error: unknown) => {
            const text = String(error);
            return { root, ready: false, device: 'cpu' as const, label: 'PyTorch · not set up', missing: [], python: null, note: /not trusted/.test(text) ? 'Trust this folder to train with its Python.' : 'Set up Python for this project to train with PyTorch.' };
        })
        .then((result) => {
            if (currentFolder() === root) {
                readiness = result;
                notify();
            }
            return result;
        });
    return checking;
}

export function currentReadiness(): PyTorchReadiness | null {
    return readiness && readiness.root === currentFolder() ? readiness : null;
}

/** For screens: the engine, what PyTorch can do here, and a way to choose. */
export function useDesktopTraining(): { engine: DesktopEngine; readiness: PyTorchReadiness | null; choose: (engine: DesktopEngine) => void; debugNext: boolean; measureNext: boolean } {
    useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => version,
    );
    useEffect(() => {
        void checkPyTorch();
        const again = () => void checkPyTorch(true);
        window.addEventListener('dlway:python-changed', again);
        return () => window.removeEventListener('dlway:python-changed', again);
    }, []);
    return { engine: effectiveEngine(), readiness: currentReadiness(), choose: chooseEngine, debugNext, measureNext };
}
