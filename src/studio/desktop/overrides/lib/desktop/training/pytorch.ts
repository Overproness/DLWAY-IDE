// "Train" with PyTorch in the project's Python (docs/native-port/02 A). The same export "Scale to GPU" makes, without
// its dialog: the design, its data and the runner are written into the project folder, Rust starts the runner, and its
// events become the Model Builder's run console (epochs, charts, Stop). A finished run is imported into Runs and
// Experiments as the web imports any portable run. BuilderCanvas's Train calls `trainHere` first (a build patch in
// scripts/vite-studio.mjs); `false` means "not handled here": the web's own TF.js path runs.
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { resolveMediaRef } from '@/lib/dataHub/mediaStore';
import { buildPortableProject, type ExportDesign } from '@/lib/portable/export';
import { fromBuilderGraph } from '@/lib/portable/ir/fromBuilderGraph';
import { planWrite, readProjectIndex, writePortableProject, type FileDecision } from '@/lib/portable/write';
import { accessProjectFolder } from '@/lib/pipelines/portability/projectFolder';
import { getActiveProject, noteActivity } from '@/lib/project-store';
import { STOP_RUN_EVENT, beginRun, getRunConsole, publishRunConsole, reportRunInfo, reportRunMetrics } from '@/lib/studio/runConsole';
import type { SharedDataset } from '@/components/studio/builder/types';
import { currentFolder } from '../../../../host/project';
import { checkPyTorch, effectiveEngine } from './engine';

interface StartedRun {
    run: { runId: string; designSlug: string; runPath: string; trainScript: string; reused: boolean };
    pid: number;
    device: string;
    command: string;
}

interface PortableEvent {
    kind: string;
    t?: number;
    [key: string]: unknown;
}

export interface TrainRequest {
    design: ExportDesign;
    dataset: SharedDataset | null;
    openDock?: (tab: 'run' | 'problems') => void;
}

const NO_HASH = `sha256:${'0'.repeat(64)}`;
const POLL_MS = 400;

/** Why a design cannot train with PyTorch yet: the first layer that is not portable, in a sentence; null when it can. */
export function notPortableReason(design: ExportDesign, dataset: SharedDataset | null): string | null {
    const compiled = fromBuilderGraph({ graph: design.graph as never, designId: design.id, graphHash: NO_HASH, dataset, training: design.training });
    if (compiled.ok) return null;
    const blocker = compiled.diagnostics.find((d) => d.severity === 'blocker');
    return blocker?.message ?? 'This design cannot be written for PyTorch yet.';
}

let active: { root: string; runId: string } | null = null;

/** Trains the design with PyTorch when that is the engine and the design is portable. Returns false to let TF.js train. */
export async function trainHere(request: TrainRequest): Promise<boolean> {
    if (effectiveEngine() !== 'pytorch') return false;
    const root = currentFolder();
    const project = getActiveProject();
    if (!root || !project) return false;
    const { design, dataset } = request;
    if (!dataset || dataset.records.length === 0) {
        // A dataset read in pages (from a database) is not written for the runner yet (docs/native-port/03 step 7).
        toast.message('Training in this window with TF.js: this dataset is read in pages, which the PyTorch run cannot take yet.');
        return false;
    }
    const reason = notPortableReason(design, dataset);
    if (reason) {
        toast.message('Training in this window with TF.js: this design cannot run on PyTorch yet.', { description: reason, duration: 12000 });
        return false;
    }
    const readiness = await checkPyTorch();
    if (!readiness?.ready) {
        toast.error(readiness?.note ?? 'Set up Python for this project to train with PyTorch.', { duration: 12000 });
        return true;
    }
    if (active) {
        toast.error('A PyTorch run is already going. Stop it first, or wait for it to finish.');
        return true;
    }

    request.openDock?.('run');
    beginRun('python', `python ${design.name} (PyTorch · ${readiness.device})`, project.id);
    const lines: string[] = [...getRunConsole().lines];
    const say = (line: string) => {
        lines.push(line);
        publishRunConsole({ lines: [...lines] });
    };
    try {
        say('Writing the design, its data and the runner into the project folder…');
        const access = await accessProjectFolder(project.id, { prompt: false });
        if (!access.ok) throw new Error(access.reason);
        const previous = await readProjectIndex(access.root);
        const built = await buildPortableProject({
            projectId: project.id,
            projectName: project.name,
            design,
            dataset,
            previous,
            createRun: true,
            readImage: async (ref) => {
                const blob = await resolveMediaRef(ref);
                if (!blob) throw new Error(`The image ${ref} is not in this project's storage any more. Import the dataset again.`);
                return new Uint8Array(await blob.arrayBuffer());
            },
        });
        if (!built.ok) throw new Error(built.diagnostics.map((d) => d.message).join(' '));
        // Files the person edited in the folder (the runner, its requirements) are kept as they are.
        const plan = await planWrite(access.root, built, previous);
        const decisions: Record<string, FileDecision> = Object.fromEntries(plan.conflicts.map((c) => [c.path, 'keep' as FileDecision]));
        if (plan.conflicts.length > 0) say(`Kept your edits to ${plan.conflicts.map((c) => c.path).join(', ')}.`);
        await writePortableProject(access.root, built, previous, decisions);
        if (!built.run) throw new Error('The run could not be prepared.');

        const designId = built.project.designs.find((d) => d.slug === built.designSlug)?.id ?? null;
        const started = await invoke<StartedRun>('portable_run_start', { path: root, designId, runId: built.run.id, device: 'auto', resume: false, python: null });
        active = { root, runId: started.run.runId };
        reportRunInfo({ backend: `PyTorch (${started.device})`, engine: 'pytorch', runId: started.run.runId });
        say(`$ ${started.command}`);
        noteActivity(project.id, 'train', `Started a PyTorch run of ${design.name} on ${started.device}`);
        void follow(root, started.run.runId, project.id, say);
        return true;
    } catch (error) {
        say(`Error: ${error instanceof Error ? error.message : String(error)}`);
        publishRunConsole({ running: false });
        toast.error(error instanceof Error ? error.message : String(error));
        active = null;
        return true;
    }
}

