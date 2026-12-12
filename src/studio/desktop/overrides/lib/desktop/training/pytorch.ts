// "Train" with PyTorch in the project's Python (docs/native-port/02 A). The same export "Scale to GPU" makes, without
// its dialog: the design, its data and the runner are written into the project folder, Rust starts the runner, and its
// events become the Model Builder's run console (epochs, charts, Stop). A finished run is imported into Runs and
// Experiments as the web imports any portable run. BuilderCanvas's Train calls `trainHere` first (a build patch in
// scripts/vite-studio.mjs); `false` means "not handled here": the web's own TF.js path runs.
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { resolveMediaRef } from '@/lib/dataHub/mediaStore';
import { buildPortableProject, type ExportDesign } from '@/lib/portable/export';
import { engineLabelValues, wholeTableStandIn, type WholeTable } from '@/lib/portable/data/exportFromEngine';
import type { DatasetMLSchema } from '@/lib/dataHub/schema/mlSchema';
import { fromBuilderGraph } from '@/lib/portable/ir/fromBuilderGraph';
import { readProjectIndex, writePortableProject } from '@/lib/portable/write';
import { accessProjectFolder } from '@/lib/pipelines/portability/projectFolder';
import { getActiveProject, noteActivity } from '@/lib/project-store';
import { STOP_RUN_EVENT, beginRun, getRunConsole, publishRunConsole, reportRunInfo, reportRunMetrics } from '@/lib/studio/runConsole';
import type { SharedDataset } from '@/components/studio/builder/types';
import { currentFolder } from '../../../../host/project';
import { hostIde } from '../../../../bridge';
import { checkPyTorch, effectiveEngine, takeDebugNextRun, takeMeasureNextRun } from './engine';
import { adviceFromProbe, adviceFromRun, applyBatchSize, type Advice, type ProbeResult } from './memory';
import { keepEngineFile, pictureStore, releaseStaged, writeProjectNatively } from './portableFiles';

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
    /** A table the data engine holds, too big for the page (a dataset read in pages): the project is written from it by the engine, over every row (lib/portable/data/exportFromEngine.ts). */
    wholeTable?: { name: string; totalRows: number; headers: string[]; mlSchema?: DatasetMLSchema; open: () => Promise<WholeTable> } | null;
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
    const { design } = request;
    let dataset = request.dataset;
    let table: WholeTable | null = null;
    if (!dataset || dataset.records.length === 0) {
        if (!request.wholeTable) {
            // A dataset read in pages from a database (not by the data engine) has no table to write the project from.
            toast.message('Training in this window with TF.js: this dataset is read in pages from a database, which the PyTorch run cannot take.');
            return false;
        }
        // A table the data engine holds: the design is checked against its columns and the classes the engine counts, and the project's data is written by the engine.
        try {
            table = await request.wholeTable.open();
            const labelValues = await engineLabelValues(table, design.graph.nodes as never, request.wholeTable.name);
            dataset = wholeTableStandIn({ name: request.wholeTable.name, headers: request.wholeTable.headers, mlSchema: request.wholeTable.mlSchema, labelValues });
        } catch (error) {
            toast.error(error instanceof Error ? error.message : String(error));
            return true;
        }
    }
    const rowCount = table && request.wholeTable ? request.wholeTable.totalRows : dataset.records.length;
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
    // The store's copies of a whole table's data file (only a way into the folder) are let go when the folder has it, or the export failed.
    const staged: string[] = [];
    try {
        say('Writing the design, its data and the runner into the project folder…');
        const access = await accessProjectFolder(project.id, { prompt: false });
        if (!access.ok) throw new Error(access.reason);
        const previous = await readProjectIndex(access.root);
        const began = performance.now();
        const seconds = (from: number) => ((performance.now() - from) / 1000).toFixed(1);
        // The pictures stay where the project's store keeps them: Rust hashes them there and copies them into the folder (docs/mvs/decisions.md D-33).
        const pictures = pictureStore(project.id);
        const built = await buildPortableProject({
            projectId: project.id,
            projectName: project.name,
            design,
            dataset,
            ...(table ? { wholeTable: { ...table, keep: keepEngineFile(project.id, table.engine, pictures.sources, staged) }, onStage: (label: string) => say(`${label}…`) } : {}),
            previous,
            createRun: true,
            knownImages: pictures.knownImages,
            readImage: async (ref) => {
                const blob = await resolveMediaRef(ref);
                if (!blob) throw new Error(`The image ${ref} is not in this project's storage any more. Import the dataset again.`);
                return new Uint8Array(await blob.arrayBuffer());
            },
        });
        if (!built.ok) throw new Error(built.diagnostics.map((d) => d.message).join(' '));
        say(`Prepared ${(built.files.length + built.references.length).toLocaleString()} files in ${seconds(began)} s.`);
        const writing = performance.now();
        // Files the person edited in the folder (the runner, its requirements) are kept as they are: the writer keeps
        // every file with no decision, so it is not asked twice (each plan reads every file back).
        const report = built.references.length > 0 ? await writeProjectNatively(root, access.root, built, previous, pictures.sources) : await writePortableProject(access.root, built, previous, {});
        if (report.kept.length > 0) say(`Kept your edits to ${report.kept.join(', ')}.`);
        await releaseStaged(project.id, staged);
        say(`Wrote ${report.written.length.toLocaleString()} files (${report.unchanged.length.toLocaleString()} unchanged) in ${seconds(writing)} s.`);
        if (!built.run) throw new Error('The run could not be prepared.');

        const designId = built.project.designs.find((d) => d.slug === built.designSlug)?.id ?? null;
        if (takeMeasureNextRun()) {
            // "Measure GPU memory on the next Train" (docs/native-port/16 step 4): one real step at several batch sizes, no training.
            say('Measuring GPU memory: one training step at several batch sizes…');
            const result = await invoke<ProbeResult>('portable_probe_memory', { path: root, designId, runId: built.run.id, sizes: null });
            offerAdvice(adviceFromProbe(result), say);
            publishRunConsole({ running: false });
            return true;
        }
        if (takeDebugNextRun()) {
            // "Debug the next run in the IDE" (docs/native-port/16 step 4): the same run, started by the IDE's debugger.
            const ide = hostIde();
            if (!ide) throw new Error('The IDE could not be reached to start its debugger.');
            const prepared = await invoke<{ run: StartedRun['run']; args: string[] }>('portable_run_prepare', { path: root, designId, runId: built.run.id });
            ide.openFile(prepared.run.trainScript);
            if (!(await ide.debugPython(prepared.run.trainScript, prepared.args, `Train ${design.name}`))) {
                say('The debugger did not start; nothing was run.');
                publishRunConsole({ running: false });
                return true;
            }
            active = { root, runId: prepared.run.runId };
            runBatch.set(`${root}::${prepared.run.runId}`, { batchSize: Number(design.training?.batchSize) || 0, rows: rowCount });
            reportRunInfo({ backend: 'PyTorch (IDE debugger)', engine: 'pytorch', runId: prepared.run.runId });
            say(`$ python ${prepared.run.trainScript} ${prepared.args.join(' ')}  (in the IDE's debugger: breakpoints in train.py stop it)`);
            noteActivity(project.id, 'train', `Started a PyTorch run of ${design.name} in the IDE's debugger`);
            void follow(root, prepared.run.runId, project.id, say, { alive: () => ide.isDebugging(), record: true });
            return true;
        }
        const started = await invoke<StartedRun>('portable_run_start', { path: root, designId, runId: built.run.id, device: 'auto', resume: false, python: null });
        active = { root, runId: started.run.runId };
        runBatch.set(`${root}::${started.run.runId}`, { batchSize: Number(design.training?.batchSize) || 0, rows: rowCount });
        reportRunInfo({ backend: `PyTorch (${started.device})`, engine: 'pytorch', runId: started.run.runId });
        say(`$ ${started.command}`);
        noteActivity(project.id, 'train', `Started a PyTorch run of ${design.name} on ${started.device}`);
        void follow(root, started.run.runId, project.id, say);
        return true;
    } catch (error) {
        await releaseStaged(project.id, staged);
        say(`Error: ${error instanceof Error ? error.message : String(error)}`);
        publishRunConsole({ running: false });
        toast.error(error instanceof Error ? error.message : String(error));
        active = null;
        return true;
    }
}

