// Native plans of the project's pipelines (docs/mvs/decisions.md D-26). Each published pipeline is lowered
// (nativePlanLowering.ts) with the page's own dataset resolution, recipe compiler and file readers, and the plan is
// written by Rust into `.dlway/pipelines/<id>/native.json` (src-tauri/src/domain/pipelines). Lowered again when the
// pipeline is published, changed or run, and when the project's data changes, so the plan reads the dataset versions
// a run in the Studio would read; Rust writes the file only when the plan changed. A pipeline deleted, archived or
// never published has no plan.
import { invoke } from '@tauri-apps/api/core';
import { diskOriginSettled } from '../platform/fs/handles';
import { currentFolder, onFolderChange } from './project';
import { lowerPipeline, type Blocked, type DatasetFile, type LoweringDeps, type NativePlan } from './nativePlanLowering';
import { scheduleOf } from './nativeSchedule';

/** What the last lowering of each pipeline gave, for diagnostics (and the real-window checks). */
interface Lowered {
    at: number;
    name: string;
    steps: number;
    blocked: Blocked | null;
    written: boolean;
    error?: string;
}

const NATIVE_FORMATS = new Set(['xlsx', 'sqlite', 'arrow', 'npy']);

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {});

/** A path inside the project folder as relative to it ("/"-separated), so the plan holds when the folder moves. */
function inFolder(path: string, folder: string): string {
    const slashed = (s: string) => s.replace(/\\/g, '/');
    const base = `${slashed(folder).replace(/\/+$/, '')}/`;
    const full = slashed(path);
    return full.toLowerCase().startsWith(base.toLowerCase()) ? full.slice(base.length) : path;
}

async function loweringDeps(projectId: string, definitionId: string, folder: string): Promise<LoweringDeps> {
    const [
        { resolveDatasetVersion },
        { useDatasetStore },
        { ensureDatasetStoreLoaded },
        { getBlobByHash },
        { getFormat },
        { isPartitionManifestAsset },
        { effectiveLabelOf },
        { getAsset, getProjectAssets },
        { getRecipe },
        { resolvePipeline },
        { compileSteps },
        { getTransform },
        { parseFolderPath, safeFileName },
        { operationLabel },
    ] = await Promise.all([
        import('@/lib/pipelines/assets/resolveDatasetVersion'),
        import('@/lib/dataHub/store/datasetStore'),
        import('@/lib/pipelines/assets/ensureDatasetStoreLoaded'),
        import('@/lib/dataHub/storage/opfs'),
        import('@/lib/dataHub/formats/registry'),
        import('@/lib/dataHub/partitions/manifest'),
        import('@/lib/governance/assets'),
        import('@/lib/project-store'),
        import('@/lib/dataHub/transform/recipeStore'),
        import('@/lib/dataHub/transform/parameters'),
        import('@/lib/dataHub/transform/compileSql'),
        import('@/lib/ml/preprocessing/registry'),
        import('@/lib/pipelines/portability/folderPath'),
        import('@/lib/pipelines/operations/operationInfo'),
        // The registries a run fills before it reads: the file formats and the recipe steps.
        import('@/lib/dataHub/formats'),
        import('@/lib/ml/preprocessing/transforms/index'),
    ]);
    await ensureDatasetStoreLoaded(projectId);

    /** A stored file's path on the disk, inside the project folder when it is in its store; or why there is none. */
    const pathOf = async (hash: string, datasetName: string): Promise<{ path: string } | { error: string }> => {
        const blob = await getBlobByHash(projectId, hash);
        if (!blob) return { error: `The file of the dataset ${datasetName} is missing from the project's store.` };
        const origin = await diskOriginSettled(blob);
        return origin ? { path: inFolder(origin.path, folder) } : { error: `The file of the dataset ${datasetName} is not on the disk.` };
    };

    return {
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        safeFileName: (name) => safeFileName(name),
        folderPath: (folderText) => parseFolderPath(folderText),
        operationLabel: (operationId) => operationLabel(operationId),

        async dataset(datasetId, policy): Promise<DatasetFile | { error: string }> {
            const resolved = await resolveDatasetVersion(projectId, datasetId, (policy ?? { policy: 'latestReady' }) as Parameters<typeof resolveDatasetVersion>[2]);
            if (!resolved.ok) return { error: resolved.message };
            const { version } = resolved;
            const datasetName = getAsset(datasetId, projectId)?.name ?? 'dataset';
            const asset = version.primaryAssetPath ? await useDatasetStore.getState().getAsset(version.treeId, version.primaryAssetPath) : undefined;
            if (!asset) return { error: `The dataset ${datasetName} has no file.` };
            if (isPartitionManifestAsset(asset)) return { error: `The dataset ${datasetName} is kept in partitions, which a native run does not read yet.` };
            if (asset.remote) return { error: `The dataset ${datasetName} is read in place from a remote source, which only the Studio does.` };
            // As a run reads it (registerDatasetVersionTable.ts): its Parquet copy when it has one, else its file.
            const readRef = asset.parquet ?? asset.blob;
            const storedRef = asset.blob ?? asset.parquet;
            if (!readRef || !storedRef) return { error: `The dataset ${datasetName} has no stored file.` };
            const format = asset.parquet ? 'parquet' : asset.formatId;
            const reader = getFormat(format)?.duckdbReader?.('@file') ?? null;
            if (!reader && !NATIVE_FORMATS.has(format)) return { error: `The dataset ${datasetName} is a ${format} file, which a native run cannot read yet.` };
            const [file, stored] = await Promise.all([pathOf(readRef.hash, datasetName), pathOf(storedRef.hash, datasetName)]);
            if ('error' in file) return file;
            if ('error' in stored) return stored;
            return {
                datasetName,
                versionNumber: version.versionNumber,
                file: file.path,
                format,
                reader,
                stored: { file: stored.path, format: asset.formatId, extension: /\.[a-z0-9]{1,8}$/i.exec(asset.name)?.[0] ?? (asset.formatId === 'csv' ? '.csv' : '') },
                label: effectiveLabelOf(projectId, datasetId) ?? null,
            };
        },

        async recipe(recipeAssetId, parameterValues, baseView) {
            const recipe = await getRecipe(recipeAssetId);
            if (!recipe) return { error: `The recipe ${recipeAssetId} was not found.` };
            const name = getAsset(recipeAssetId, projectId)?.name ?? 'the recipe';
            const resolved = resolvePipeline(recipe.pipeline, parameterValues as Parameters<typeof resolvePipeline>[1]);
            if (resolved.issues.length > 0) return { error: resolved.issues[0].message };
            const steps = resolved.pipeline.steps;
            const stepName = (id: string) => {
                const step = steps.find((s) => s.id === id);
                return step?.label ?? getTransform(step?.transformId ?? '')?.name ?? step?.transformId ?? id;
            };
            const joining = steps.find((s) => s.enabled && getTransform(s.transformId)?.multiInput);
            if (joining) return { error: `The recipe "${name}" combines another dataset in its step "${stepName(joining.id)}", which a native run does not do yet.` };
            const compiled = compileSteps(steps, baseView);
            if (compiled.blockedAtStepId) return { error: `The step "${stepName(compiled.blockedAtStepId)}" of the recipe "${name}" has no SQL form; the page runs it.` };
            return { name, sql: compiled.sql ?? `SELECT * FROM ${baseView}` };
        },

        async outputName(nodeId, policy, defaultName) {
            const output = record(policy);
            if (output.mode === 'existing' && typeof output.datasetId === 'string') return getAsset(output.datasetId, projectId)?.name ?? defaultName;
            const own = getProjectAssets(projectId).find((a) => {
                const tag = record(record(a.metadata).pipelineOutput);
                return a.type === 'dataSource' && tag.definitionId === definitionId && tag.nodeId === nodeId;
            });
            if (own) return own.name;
            return (output.mode === 'dedicated' && typeof output.name === 'string' && output.name) || defaultName;
        },
    };
}

