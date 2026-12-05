// GPU memory for a PyTorch run on this computer (the user's VRAM check, docs/native-port/16 step 4): what the card
// can give a run, what a run measured, and which batch size to suggest from it.
//
//   Before Train   Model Builder's own estimate (memoryEstimate.ts) is held to the card's real free memory instead of
//                  the browser's assumption (memoryBudget.ts, overridden), so the check before training stops a run
//                  that will not fit and offers its fixes; a run that uses a small share of the card gets a hint that
//                  a larger batch would fit.
//   Measured       "Measure GPU memory" runs one real step at several batch sizes (runner/probe_memory.py), and every
//                  CUDA run reports what its first step held (the out-of-memory guard's `memory` event); both suggest
//                  the largest batch size that leaves a tenth of the card's limit spare.
import { invoke } from '@tauri-apps/api/core';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
/** The share of free memory the runner's out-of-memory guard lets a run use on Windows (dlway_oom.SPILL_HEADROOM). */
export const GUARD_HEADROOM = 0.95;
/** A batch size fits when it peaks below this share of the limit: room for what a step does differently. */
export const FITS = 0.9;
/** Below this share of the limit, a larger batch is worth suggesting. */
export const ROOMY = 0.3;
const MAX_SUGGESTED = 4096;

export const formatBytes = (bytes: number) => (bytes >= GIB ? `${(bytes / GIB).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / MIB))} MB`);

/** `pyenv_gpu`'s answer (camelCase, as Rust's `Gpu` is serialized). */
interface Gpu {
    name: string;
    memoryUsedMb?: number | null;
    memoryTotalMb?: number | null;
}

export interface GpuMemory {
    name: string;
    totalBytes: number;
    freeBytes: number;
    /** What a run may use: the guard's share of what is free. */
    limitBytes: number;
}

let known: GpuMemory | null = null;
let askedAt = 0;
let asking: Promise<GpuMemory | null> | null = null;
const listeners = new Set<() => void>();

/** The card's memory as nvidia-smi reports it now (asked at most every 30 seconds); null without an NVIDIA card. */
export function gpuMemory(): GpuMemory | null {
    if (Date.now() - askedAt > 30_000 && !asking) {
        askedAt = Date.now();
        asking = invoke<Gpu | null>('pyenv_gpu')
            .then((gpu) => {
                const total = (gpu?.memoryTotalMb ?? 0) * MIB;
                const used = (gpu?.memoryUsedMb ?? 0) * MIB;
                const next = gpu && total > 0 ? { name: gpu.name, totalBytes: total, freeBytes: Math.max(0, total - used), limitBytes: Math.max(0, total - used) * GUARD_HEADROOM } : null;
                const changed = JSON.stringify(next) !== JSON.stringify(known);
                known = next;
                if (changed) listeners.forEach((listener) => listener());
                return next;
            })
            .catch(() => null)
            .finally(() => {
                asking = null;
            });
    }
    return known;
}