/** The batch size each started run trains with and its dataset's rows, for reading its memory event. */
const runBatch = new Map<string, { batchSize: number; rows: number }>();
const batchOf = (root: string, runId: string) => runBatch.get(`${root}::${runId}`) ?? { batchSize: 0, rows: 0 };

/** Says the advice in the run console and, when it suggests another batch size, offers to use it for the next run. */
function offerAdvice(advice: Advice, say: (line: string) => void): void {
    advice.lines.forEach(say);
    const suggestion = advice.suggestion;
    if (!suggestion) return;
    toast.message(`Batch size ${suggestion.batchSize} would suit this card better`, {
        description: `${suggestion.reason[0].toUpperCase()}${suggestion.reason.slice(1)}.`,
        duration: 20000,
        action: {
            label: `Use ${suggestion.batchSize}`,
            onClick: () => {
                void applyBatchSize(suggestion.batchSize).then((done) =>
                    done ? toast.success(`Batch size set to ${suggestion.batchSize} for the next run.`) : toast.error('The batch size could not be changed: set it in Training.'),
                );
            },
        },
    });
}

/** Reads the run's events until it ends, feeding the console; then imports the run. A run under the IDE's debugger
 *  is alive while the debug session is, and is recorded here (no process of this app saw it end). */
async function follow(root: string, runId: string, projectId: string, say: (line: string) => void, debug?: { alive: () => boolean; record: boolean }): Promise<void> {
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
                        // The runner marks a line that is only information (the score on the test rows) with level "info".
                        say(`${event.level === 'info' ? '' : 'Warning: '}${String(event.message ?? '')}`);
                    } else if (event.kind === 'completed') {
                        finished = 'completed';
                    } else if (event.kind === 'failed') {
                        finished = 'failed';
                        say(`Failed: ${String(event.message ?? event.code ?? 'the run failed')}`);
                    } else if (event.kind === 'memory' && event.step === 1) {
                        // What the first step held on the card (the out-of-memory guard's event): said, with a batch size to suggest when there is much room.
                        const { batchSize, rows } = batchOf(root, runId);
                        const advice = adviceFromRun(event as never, batchSize, rows || undefined);
                        if (advice) offerAdvice(advice, say);
                    } else if (event.kind === 'xray') {
                        reportRunMetrics({ ...event, kind: 'xray' });
                    }
                }
            }
            if (finished) break;
            const alive = debug ? debug.alive() : (await invoke<string[]>('portable_running').catch(() => [])).some((key) => key.endsWith(`::${runId}`));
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
    if (debug?.record) await invoke('portable_run_record', { path: root, runId }).catch(() => false);
    try {
        const { checkForNewRuns } = await import('@/lib/portable/importRuns');
        const result = await checkForNewRuns(projectId, { prompt: false });
        if (result.ok && result.imported.length > 0) toast.success('The PyTorch run is in Runs and Experiments.');
        else if (!result.ok && !result.quiet) toast.error(`The run finished but could not be brought in: ${result.reason}`);
    } catch (error) {
        toast.error(`The run finished but could not be brought in: ${error instanceof Error ? error.message : String(error)}`);
    }
}