/** The trigger each plan was lowered with: a schedule that moved since (a run, a skipped time) is lowered again, so
 *  the plan's times start at the next one and the native clock never runs a time the Studio ran. */
const loweredTriggers = new Map<string, string>();
let lowerAgain: ((definitionId: string) => void) | null = null;

/** After a scheduler pass, with the project's pipelines: lowers again those whose trigger moved. */
export function noteTriggers(definitions: readonly { id: string; trigger?: unknown }[]): void {
    if (!lowerAgain) return;
    for (const d of definitions) {
        const before = loweredTriggers.get(d.id);
        if (before !== undefined && before !== JSON.stringify(d.trigger ?? null)) lowerAgain(d.id);
    }
}

/** Lowers one pipeline and writes its plan, or removes the plan of one that has none to run. */
async function refreshPipeline(projectId: string, folder: string, definitionId: string): Promise<Lowered | null> {
    const { getDefinition, getRevision } = await import('@/lib/pipelines/definitions/revisionStore');
    const definition = await getDefinition(definitionId);
    const revision = definition?.publishedRevisionId ? await getRevision(definition.publishedRevisionId) : undefined;
    if (!definition || definition.projectId !== projectId || definition.archived || !revision) {
        loweredTriggers.delete(definitionId);
        await invoke('pipelines_plan_remove', { root: folder, pipelineId: definitionId });
        return null;
    }
    const { resolveRunParameters } = await import('@/lib/pipelines/parameters');
    // As a scheduled run starts it: the parameters' defaults and its trigger's values. A file-arrival trigger gives the file's path to its text parameter
    // (the plan runs for each file that arrives, so here the parameter holds the folder, which the lowering does not read).
    const trigger = record(definition.trigger);
    const arrival = trigger.kind === 'fileArrival' && trigger.enabled === true && typeof trigger.fileParameter === 'string' && trigger.fileParameter && typeof trigger.folder === 'string' ? { parameter: trigger.fileParameter, folder: trigger.folder } : null;
    const triggerValues = { ...(trigger.parameterValues as Record<string, unknown> | undefined), ...(arrival ? { [arrival.parameter]: arrival.folder } : {}) };
    // A "new version" trigger that is on: the steps that read that dataset's newest version follow it (a run without the Studio for a version it never lowered).
    const watchedDataset = trigger.kind === 'datasetVersion' && trigger.enabled === true && typeof trigger.datasetId === 'string' && trigger.datasetId ? trigger.datasetId : undefined;
    const bound = resolveRunParameters(revision, triggerValues);
    const declared = new Set((revision.parameterSchema ?? []).map((p) => p.name));
    const fromVariable = revision.nodes.find((n) => Object.values(n.parameterBindings ?? {}).some((name) => !declared.has(name)));
    const parameterProblem: Blocked | undefined = !bound.ok
        ? { step: '', operation: '', reason: bound.issues[0] ?? 'Its parameters do not resolve.' }
        : fromVariable
          ? { step: fromVariable.id, operation: fromVariable.operationId, reason: 'A setting of it comes from a variable set while the pipeline runs, which only the Studio does.' }
          : undefined;
    const plan: NativePlan = await lowerPipeline(
        {
            pipelineId: definition.id,
            name: definition.name,
            revisionId: revision.id,
            revisionNumber: revision.revisionNumber,
            trigger: definition.trigger ?? null,
            schedule: scheduleOf(definition.trigger),
            ...(arrival ? { fileParameter: arrival.parameter, triggerFolder: arrival.folder } : {}),
            ...(watchedDataset ? { watchedDataset } : {}),
            nodes: bound.ok ? bound.nodes : revision.nodes,
            edges: revision.edges,
            parameterProblem,
        },
        await loweringDeps(projectId, definition.id, folder),
    );
    const written = await invoke<boolean>('pipelines_plan_save', { root: folder, plan });
    loweredTriggers.set(definitionId, JSON.stringify(definition.trigger ?? null));
    return { at: plan.loweredAt, name: plan.name, steps: plan.steps.length, blocked: plan.blocked, written };
}

