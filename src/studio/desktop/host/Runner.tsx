// The web Studio has one code runner, owned by its Code editor: Model Builder's Train (and other
// views) send generated source to it and watch the run through lib/studio/runConsole. The desktop
// has no web editor, so this component is the runner. It follows CodeEditor.tsx's run path.
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTFJS } from '@/hooks/use-tfjs';
import { packRows } from '@/lib/ml/packedRows';
import { bundleForWorker } from '@/components/studio/explorer/bundle';
import {
    RUN_GENERATED_EVENT,
    STOP_RUN_EVENT,
    beginRun,
    getRunConsole,
    publishRunConsole,
    reportRunInfo,
    reportRunMetrics,
    type RunDataset,
    type RunExtras,
} from '@/lib/studio/runConsole';
import { editorRunContext } from '@/lib/ml/runContext';
import { keepTrainedModel, modelSources, recordClassicalTraining } from '@/lib/ml/modelSaving';
import { isValidModelArtifactFile } from '@/lib/ml/modelArtifact';
import { recordClassicalRun, recordNeuralRunEvaluations } from '@/lib/ml/runEvaluation';
import { openCursorForSource } from '@/lib/dataHub/cursor';
import { readCursorFully } from '@/lib/ml/preprocessing/datasetLoader';
import { getActiveProjectId, noteActivity } from '@/lib/project-store';
import type { DataHubCell, DataSource } from '@/lib/dataHub/types';
import { pyenv } from '../../../infrastructure/pyenv/api';
import { KernelClient } from '../platform/python/kernelClient';
import { directoryHandleFor, fsx, joinPath } from '../platform/fs';
import { hostIde } from '../bridge';
import { nativeClassicalJob, trainClassicalNatively } from './nativeClassical';

/** The IDE tells the frame when the project's Python environment changes. */
export const PYTHON_CHANGED_EVENT = 'dlway:python-changed';

/** The same rows the web editor gives Python as hubData, from memory (no browser-only fetches). */
function pythonPreamble(data: RunDataset | null): string {
    const json = (value: unknown) => JSON.stringify(JSON.stringify(value));
    return [
        'import json as __dlway_json',
        `hubData = __dlway_json.loads(${json(data?.records ?? [])})`,
        `dataHeaders = __dlway_json.loads(${json(data?.headers ?? [])})`,
        `dataName = ${JSON.stringify(data?.name ?? '')}`,
        `dataQueryBacked = ${data?.queryBacked ? 'True' : 'False'}`,
        'dataSourceToken = ""',
        'dataServerDatasetId = ""',
        'async def dlway_dataset_batch(limit=1000, offset=0):',
        '    records = hubData[int(offset):int(offset) + int(limit)]',
        '    next_offset = int(offset) + len(records)',
        "    return {'headers': dataHeaders, 'records': records, 'rows': [], 'nextOffset': next_offset if next_offset < len(hubData) else None}",
        'async def dlway_load_dataset_rows(limit=1000, offset=0):',
        "    return (await dlway_dataset_batch(limit, offset)).get('records', [])",
        '',
    ].join('\n');
}

/** The rows a run gets as hubData: a paged source is read in full. */
async function rowsOf(source: DataSource): Promise<RunDataset> {
    let headers: string[];
    let records: Record<string, DataHubCell>[];
    if (source.access === 'inline') {
        headers = source.headers;
        records = source.records;
    } else {
        const cursor = await openCursorForSource(source);
        const rows = await readCursorFully(cursor);
        headers = cursor.headers;
        records = rows.map((row) => Object.fromEntries(cursor.headers.map((h, i) => [h, row[i]])));
    }
    return {
        name: source.name,
        headers,
        records,
        queryBacked: source.access === 'cursor' || !!source.queryBacked,
        databaseToken: source.databaseToken,
        serverDatasetId: source.serverDatasetId,
    };
}

function preambleFor(data: RunDataset | null): string {
    const projectId = getActiveProjectId() ?? '';
    const value = (v: unknown) => JSON.stringify(v);
    return [
        // The rows go with the run message, packed by column (lib/ml/packedRows.ts), not written into the script as JSON.
        'const hubData = globalThis.__dlwayHubData || [];',
        `const dataHeaders = ${value(data?.headers ?? [])};`,
        `const dataName = ${value(data?.name ?? '')};`,
        `const dataQueryBacked = ${data?.queryBacked ? 'true' : 'false'};`,
        `const dataSourceToken = ${value(data?.databaseToken ?? '')};`,
        `const dataServerDatasetId = ${value(data?.serverDatasetId ?? '')};`,
        'globalThis.__dlwayDataSourceToken = dataSourceToken;',
        `globalThis.__dlwayProjectId = ${value(projectId)};`,
        '',
    ].join('\n');
}

