// Lowering a published pipeline to a native plan (docs/mvs/decisions.md D-26): SQL over files that Rust runs in
// DuckDB without the Studio frame (src-tauri/src/domain/pipelines). This file holds the rules and nothing of the
// page; nativePlans.ts gives it the page's own dataset resolution, recipe compiler and file readers.
//
// What lowers: reading a dataset (its file in the project's store, with the Data Hub's reader for its format), a
// Data Hub recipe whose steps all fold to SQL (the web's `compileSteps`, as a run does for a single-table recipe),
// and saving a table into the project folder as the step saves it (the stored file, or CSV or JSON lines), with the
// same file names and the same rename, replace or stop when the file is there. Anything else stops the lowering at
// that step, and the plan says which step and why.
//
// A native run differs from the frame's in what it records, not in the files it writes: it reads the dataset
// versions the plan was lowered with (the frame lowers again when the data changes), it makes no Data Hub dataset
// version, run record or activity entry, and a recipe's result is saved without a version number in its name.

export type SaveFormat = 'copy' | 'csv' | 'parquet' | 'ndjson';
export type OnExisting = 'rename' | 'replace' | 'fail';

export type PlanStep =
    | {
          kind: 'read';
          id: string;
          title: string;
          file: string;
          format: string;
          reader: string | null;
          timeZone?: string;
          fromTrigger?: boolean;
          /** A step that reads the newest version of the dataset a "new version" trigger watches: a run for a new version reads that one's file (`Plan::with_newest_version`). */
          newestOf?: string;
          /** That version's stored file, when it is not the file the step reads, and its number (the `{version}` of a save's name). */
          stored?: string;
          version?: number;
      }
    | { kind: 'sql'; id: string; title: string; sql: string }
    | { kind: 'save'; id: string; title: string; from: string; folder: string; name: string; format: SaveFormat; onExisting: OnExisting; source?: string };

/** When a timed trigger comes due (`domain::pipelines::plan::Schedule`), worked out in nativeSchedule.ts. */
export interface PlanSchedule {
    dueTimes: number[];
    /** A plain interval: the native clock goes on past the list by itself. */
    everyMs?: number;
    catchUp: 'once' | 'skip';
}

export interface Blocked {
    step: string;
    operation: string;
    reason: string;
}

/** The plan file (`.dlway/pipelines/<id>/native.json`), as `domain::pipelines::plan::Plan` reads it. */
export interface NativePlan {
    format: 1;
    pipelineId: string;
    name: string;
    revisionId: string;
    revisionNumber: number;
    loweredAt: number;
    trigger: unknown;
    schedule: PlanSchedule | null;
    steps: PlanStep[];
    blocked: Blocked | null;
}

export interface LoweringNode {
    id: string;
    operationId: string;
    config: unknown;
    parameterBindings?: Record<string, string>;
    onFailure?: unknown;
    breakpoint?: unknown;
}

export interface LoweringEdge {
    sourceNodeId: string;
    sourcePort: string;
    targetNodeId: string;
    targetPort: string;
    kind: 'data' | 'control';
}

/** A dataset version as a run reads it. */
export interface DatasetFile {
    datasetName: string;
    versionNumber: number;
    /** The file the engine reads (relative to the project folder, or a full path), its format, and the Data Hub's
     *  DuckDB reader for it with `'@file'` in place of the file; null for a format Rust reads itself. */
    file: string;
    format: string;
    reader: string | null;
    /** The file as it is stored, which "Save files" copies: its path, its format and its extension. */
    stored: { file: string; format: string; extension: string };
    /** Its sensitivity label, with those of what it was made from. */
    label: string | null;
}

export interface LoweringDeps {
    dataset(datasetId: string, policy: unknown): Promise<DatasetFile | { error: string }>;
    /** A recipe applied to the table `baseView`, with the step's parameter values: its name and SQL, or why not. */
    recipe(recipeAssetId: string, parameterValues: unknown, baseView: string): Promise<{ name: string; sql: string } | { error: string }>;
    /** The dataset a recipe step writes its result into (its own, or the one it was set to), by name. */
    outputName(nodeId: string, policy: unknown, defaultName: string): Promise<string>;
    safeFileName(name: string): string;
    folderPath(folder: string): { ok: true; segments: string[] } | { ok: false; message: string };
    operationLabel(operationId: string): string;
    /** The page's time zone, in which a workbook's dates are written as text. */
    timeZone: string;
}

export interface LoweringInput {
    /** The trigger's text parameter that receives the arriving file's path, and the folder it arrives in (a file-arrival trigger that is on). */
    fileParameter?: string;
    triggerFolder?: string;
    /** The dataset a "new version" trigger that is on watches: the steps that read its newest version follow it. */
    watchedDataset?: string;
    pipelineId: string;
    name: string;
    revisionId: string;
    revisionNumber: number;
    trigger: unknown;
    /** When its timed trigger comes due, if it has one that is on. */
    schedule?: PlanSchedule | null;
    /** The steps with the pipeline's parameter values applied, or why they could not be. */
    nodes: LoweringNode[];
    edges: LoweringEdge[];
    parameterProblem?: Blocked;
}