/** Reads the run's events until it ends, feeding the console; then imports the run. */
async function follow(root: string, runId: string, projectId: string, say: (line: string) => void): Promise<void> {
    let offset = 0;
    let finished: 'completed' | 'failed' | 'stopped' | null = null;
    let exitSeen = false;
    const onStop = () => void invoke('portable_run_stop', { path: root, runId }).catch(() => {});
    window.addEventListener(STOP_RUN_EVENT, onStop);
    try {
        for (;;) {
            const chunk = await invoke<{ events: PortableEvent[]; offset: number }>('portable_events', { path: root, runId, offset }).catch(() => null);
            if (chunk) {
                offset = chunk.offset;
                for (const event of chunk.events) {
                    if (event.kind === 'epoch') {
                        reportRunMetrics({ ...event, kind: 'epoch' });
                        const parts = [`epoch ${event.epoch}/${event.totalEpochs}`, `loss ${Number(event.loss).toFixed(4)}`];
                        if (typeof event.accuracy === 'number') parts.push(`acc ${event.accuracy.toFixed(4)}`);
                        if (typeof event.valLoss === 'number') parts.push(`val_loss ${event.valLoss.toFixed(4)}`);
                        if (typeof event.valAccuracy === 'number') parts.push(`val_acc ${event.valAccuracy.toFixed(4)}`);
                        say(parts.join(' · '));
                    } else if (event.kind === 'started') {
                        const hardware = event.hardware && typeof event.hardware === 'object' ? (event.hardware as Record<string, unknown>) : {};
                        const name = typeof hardware.name === 'string' ? hardware.name : typeof hardware.device === 'string' ? hardware.device : null;
                        say(`Started on ${String(event.device ?? 'cpu')}${name ? ` (${name})` : ''}, seed ${String(event.seed ?? '?')}.`);
                        reportRunInfo({ device: event.device, hardware: event.hardware, seed: event.seed, runner: event.runner });
                    } else if (event.kind === 'warning') {
                        say(`Warning: ${String(event.message ?? '')}`);
                    } else if (event.kind === 'completed') {
                        finished = 'completed';
                    } else if (event.kind === 'failed') {
                        finished = 'failed';
                        say(`Failed: ${String(event.message ?? event.code ?? 'the run failed')}`);
                    } else if (event.kind === 'xray') {
                        reportRunMetrics({ ...event, kind: 'xray' });
                    }
                }
            }
            if (finished) break;
            const running = await invoke<string[]>('portable_running').catch(() => []);
            const alive = running.some((key) => key.endsWith(`::${runId}`));
            if (!alive) {
                // The process ended; read once more for the last lines it wrote.
                if (exitSeen) {
                    finished = finished ?? 'stopped';
                    break;
                }
                exitSeen = true;
                continue;
            }
            await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        }
    } finally {
        window.removeEventListener(STOP_RUN_EVENT, onStop);
        active = null;
    }
    say(finished === 'completed' ? 'Finished. Bringing the run into Runs and Experiments…' : finished === 'failed' ? 'The run failed; what it wrote is in the run folder (dlway/runs).' : 'Stopped.');
    publishRunConsole({ running: false });
    if (finished !== 'completed') return;
    try {
        const { checkForNewRuns } = await import('@/lib/portable/importRuns');
        const result = await checkForNewRuns(projectId, { prompt: false });
        if (result.ok && result.imported.length > 0) toast.success('The PyTorch run is in Runs and Experiments.');
        else if (!result.ok && !result.quiet) toast.error(`The run finished but could not be brought in: ${result.reason}`);
    } catch (error) {
        toast.error(`The run finished but could not be brought in: ${error instanceof Error ? error.message : String(error)}`);
    }
}
