// Pure helpers for the Portable Projects panel: what to say about the environment and the runs. No Tauri, no React, so they are tested on their own.

import type { EnvAdvice, PortableEnv, PortableEvent, PortableRun } from '../../../domain/modules/portable';

/** "RTX 3050 6GB Laptop GPU · 6 GB · CUDA 12.6" for the device a run will use; what to say when there is none. Shown before a run starts (D-4). */
export function deviceLabel(env: PortableEnv | null): string {
    if (!env) return 'Checking this computer…';
    if (env.device && env.torch?.cudaAvailable) {
        const gigabytes = env.device.memoryBytes / 1024 ** 3;
        const memory = gigabytes >= 10 ? `${Math.round(gigabytes)} GB` : `${(Math.round(gigabytes * 10) / 10).toString()} GB`;
        return `${env.device.name} · ${memory} · CUDA ${env.torch.cudaBuild ?? '?'}`;
    }
    if (env.mps) return 'Apple GPU (MPS)';
    return 'CPU only';
}

/** One sentence and the button that follows from what the environment check found. */
export function envAdvice(env: PortableEnv | null): { tone: 'ok' | 'warn' | 'info'; text: string; action: 'none' | 'install-requirements' | 'install-cuda-torch' } {
    if (!env) return { tone: 'info', text: 'Checking Python and PyTorch…', action: 'none' };
    const advice: EnvAdvice = env.recommend;
    switch (advice) {
        case 'ready':
            return { tone: 'ok', text: `Ready: PyTorch ${env.torch?.version ?? ''} can use ${deviceLabel(env)}.`, action: 'none' };
        case 'install-requirements':
            return { tone: 'warn', text: `Python ${env.version} is missing ${env.missing.join(', ')}. This design needs them to train.`, action: 'install-requirements' };
        case 'install-cuda-torch':
            return {
                tone: 'warn',
                text: `${env.nvidiaGpu ?? 'A graphics card'} is here, but PyTorch ${env.torch?.version ?? ''} cannot use it (${env.torch?.cudaBuild ? 'its CUDA runtime does not match the driver' : 'it is the CPU-only build'}). Install the CUDA build to train on it.`,
                action: 'install-cuda-torch',
            };
        default:
            return { tone: 'info', text: 'No graphics card PyTorch can use was found; a run trains on the CPU, which is slow for large models.', action: 'none' };
    }
}

/** The state of a run in the words the web Studio's Runs tab uses. */
export function runStateLabel(run: PortableRun): string {
    switch (run.state) {
        case 'finished':
            return run.status === 'completed' ? 'Completed' : run.status === 'stopped' ? 'Stopped' : run.status === 'failed' ? 'Failed' : 'Finished';
        case 'running':
            return 'Running';
        case 'incomplete':
            return run.canResume ? 'Incomplete (can resume)' : 'Incomplete';
        case 'not-started':
            return 'Not started';
        default:
            return 'Unreadable';
    }
}

/** 0 to 1 for a bar, or null when the run does not say how long it is. */
export function runProgress(run: PortableRun): number | null {
    if (run.state === 'finished' && run.status === 'completed') return 1;
    if (!run.totalEpochs || run.epochsDone == null) return null;
    return Math.min(1, Math.max(0, run.epochsDone / run.totalEpochs));
}

export function formatMetric(value: number | null | undefined, digits = 4): string {
    return value == null || !Number.isFinite(value) ? '–' : value.toFixed(digits);
}

export function formatDuration(ms: number | null): string {
    if (ms == null || !Number.isFinite(ms)) return '–';
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return `${seconds} s`;
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? `${minutes} min ${seconds % 60} s` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** What a live run's event stream says, folded into the numbers the table shows. A kind this build does not know is skipped, as the format says. */
export function foldEvents(run: PortableRun, events: PortableEvent[]): PortableRun {
    let next = run;
    for (const event of events) {
        if (event.kind === 'started' && typeof event.device === 'string') next = { ...next, device: event.device };
        if (event.kind === 'epoch') {
            next = {
                ...next,
                epochsDone: typeof event.epoch === 'number' ? event.epoch : next.epochsDone,
                totalEpochs: typeof event.totalEpochs === 'number' ? event.totalEpochs : next.totalEpochs,
                loss: typeof event.loss === 'number' ? event.loss : null,
                valLoss: typeof event.valLoss === 'number' ? event.valLoss : null,
                accuracy: typeof event.accuracy === 'number' ? event.accuracy : null,
                valAccuracy: typeof event.valAccuracy === 'number' ? event.valAccuracy : null,
            };
        }
    }
    return next;
}

/** The curve of a run: [epoch, loss, valLoss] from its epoch events. */
export function lossCurve(events: PortableEvent[]): Array<{ epoch: number; loss: number | null; valLoss: number | null }> {
    const byEpoch = new Map<number, { epoch: number; loss: number | null; valLoss: number | null }>();
    for (const event of events) {
        if (event.kind !== 'epoch' || typeof event.epoch !== 'number') continue;
        byEpoch.set(event.epoch, { epoch: event.epoch, loss: typeof event.loss === 'number' ? event.loss : null, valLoss: typeof event.valLoss === 'number' ? event.valLoss : null });
    }
    return [...byEpoch.values()].sort((a, b) => a.epoch - b.epoch);
}

/** A warning or failure the runner wrote, newest last, for showing under the table. */
export function noticesOf(events: PortableEvent[]): string[] {
    const notices: string[] = [];
    for (const event of events) {
        if (event.kind === 'warning' && typeof event.message === 'string') notices.push(event.message);
        if (event.kind === 'recovery' && typeof event.message === 'string') notices.push(event.message);
        if (event.kind === 'failed') {
            const message = typeof event.message === 'string' ? event.message : typeof event.error === 'string' ? event.error : 'The run failed.';
            notices.push(message);
        }
    }
    return notices;
}