/** Keeps the plans of the open project's pipelines current. Returns a function that stops it. */
export async function startNativePlans(): Promise<() => void> {
    const { getActiveProjectId, subscribeProject } = await import('@/lib/project-store');
    const { listDefinitionsByProject } = await import('@/lib/pipelines/definitions/revisionStore');
    const { subscribePipelineEvents } = await import('@/lib/pipelines/events');
    const diagnostics = ((window as unknown as { __dlwayNativePlans?: Record<string, Lowered> }).__dlwayNativePlans ??= {});
    let stopped = false;
    let all = false;
    const some = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running: Promise<void> = Promise.resolve();

    const pass = async () => {
        const folder = currentFolder();
        const projectId = getActiveProjectId();
        const ids = new Set(some);
        const everything = all;
        some.clear();
        all = false;
        if (!folder || !projectId || stopped) return;
        if (everything) {
            const definitions = await listDefinitionsByProject(projectId);
            for (const d of definitions) ids.add(d.id);
            // Plans of pipelines this project no longer has.
            const plans = await invoke<NativePlan[]>('pipelines_plans', { root: folder }).catch(() => [] as NativePlan[]);
            for (const p of plans) if (!definitions.some((d) => d.id === p.pipelineId)) ids.add(p.pipelineId);
        }
        for (const id of ids) {
            try {
                const lowered = await refreshPipeline(projectId, folder, id);
                if (lowered) diagnostics[id] = lowered;
                else delete diagnostics[id];
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                diagnostics[id] = { at: Date.now(), name: diagnostics[id]?.name ?? id, steps: 0, blocked: null, written: false, error: message };
                console.warn(`[DLWAY] the native plan of pipeline ${id} was not written: ${message}`);
            }
        }
    };

    /** Lowers again shortly: one pipeline, or all of them. Changes in a burst (an import, a run) make one pass. */
    const soon = (definitionId?: string, wait = 1_500) => {
        if (stopped) return;
        if (definitionId) some.add(definitionId);
        else all = true;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            timer = null;
            running = running.then(pass, pass);
        }, wait);
    };

    const offPipelines = subscribePipelineEvents((event) => {
        if (event.projectId === getActiveProjectId()) soon(event.definitionId);
    });
    lowerAgain = (definitionId) => soon(definitionId);
    // A new dataset version, a recipe changed: what the plans read may have changed.
    const offProject = subscribeProject(() => soon(undefined, 4_000));
    const offFolder = onFolderChange(() => soon());
    // The first pass waits until the project's records have loaded.
    soon(undefined, 5_000);
    return () => {
        stopped = true;
        lowerAgain = null;
        if (timer) clearTimeout(timer);
        offPipelines();
        offProject();
        offFolder();
    };
}