export function onGpuMemory(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

const powerOfTwoAtMost = (value: number) => 2 ** Math.floor(Math.log2(Math.max(1, value)));

/**
 * From one measured step: `staticBytes` stay whatever the batch (weights, gradients, optimizer state), the rest grows
 * with it. The largest power-of-two batch that peaks below FITS of the limit, and what it would need.
 */
export function largestBatch(measured: { batchSize: number; peakBytes: number; staticBytes: number }, limitBytes: number, atMost = MAX_SUGGESTED): { batchSize: number; peakBytes: number } | null {
    const perRow = Math.max(1, (measured.peakBytes - measured.staticBytes) / Math.max(1, measured.batchSize));
    const room = limitBytes * FITS - measured.staticBytes;
    if (room <= perRow) return null;
    const batchSize = Math.min(MAX_SUGGESTED, atMost, powerOfTwoAtMost(room / perRow));
    return { batchSize, peakBytes: measured.staticBytes + perRow * batchSize };
}

export interface ProbeResult {
    device: string;
    name?: string;
    totalBytes?: number;
    freeBytes?: number;
    limitBytes?: number;
    baselineBytes?: number;
    chosen: number;
    sizes: { batchSize: number; peakBytes: number; seconds: number }[];
    outOfMemoryAt: number | null;
    largestFitting: number | null;
    /** The run's training rows (newer runners): a suggested batch leaves at least MIN_STEPS steps an epoch. */
    trainRows?: number;
}

/** A larger batch is suggested only while an epoch still has this many steps: fewer, and the model learns little an epoch. */
export const MIN_STEPS = 10;

export interface Advice {
    /** Lines for the run console. */
    lines: string[];
    /** A batch size to offer instead of the chosen one, with why; null when the chosen one is right. */
    suggestion: { batchSize: number; reason: string } | null;
}

/** What a probe found, in words, and the batch size to suggest. */
export function adviceFromProbe(result: ProbeResult): Advice {
    if (result.device !== 'cuda' || !result.limitBytes) return { lines: ['No CUDA card here: the memory check measures a GPU, and this run trains on the CPU.'], suggestion: null };
    const lines = [`GPU memory on ${result.name ?? 'the card'}: a run may use ${formatBytes(result.limitBytes)} of ${formatBytes(result.totalBytes ?? result.limitBytes)} (the rest is in use or kept spare).`];
    for (const size of result.sizes) lines.push(`  batch ${size.batchSize}: ${formatBytes(size.peakBytes)}${size.batchSize === result.chosen ? "  (the design's batch size)" : ''}, a step took ${(size.seconds * 1000).toFixed(0)} ms`);
    if (result.outOfMemoryAt) lines.push(`  batch ${result.outOfMemoryAt}: ran out of memory`);
    const chosen = result.sizes.find((s) => s.batchSize === result.chosen);
    const best = result.largestFitting;
    // The largest measured size that fits and still leaves MIN_STEPS steps an epoch.
    const sensible = result.trainRows ? result.trainRows / MIN_STEPS : Infinity;
    const larger = result.sizes.filter((s) => s.peakBytes <= result.limitBytes! * FITS && s.batchSize <= sensible).reduce<number | null>((most, s) => (most === null || s.batchSize > most ? s.batchSize : most), null);
    let suggestion: Advice['suggestion'] = null;
    if (!chosen || chosen.peakBytes > result.limitBytes * FITS) {
        const smaller = best && best < result.chosen ? best : null;
        suggestion = smaller ? { batchSize: smaller, reason: `batch ${result.chosen} ${chosen ? `needs ${formatBytes(chosen.peakBytes)}` : 'ran out of memory'}; ${smaller} fits` } : null;
        lines.push(smaller ? `Batch ${result.chosen} does not fit well: batch ${smaller} does.` : `Even the smallest batch tried does not fit: make the layers narrower, add pooling before Flatten, or train on the CPU.`);
    } else if (larger && larger >= result.chosen * 4 && chosen.peakBytes < result.limitBytes * ROOMY) {
        suggestion = { batchSize: larger, reason: `batch ${result.chosen} uses ${formatBytes(chosen.peakBytes)} of ${formatBytes(result.limitBytes)}; ${larger} still fits and makes each epoch quicker` };
        lines.push(
            `Batch ${result.chosen} uses little of the card: up to ${best} fits${best && best > larger ? `, and ${larger} still leaves ${MIN_STEPS} steps an epoch on ${result.trainRows!.toLocaleString()} training rows` : ''}. A larger batch makes an epoch quicker (it can change how the model learns: raise the learning rate with it, or keep ${result.chosen}).`,
        );
    } else if (best && best >= result.chosen * 4 && chosen.peakBytes < result.limitBytes * ROOMY) {
        lines.push(`Batch ${result.chosen} fits with room to spare (up to ${best} would), and a larger batch would leave fewer than ${MIN_STEPS} steps an epoch on ${result.trainRows?.toLocaleString() ?? 'these'} training rows: keep ${result.chosen}.`);
    } else {
        lines.push(`Batch ${result.chosen} fits.`);
    }
    return { lines, suggestion };
}

/** The guard's `memory` event of a run's first step, in words, with a suggestion when the card is nearly unused or nearly full.
 *  `rows`, the dataset's (an upper bound on the training rows), keeps a suggested batch to MIN_STEPS steps an epoch or more. */
export function adviceFromRun(event: { peakBytes?: number | null; allocatedBytes?: number | null; capBytes?: number | null; deviceFreeBytes?: number | null; deviceTotalBytes?: number | null }, batchSize: number, rows?: number): Advice | null {
    const peak = event.peakBytes ?? null;
    if (peak === null) return null;
    const limit = event.capBytes ?? (event.deviceFreeBytes != null ? event.deviceFreeBytes + (event.allocatedBytes ?? 0) : null);
    if (!limit) return { lines: [`GPU memory at batch ${batchSize}: ${formatBytes(peak)} at the first step.`], suggestion: null };
    const lines = [`GPU memory at batch ${batchSize}: ${formatBytes(peak)} at the first step, of ${formatBytes(limit)} a run may use.`];
    // What stays whatever the batch cannot be told apart here (the runner may hold its data on the card too), so all of
    // the peak is taken to grow with the batch: the batch suggested is smaller than what would fit, never larger.
    const cap = rows ? powerOfTwoAtMost(rows / MIN_STEPS) : MAX_SUGGESTED;
    const larger = largestBatch({ batchSize, peakBytes: peak, staticBytes: 0 }, limit, cap);
    if (peak < limit * ROOMY && larger && larger.batchSize >= batchSize * 4) {
        lines.push(`A batch of ${larger.batchSize} would fit and make each epoch quicker${rows ? ` (it leaves ${Math.floor(rows / larger.batchSize)} steps an epoch or fewer)` : ''}. Measure GPU memory (Train menu) to see each size.`);
        return { lines, suggestion: { batchSize: larger.batchSize, reason: `the first step used ${formatBytes(peak)} of ${formatBytes(limit)}` } };
    }
    if (peak > limit * FITS) lines.push('That is close to what the card can give: if a step runs short, the run goes on in smaller pieces of the same batch (slower).');
    return { lines, suggestion: null };
}

/** Sets the open design's batch size, as its Training settings would: a new version of the design, which the open canvas
 *  takes in (as the Studio Agent's edits are). True when it was saved. */
export async function applyBatchSize(batchSize: number): Promise<boolean> {
    try {
        const [{ getActiveProject, getAsset, getProjectAssets, peekProject }, { saveModelGraph }, { DEFAULT_TRAINING }] = await Promise.all([
            import('@/lib/project-store'),
            import('@/lib/ml/modelDesigns'),
            import('@/components/studio/builder/types'),
        ]);
        const projectId = getActiveProject()?.id;
        if (!projectId) return false;
        const id = peekProject(projectId)?.active.modelGraphId ?? getProjectAssets(projectId).find((a) => a.type === 'modelGraph')?.id;
        const asset = id ? getAsset(id, projectId) : undefined;
        const persisted = asset?.metadata?.graph as
            | { nodes?: unknown[]; connections?: unknown[]; viewport?: { pan?: { x: number; y: number }; zoom?: number; gridSnap?: boolean }; training?: Record<string, unknown> }
            | undefined;
        if (!asset || !persisted?.nodes || !persisted.connections) return false;
        const graph = { nodes: persisted.nodes, connections: persisted.connections } as never;
        const training = { ...DEFAULT_TRAINING, ...persisted.training, batchSize };
        const viewport = persisted.viewport?.pan ? { x: persisted.viewport.pan.x, y: persisted.viewport.pan.y, zoom: persisted.viewport.zoom ?? 1 } : undefined;
        return !!saveModelGraph(projectId, asset.id, { graph, training, gridSnap: persisted.viewport?.gridSnap ?? true, viewport }, { activate: false });
    } catch {
        return false;
    }
}