/** Writes a checkpoint the worker handed over into <project>/checkpoints/<model>/latest.json, replacing the last one. The path
 *  written, or null when it could not be. */
async function writeCheckpoint(root: string | null, checkpoint: { name: string; artifact: unknown }): Promise<string | null> {
    if (!root) return null;
    try {
        const safe = checkpoint.name.replace(/[^\w.-]+/g, '_') || 'model';
        const folder = await (await (await directoryHandleFor(root)).getDirectoryHandle('checkpoints', { create: true })).getDirectoryHandle(safe, { create: true });
        const file = await folder.getFileHandle('latest.json', { create: true });
        const writable = await file.createWritable();
        await writable.write(JSON.stringify(checkpoint.artifact));
        await writable.close();
        return `checkpoints/${safe}/latest.json`;
    } catch {
        return null;
    }
}

export function Runner({ activeDataset, root }: { activeDataset: DataSource | null; root: string | null }) {
    const { status, runCode, stop, resourceStats } = useTFJS();
    const kernel = useRef<KernelClient | null>(null);
    const [pythonState, setPythonState] = useState<'absent' | 'ready' | 'running' | 'error'>('absent');
    const [lines, setLines] = useState<string[]>([]);
    const [running, setRunning] = useState(false);
    const busy = useRef(false);
    const dataset = useRef(activeDataset);
    dataset.current = activeDataset;

    useEffect(() => {
        publishRunConsole({ mounted: true });
        return () => {
            kernel.current?.stop();
            publishRunConsole({ mounted: false, tfjs: 'absent', python: 'absent', running: false });
        };
    }, []);
    // Python is ready when the project has an environment; the kernel starts with the first run.
    useEffect(() => {
        let alive = true;
        const refresh = () => {
            if (!root) return setPythonState('absent');
            pyenv
                .current(root)
                .then((env) => alive && setPythonState((state) => (state === 'running' ? state : env ? 'ready' : 'absent')))
                .catch(() => alive && setPythonState('error'));
        };
        refresh();
        const changed = () => {
            // A new environment means a new interpreter: the old kernel belongs to the old one.
            kernel.current?.stop();
            kernel.current = null;
            refresh();
        };
        window.addEventListener(PYTHON_CHANGED_EVENT, changed);
        return () => {
            alive = false;
            window.removeEventListener(PYTHON_CHANGED_EVENT, changed);
        };
    }, [root]);
    useEffect(() => publishRunConsole({ python: pythonState }), [pythonState]);
    useEffect(() => publishRunConsole({ tfjs: status }), [status]);
    useEffect(() => publishRunConsole({ lines }), [lines]);
    useEffect(() => publishRunConsole({ running }), [running]);
    // The TF.js worker's memory, for the Model Builder's Monitor tab.
    useEffect(() => publishRunConsole({ resources: resourceStats }), [resourceStats]);

    const append = useCallback((text: string) => setLines((previous) => [...previous, text]), []);

    // What the run in progress lets go of when it ends (a table the engine holds, for a run that reads it a page at a time: lib/ml/wholeTableRun.ts).
    const releasing = useRef<RunDataset['release'] | null>(null);
    const finish = useCallback(() => {
        busy.current = false;
        setRunning(false);
        const release = releasing.current;
        releasing.current = null;
        if (release) void Promise.resolve(release()).catch(() => undefined);
    }, []);

    /** Python runs in the project's own Python, in a kernel that keeps its variables between runs. */
    const runPython = useCallback(
        async (code: string, runDataset: RunDataset | null | undefined) => {
            let data: RunDataset | null = null;
            try {
                data = runDataset !== undefined ? runDataset : dataset.current ? await rowsOf(dataset.current) : null;
            } catch (error) {
                append(`[warn] the dataset could not be read: ${error instanceof Error ? error.message : String(error)}`);
            }
            if (data) append(`[info] hubData loaded: ${data.records.length} rows from "${data.name}"`);
            const client = (kernel.current ??= new KernelClient());
            try {
                setPythonState('running');
                publishRunConsole({ python: 'running' });
                await client.start();
                const left = await client.ensureImports(code, (text) => append(`[info] ${text}`));
                if (left.length) append(`[warn] not installed in this project's Python: ${left.join(', ')}. Install them in DLWAY → Python if the code needs them.`);
            } catch (error) {
                append(`[error] ${error instanceof Error ? error.message : String(error)}`);
                kernel.current = null;
                client.stop();
                setPythonState('absent');
                finish();
                return;
            }
            const id = client.newRequestId();
            let figures = 0;
            const stop = client.onMessage((message) => {
                if (message.type === 'output') append(String(message.text ?? ''));
                else if (message.type === 'error') append(String(message.text ?? ''));
                else if (message.type === 'image') {
                    const folder = joinPath(root ?? '', 'outputs/figures');
                    const name = `run${getRunConsole().runId}-${++figures}.png`;
                    void saveFigure(folder, name, String(message.content ?? '')).then(
                        () => append(`[image] a figure was saved to outputs/figures/${name}`),
                        (error: unknown) => append(`[warn] a figure could not be saved: ${error instanceof Error ? error.message : String(error)}`),
                    );
                } else if (message.type === 'exit') {
                    stop();
                    kernel.current = null;
                    append('[error] Python stopped.');
                    setPythonState('ready');
                    finish();
                } else if (message.type === 'done' && message.id === id) {
                    stop();
                    setPythonState('ready');
                    finish();
                    append('─── Run complete ───');
                }
            });
            await client.send({ type: 'run', id, code: pythonPreamble(data) + code });
        },
        [append, finish, root],
    );

    const run = useCallback(
        async (code: string, filename: string, runDataset: RunDataset | null | undefined, extras: RunExtras | undefined) => {
            if (busy.current) {
                toast.info('A run is already in progress.');
                void Promise.resolve(runDataset?.release?.()).catch(() => undefined);
                return;
            }
            busy.current = true;
            releasing.current = runDataset?.release ?? null;
            setRunning(true);
            const python = filename.endsWith('.py');
            const command = `${python ? 'python' : 'node'} ${filename}`;
            const context = extras?.context ?? editorRunContext();
            beginRun(python ? 'python' : 'tfjs', command, context?.projectId ?? getActiveProjectId());
            setLines([`$ ${command}`]);
            if (python) {
                await runPython(code, runDataset);
                return;
            }

            let data: RunDataset | null = null;
            try {
                data = runDataset !== undefined ? runDataset : dataset.current ? await rowsOf(dataset.current) : null;
            } catch (error) {
                append(`[warn] the dataset could not be read: ${error instanceof Error ? error.message : String(error)}`);
            }
            if (data?.pull) {
                // A table the page does not hold: the code asks for each page of its rows with dlway.pull, answered below (the web editor says the same).
                append(`[info] ${data.name}: ${data.headers.length} columns, read from the data engine a page at a time`);
                data.notes?.forEach((note) => append(`[info] ${note}`));
            } else if (data) append(`[info] hubData loaded: ${data.records.length} rows · ${data.headers.length} columns from "${data.name}"`);
            const start = extras?.startModel ? `const dlwayStartModel = ${JSON.stringify(extras.startModel)};\n` : '';
            const datasetName = data?.name ?? null;
            const projectId = context?.projectId ?? getActiveProjectId();
            const sources = () => modelSources({ filename, datasetName, context });
            let trained = false;
            const onMetrics = (metrics: unknown) => {
                trained = true;
                reportRunMetrics(metrics);
                const report = metrics as { model?: unknown; algorithm?: unknown; seed?: unknown } | null;
                if (!report?.model || typeof report.algorithm !== 'string' || !data || !projectId) return;
                const s = sources();
                const startedAt = getRunConsole().startedAt;
                const endedAt = Date.now();
                const algorithm = report.algorithm;
                const seed = typeof report.seed === 'number' ? report.seed : null;
                void recordClassicalRun({
                    projectId,
                    payload: report,
                    records: data.records,
                    name: s.graph?.name ?? algorithm.replace(/_/g, ' '),
                    inputs: [s.graph?.id, s.dataset?.id, s.version?.id].filter((id): id is string => !!id),
                    targetColumn: s.targetColumn ?? undefined,
                }).then((result) => {
                    if (result.model) recordClassicalTraining({ model: result.model, algorithm, seed, evaluations: result.evaluations, startedAt, endedAt }, { filename, datasetName, context });
                    append(`[info] ${result.message}`);
                });
            };

            // A classical model from the Builder trains natively, with the same result as the script (nativeClassical.ts).
            const native = data ? nativeClassicalJob(code, extras) : null;
            if (native && data) {
                const at = performance.now();
                try {
                    const report = await trainClassicalNatively(native, data);
                    append(`[info] Trained natively (${native.algorithm.replace(/_/g, ' ')}) in ${Math.round(performance.now() - at)} ms: the same model the website's script trains.`);
                    onMetrics(report);
                    finish();
                    if (trained) noteActivity(projectId, 'train', `Trained a model (${filename})`);
                    append('─── Run complete ───');
                    return;
                } catch (error) {
                    append(`[info] Native training was not possible (${error instanceof Error ? error.message : String(error)}); running the script instead.`);
                }
            }

            let hubRows: Awaited<ReturnType<typeof packRows>> | null = null;
            if (data && data.records.length > 0) {
                try {
                    hubRows = await packRows(data.records);
                } catch (error) {
                    append(`[warn] the dataset could not be passed to the run: ${error instanceof Error ? error.message : String(error)}`);
                }
            }

            runCode(
                preambleFor(data) + start + bundleForWorker(code, filename, { [filename]: code }),
                {
                    ...(data?.pull ? { onPull: data.pull } : null),
                    hubRows,
                    onOutput: (text) => {
                        if (/Epoch\s+\d+/i.test(text) && /loss/i.test(text)) trained = true;
                        append(text);
                    },
                    onError: (text) => append(`[error] ${text}`),
                    onRunInfo: (info) => reportRunInfo(info),
                    onMetrics,
                    // Checkpoints go into the project folder, checkpoints/<model>/latest.json, as on the web (the worker cannot reach
                    // the folder itself, so it hands them here). Without a project folder there is nowhere to put them.
                    ...(hostIde()?.getWorkspaceRoot() ? { onCheckpointArtifact: (checkpoint: { name: string; epoch: number; artifact: unknown }) => void writeCheckpoint(hostIde()?.getWorkspaceRoot() ?? null, checkpoint).then((path) => append(path ? `✓ Checkpoint saved: ${path} (epoch ${checkpoint.epoch})` : `[warn] The checkpoint for epoch ${checkpoint.epoch} could not be written.`)) } : null),
                    // The trained model is kept in the project's own store.
                    captureModelArtifacts: true,
                    onModelArtifact: ({ name, artifact }) => {
                        void keepTrainedModel(artifact, { filename, datasetName, context, module: /^generated_model\./.test(filename) ? 'modelBuilder' : 'code' }).then((kept) => {
                            if (!kept) {
                                toast.error(`Model "${name}" could not be kept. No project is open.`);
                                return;
                            }
                            toast.success(`Model "${name}" saved in this project`);
                            if (!data || !projectId || !isValidModelArtifactFile(artifact)) return;
                            if (data.pull) {
                                append(`[info] "${name}" was not scored on rows: this table is read a page at a time, so its validation numbers above are the data engine's hold-out.`);
                                return;
                            }
                            const s = sources();
                            void recordNeuralRunEvaluations({
                                projectId,
                                modelAssetId: kept.id,
                                artifact,
                                records: data.records,
                                headers: data.headers,
                                inputs: [s.graph?.id, s.dataset?.id, s.version?.id].filter((id): id is string => !!id),
                            }).then((result) => append(`[info] ${result.ok ? `Scored "${name}": ` : `"${name}" was not scored: `}${result.message}`));
                        });
                    },
                    onDone: () => {
                        finish();
                        if (trained) noteActivity(projectId, 'train', `Trained a model (${filename})`);
                        append('─── Run complete ───');
                    },
                },
                filename.endsWith('.ts') || filename.endsWith('.tsx'),
                filename,
                null,
            );
        },
        [append, finish, runCode, runPython],
    );

    useEffect(() => {
        const onRun = (event: Event) => {
            const detail = (event as CustomEvent).detail as { code?: unknown; filename?: unknown; dataset?: RunDataset | null; extras?: RunExtras } | undefined;
            if (typeof detail?.code === 'string' && typeof detail.filename === 'string') void run(detail.code, detail.filename, detail.dataset, detail.extras);
        };
        const onStop = () => {
            if (!busy.current) return;
            kernel.current?.interrupt();
            stop();
            finish();
            append('■ Stopped by user');
        };
        window.addEventListener(RUN_GENERATED_EVENT, onRun);
        window.addEventListener(STOP_RUN_EVENT, onStop);
        return () => {
            window.removeEventListener(RUN_GENERATED_EVENT, onRun);
            window.removeEventListener(STOP_RUN_EVENT, onStop);
        };
    }, [run, stop, append, finish]);

    return null;
}

async function saveFigure(folder: string, name: string, base64: string): Promise<void> {
    await fsx.mkdir(folder);
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const session = await fsx.writeOpen(joinPath(folder, name), false);
    try {
        await fsx.write(session, 0, bytes);
        await fsx.writeClose(session);
    } catch (error) {
        await fsx.writeAbort(session);
        throw error;
    }
}