/** The view a step's table is known by in the SQL after it (`domain::pipelines::plan::view`). */
export const viewOf = (stepId: string) => `"step_${stepId}"`;

/** What the "Read File" step reads with, by kind of file (`READER` in lib/pipelines/adapters/readFolderFileAdapter.ts): the format as the plan names it and the reader. As `folder_reader` in plan.rs. */
const FOLDER_READERS: Record<string, { format: string; reader: string }> = {
    csv: { format: 'csv', reader: "read_csv_auto('@file')" },
    tsv: { format: 'tsv', reader: "read_csv_auto('@file', delim='\t')" },
    json: { format: 'json', reader: "read_json_auto('@file', format='array')" },
    ndjson: { format: 'jsonl', reader: "read_json_auto('@file', format='newline_delimited')" },
    parquet: { format: 'parquet', reader: "read_parquet('@file')" },
};

/** The kind of file a path is, as `formatOfPath` tells it (the step's own choice of format wins); null when it cannot be told. */
export function folderFileKind(path: string, format: string): keyof typeof FOLDER_READERS | null {
    if (format !== 'auto') return format in FOLDER_READERS ? format : null;
    const extension = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();
    if (extension === 'csv' || extension === 'txt') return 'csv';
    if (extension === 'tsv') return 'tsv';
    if (extension === 'json') return 'json';
    if (extension === 'ndjson' || extension === 'jsonl') return 'ndjson';
    return extension === 'parquet' ? 'parquet' : null;
}

/** The Data Hub's formats Rust reads itself (`NATIVE_FORMATS` in plan.rs). */
const NATIVE_FORMATS = new Set(['xlsx', 'sqlite', 'arrow', 'npy']);

/** In a save step's name, the name of the file that arrived without its extension (`TRIGGER_FILE_NAME` in plan.rs). */
export const TRIGGER_FILE_NAME = '{file}';

/** In a save step's name, the number of the version of the dataset it saves, for a dataset read as its newest version (`VERSION_NUMBER` in plan.rs). */
export const VERSION_NUMBER = '{version}';

/** What a lowered step hands on: the plan step that holds its table, and what "Save files" names it by. */
interface Output {
    stepId: string;
    from: 'read' | 'sql';
    datasetName: string;
    versionNumber: number | null;
    stored: DatasetFile['stored'] | null;
    /** The version's number is the new version's when the plan runs for one: the saved name says `{version}`. */
    follows?: boolean;
    labels: string[];
}

class Stop extends Error {
    constructor(readonly blocked: Blocked) {
        super(blocked.reason);
    }
}

/** The steps in an order where each comes after those it depends on (data and "run after"), or null for a loop. */
export function stepOrder(nodes: LoweringNode[], edges: LoweringEdge[]): LoweringNode[] | null {
    const waiting = new Map(nodes.map((n) => [n.id, 0]));
    for (const e of edges) if (waiting.has(e.targetNodeId) && waiting.has(e.sourceNodeId)) waiting.set(e.targetNodeId, waiting.get(e.targetNodeId)! + 1);
    const order: LoweringNode[] = [];
    const ready = nodes.filter((n) => waiting.get(n.id) === 0);
    while (ready.length > 0) {
        const node = ready.shift()!;
        order.push(node);
        for (const e of edges) {
            if (e.sourceNodeId !== node.id || !waiting.has(e.targetNodeId)) continue;
            const left = waiting.get(e.targetNodeId)! - 1;
            waiting.set(e.targetNodeId, left);
            if (left === 0) ready.push(nodes.find((n) => n.id === e.targetNodeId)!);
        }
    }
    return order.length === nodes.length ? order : null;
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {});

/** The settings of "Save files" a native run writes the same way; anything else is written by the page. */
function saveSettingsProblem(config: Record<string, unknown>): string | null {
    if (config.onExisting === 'append') return 'It adds to a file that is there, which the page does.';
    if (config.csv && Object.keys(record(config.csv)).length > 0) return 'It writes CSV with its own settings, which the page does.';
    if (Array.isArray(config.partitionBy) && config.partitionBy.length > 0) return 'It writes the table in folders by value, which the page does.';
    if (config.fileNameFrom) return 'It writes a file for each value of a column, which the page does.';
    if (config.label) return 'It writes a sensitivity label into the files, which the page does.';
    if (config.maskFor) return 'It masks columns for a role, which the page does.';
    if (config.manifest) return 'It writes a list of the files for their recipients, which the page does.';
    return null;
}

/** Lowers a pipeline's steps to a plan: the steps Rust runs, or no steps and the first step that stops it. */
export async function lowerPipeline(input: LoweringInput, deps: LoweringDeps, now = Date.now()): Promise<NativePlan> {
    const plan: NativePlan = {
        format: 1,
        pipelineId: input.pipelineId,
        name: input.name,
        revisionId: input.revisionId,
        revisionNumber: input.revisionNumber,
        loweredAt: now,
        trigger: input.trigger ?? null,
        schedule: input.schedule ?? null,
        steps: [],
        blocked: null,
    };
    const stop = (node: LoweringNode, reason: string): never => {
        throw new Stop({ step: node.id, operation: node.operationId, reason });
    };
    try {
        if (input.parameterProblem) throw new Stop(input.parameterProblem);
        const order = stepOrder(input.nodes, input.edges);
        if (!order) {
            const first = input.nodes[0];
            throw new Stop({ step: first?.id ?? '', operation: first?.operationId ?? '', reason: 'Its steps wait on each other in a loop.' });
        }
        const outputs = new Map<string, Output>();
        const dataInto = (node: LoweringNode) => input.edges.filter((e) => e.kind === 'data' && e.targetNodeId === node.id);

        const read = async (node: LoweringNode, stepId: string, datasetId: unknown, policy: unknown): Promise<Output> => {
            if (typeof datasetId !== 'string' || !datasetId) return stop(node, 'It has no dataset to read.');
            const file = await deps.dataset(datasetId, policy);
            if ('error' in file) return stop(node, file.error);
            // A step that reads the newest version of the dataset the trigger watches (no version pinned) follows it: a run for a new version reads that version.
            const follows = input.watchedDataset === datasetId && record(policy).policy !== 'pinned';
            plan.steps.push({
                kind: 'read',
                id: stepId,
                title: `Read ${file.datasetName}`,
                file: file.file,
                format: file.format,
                reader: file.reader,
                ...(NATIVE_FORMATS.has(file.format) ? { timeZone: deps.timeZone } : {}),
                ...(follows ? { newestOf: datasetId, version: file.versionNumber, ...(file.stored.file !== file.file ? { stored: file.stored.file } : {}) } : {}),
            });
            return { stepId, from: 'read', datasetName: file.datasetName, versionNumber: file.versionNumber, stored: file.stored, ...(follows ? { follows: true } : {}), labels: file.label ? [file.label] : [] };
        };

        for (const node of order) {
            const config = record(node.config);
            if (node.breakpoint) stop(node, 'It stops the run for a look before it starts, which only the Studio can do.');
            if (node.onFailure) stop(node, 'It lets the run carry on when it fails, which only the Studio does.');
            const inputs = dataInto(node);

            if (node.operationId === 'dataHub.readDataset') {
                outputs.set(node.id, await read(node, node.id, config.datasetId, config.policy));
            } else if (node.operationId === 'files.readFromFolder') {
                // "Read File": a file of the project folder. With the "new file" trigger, the file that arrived (the trigger puts its path in a
                // parameter this step's path is bound to). The run makes no Data Hub dataset version; what it saves is named by the dataset's name.
                const arriving = input.fileParameter ? Object.entries(node.parameterBindings ?? {}).filter(([, name]) => name === input.fileParameter).map(([key]) => key) : [];
                if (arriving.some((key) => key !== 'path')) stop(node, 'A setting of it other than the file comes from the file that arrived, which only the Studio does.');
                const format = typeof config.format === 'string' ? config.format : 'auto';
                const fromArrival = arriving.length > 0;
                let step: PlanStep;
                let defaultName: string;
                if (fromArrival) {
                    if (!input.triggerFolder) return stop(node, 'It reads the file that arrived, and the trigger names no folder.');
                    const kind = format === 'auto' ? null : folderFileKind('', format);
                    if (format !== 'auto' && !kind) return stop(node, `It reads the file as ${format.toUpperCase()}, which a native run does not read.`);
                    // The kind of file comes with the file that arrives, unless the step says it.
                    step = { kind: 'read', id: node.id, title: 'Read the file that arrived', file: input.triggerFolder, format: kind ? FOLDER_READERS[kind].format : 'csv', reader: kind ? FOLDER_READERS[kind].reader : null, fromTrigger: true };
                    defaultName = TRIGGER_FILE_NAME;
                } else {
                    const parts = (typeof config.path === 'string' ? config.path : '').split(/[\\/]+/).filter(Boolean);
                    const fileName = parts.pop();
                    const folder = deps.folderPath(parts.join('/'));
                    if (!fileName) return stop(node, 'It has no file to read.');
                    if (!folder.ok) return stop(node, folder.message);
                    const kind = folderFileKind(fileName, format);
                    if (!kind) return stop(node, 'It cannot tell the kind of file from its name, and the step does not say.');
                    const path = [...folder.segments, fileName].join('/');
                    step = { kind: 'read', id: node.id, title: `Read ${path}`, file: path, format: FOLDER_READERS[kind].format, reader: FOLDER_READERS[kind].reader };
                    defaultName = fileName.replace(/\.[^.]+$/, '') || 'File';
                }
                plan.steps.push(step);
                const datasetName = await deps.outputName(node.id, config.output, defaultName);
                outputs.set(node.id, { stepId: node.id, from: 'read', datasetName, versionNumber: null, stored: null, labels: [] });
            } else if (node.operationId === 'dataHub.applyRecipe') {
                const primary = inputs.find((e) => e.targetPort === 'primary');
                const upstream = primary ? outputs.get(primary.sourceNodeId) : await read(node, `${node.id}-input`, config.datasetId, config.primary);
                if (!upstream) stop(node, 'The step it reads from was not lowered.');
                const recipeId = typeof config.recipeAssetId === 'string' ? config.recipeAssetId : '';
                const recipe = await deps.recipe(recipeId, config.parameterValues, viewOf(upstream!.stepId));
                if ('error' in recipe) return stop(node, recipe.error);
                plan.steps.push({ kind: 'sql', id: node.id, title: `Apply ${recipe.name}`, sql: recipe.sql });
                const datasetName = await deps.outputName(node.id, config.output, `${upstream!.datasetName} (transformed)`);
                outputs.set(node.id, { stepId: node.id, from: 'sql', datasetName, versionNumber: null, stored: null, labels: upstream!.labels });
            } else if (node.operationId === 'files.saveToFolder') {
                if (inputs.some((e) => e.targetPort !== 'data')) stop(node, 'It saves exported files, a model or metrics, which only the Studio does.');
                const edge = inputs.find((e) => e.targetPort === 'data');
                if (!edge) stop(node, 'Nothing is connected to save.');
                const upstream = outputs.get(edge!.sourceNodeId);
                if (!upstream) stop(node, 'The step it saves was not lowered.');
                const problem = saveSettingsProblem(config);
                if (problem) stop(node, problem);
                if (upstream!.labels.length > 0) stop(node, `The data carries the sensitivity label "${upstream!.labels[0]}", which the page writes beside the file.`);
                const folder = deps.folderPath(typeof config.folder === 'string' ? config.folder : '');
                if (!folder.ok) return stop(node, folder.message);
                if (folder.segments.length === 0) stop(node, 'Give a folder inside the project folder to save into.');
                const onExisting = config.onExisting ?? 'rename';
                if (onExisting !== 'rename' && onExisting !== 'replace' && onExisting !== 'fail') return stop(node, `It is set to "${String(onExisting)}" when the file is there, which a native run does not know.`);
                const dataFormat = config.dataFormat ?? 'original';
                const source = upstream!;
                // As the step names a dataset version's file: its name without the extension, and the version.
                const bare = source.datasetName.replace(/\.[a-z0-9]{1,8}$/i, '');
                const stem = deps.safeFileName(source.versionNumber === null ? bare : `${bare}-v${source.follows ? VERSION_NUMBER : source.versionNumber}`);
                let format: SaveFormat;
                let name: string;
                let copied: string | undefined;
                if (source.stored && (dataFormat === 'original' || (dataFormat === 'csv' && source.stored.format === 'csv'))) {
                    // Saved as it is stored: the same bytes.
                    format = 'copy';
                    name = `${stem}${source.stored.extension}`;
                    copied = source.stored.file;
                } else if (dataFormat === 'original') {
                    // A recipe's result is stored as Parquet.
                    format = 'parquet';
                    name = `${stem}.parquet`;
                } else if (dataFormat === 'csv' || dataFormat === 'ndjson') {
                    format = dataFormat;
                    name = `${stem}.${dataFormat}`;
                } else {
                    return stop(node, `It saves the table as ${String(dataFormat).toUpperCase()}, which the page writes.`);
                }
                const where = folder.segments.join('/');
                plan.steps.push({ kind: 'save', id: node.id, title: `Save ${name} to ${where}`, from: source.stepId, folder: where, name, format, onExisting, ...(copied ? { source: copied } : {}) });
            } else {
                stop(node, `${deps.operationLabel(node.operationId)} runs only in the Studio.`);
            }
        }
        if (!plan.steps.some((s) => s.kind === 'save')) {
            const last = order[order.length - 1];
            throw new Stop({ step: last?.id ?? '', operation: last?.operationId ?? '', reason: 'It saves no file: its result is a Data Hub dataset, which only the Studio writes.' });
        }
    } catch (error) {
        if (!(error instanceof Stop)) throw error;
        plan.steps = [];
        plan.blocked = error.blocked;
    }
    return plan;
}
