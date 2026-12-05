// The DLWAY Studio as tools for the IDE's agent (docs/native-port/14 step 4, docs/mvs/modules/20-ai.md §2-3): the web
// Studio Agent's capabilities, run in the Studio frame on the open project (`studio/desktop/host/agentCapabilities.ts`),
// plus two that only the desktop has: opening a module and training on this computer's GPU. One chat goes from "what
// data does this project have" to "train it on the GPU". Tools that change the project ask first, in the same dialog
// the IDE's other tools use (unless the chat is in a mode that accepts everything).
import { invoke } from '@tauri-apps/api/core';
import type { ToolDef, ToolInputSchema, ToolResult } from '../../tool_registry';
import type { AgentCapabilityInfo, AgentCapabilityResult, StudioFrameApi, StudioViewName } from '../../studio/desktop/bridge';
import { STUDIO_VIEW_TITLES, isStudioViewName } from '../../studio/desktop/bridge';
import { useStore } from '../../store';
import { shouldAutoAcceptEverything } from '../../lib/agentAutonomy';
import { openStudioModule } from './studioViews';
import { mergeToolSchema, type JsonSchemaObject } from '../../domain/agent/toolSchemaMerge';
import { inventoryAssets, inventoryText, profileInput } from './agentToolText';

interface Spec {
    name: string;
    capability: string;
    /** Until the Studio has said its own schema (the frame loads a little after the IDE). */
    fallback: ToolInputSchema;
    /** Changes the project: asks first. */
    changes: boolean;
}

const str = (description: string) => ({ type: 'string', description });
const object = (properties: ToolInputSchema['properties'], required: string[] = []): ToolInputSchema => ({ type: 'object', properties, required });

const SPECS: Spec[] = [
    { name: 'dlway_inventory', capability: 'project.inventory', changes: false, fallback: object({ module: str('Only assets of this module (dataHub, prepFlow, modelBuilder, pipelines, visuals, …).') }) },
    { name: 'dlway_inspect_asset', capability: 'project.inspectAsset', changes: false, fallback: object({ assetId: str('An asset id from dlway_inventory.') }, ['assetId']) },
    { name: 'dlway_profile_dataset', capability: 'data.profile', changes: false, fallback: object({ datasetId: str('A dataset asset id, or its name.'), versionId: str('A version; the latest ready one when left out.') }, ['datasetId']) },
    { name: 'dlway_describe_design', capability: 'builder.describe', changes: false, fallback: object({ assetId: str('A Model Builder design; the open one when left out.') }) },
    { name: 'dlway_explain_design', capability: 'builder.explain', changes: false, fallback: object({ question: str('The question, naming layers by their canvas names.'), assetId: str('A design; the open one when left out.') }, ['question']) },
    { name: 'dlway_edit_design', capability: 'builder.edit', changes: true, fallback: object({ assetId: str('A design; the open one when left out.'), commands: { type: 'array', description: 'Up to eight edits (add, block, remove, set, connect, disconnect, rename, training).', items: { type: 'object' } } }, ['commands']) },
    { name: 'dlway_save_prepflow', capability: 'prepflow.save', changes: true, fallback: object({ name: str('Name of the flow.'), datasetId: str('The dataset it starts from.'), steps: { type: 'array', items: { type: 'object' } }, targetColumns: { type: 'array', items: { type: 'string' } } }, ['name', 'datasetId', 'steps']) },
    { name: 'dlway_list_pipelines', capability: 'pipelines.list', changes: false, fallback: object({}) },
    { name: 'dlway_inspect_pipeline', capability: 'pipelines.inspect', changes: false, fallback: object({ definitionId: str('A pipeline id from dlway_list_pipelines.') }, ['definitionId']) },
    { name: 'dlway_run_pipeline', capability: 'pipelines.execute', changes: true, fallback: object({ definitionId: str('The pipeline.'), expectedContentHash: str('From dlway_inspect_pipeline.'), expectedScopeHash: str('From dlway_inspect_pipeline.'), destinations: { type: 'array', items: { type: 'string' } } }, ['definitionId', 'expectedContentHash', 'expectedScopeHash']) },
    { name: 'dlway_read_dashboard', capability: 'dashboard.read', changes: false, fallback: object({}) },
    { name: 'dlway_configure_dashboard', capability: 'dashboard.configure', changes: true, fallback: object({ expectedDocumentHash: str('From dlway_read_dashboard.'), pageId: str('The page for page filters.') }, ['expectedDocumentHash']) },
];

let described: Map<string, AgentCapabilityInfo> | null = null;

function frameApi(): StudioFrameApi | undefined {
    const frame = document.querySelector<HTMLIFrameElement>('iframe[title="DLWAY Studio"]');
    try {
        return frame?.contentWindow?.__dlwayStudio;
    } catch {
        return undefined;
    }
}

/** The Studio frame, working on the open project (it is loaded a little after the IDE; until a module is opened it
 *  only holds code, so a tool wakes it without showing it). */
async function studio(): Promise<StudioFrameApi> {
    for (let i = 0; i < 150; i++) {
        const api = frameApi();
        if (api?.runAgentCapability) {
            api.activate();
            return api;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('The DLWAY Studio did not load.');
}

/** Asks the Studio for its tools' own descriptions and schemas, once it has loaded. */
export async function loadStudioToolSchemas(): Promise<boolean> {
    const api = frameApi();
    if (!api?.agentCapabilities) return false;
    const list = await api.agentCapabilities();
    described = new Map(list.map((c) => [c.id, c]));
    return true;
}

let priming = false;
function primeSchemas(): void {
    if (priming || described) return;
    priming = true;
    let tries = 0;
    const attempt = () => {
        tries += 1;
        void loadStudioToolSchemas()
            .catch(() => false)
            .then((done) => {
                if (!done && tries < 60) setTimeout(attempt, 3000);
            });
    };
    attempt();
}

/** The Studio's own schema (exact), with this side's descriptions where it has none. */
function schemaFor(spec: Spec): ToolInputSchema {
    const info = described?.get(spec.capability);
    return info ? (mergeToolSchema(info.inputSchema, spec.fallback as unknown as JsonSchemaObject) as unknown as ToolInputSchema) : spec.fallback;
}

let requests = 0;

/** The IDE's tool-permission dialog for a tool that runs in the window. */
export function askToRun(tool: string, args: unknown, level: 'caution' | 'dangerous' = 'caution'): Promise<boolean> {
    const state = useStore.getState();
    if (shouldAutoAcceptEverything(state.agentMode)) return Promise.resolve(true);
    const id = `window-${Date.now()}-${++requests}`;
    state.setPendingToolPermission({ id, tool, args, level });
    return new Promise((resolve) => {
        const stop = useStore.subscribe((next) => {
            if (next.lastToolPermissionAnswer?.id === id) {
                stop();
                resolve(next.lastToolPermissionAnswer.approved);
            } else if (next.pendingToolPermission?.id !== id) {
                // Replaced by another request without an answer: not run.
                stop();
                resolve(false);
            }
        });
    });
}

const fail = (error: string): ToolResult => ({ success: false, data: null, error });

function present(result: AgentCapabilityResult): string {
    const assets = inventoryAssets(result.outputs);
    const outputs = assets ? inventoryText(assets) : JSON.stringify(result.outputs);
    const text = [result.summary, outputs.length > 24_000 ? `${outputs.slice(0, 24_000)}… (cut)` : outputs];
    if (result.artifacts.length) text.push(`Opened or changed: ${result.artifacts.map((a) => `${a.label} (${a.module})`).join(', ')}`);
    return text.join('\n');
}

function capabilityTool(spec: Spec): ToolDef {
    return {
        name: spec.name,
        get description() {
            const info = described?.get(spec.capability);
            const base = info?.description ?? `DLWAY Studio capability ${spec.capability}.`;
            return `DLWAY Studio: ${base}${spec.changes ? ' Changes the project (asks the person first).' : ''}`;
        },
        get inputSchema() {
            return schemaFor(spec);
        },
        isReadOnly: !spec.changes,
        execute: async (input) => {
            try {
                const api = await studio();
                if (spec.changes && !(await askToRun(spec.name, input))) return fail('The person declined this change.');
                let given: Record<string, unknown> = input ?? {};
                if (spec.capability === 'data.profile' && (typeof given.datasetId === 'string' || given.versionId !== undefined)) {
                    const listed = inventoryAssets((await api.runAgentCapability('project.inventory', { module: 'dataHub' })).outputs);
                    if (listed) given = profileInput(given, listed);
                }
                return { success: true, data: present(await api.runAgentCapability(spec.capability, given)) };
            } catch (error) {
                return fail(error instanceof Error ? error.message : String(error));
            }
        },
    };
}

const VIEWS = Object.keys(STUDIO_VIEW_TITLES) as StudioViewName[];

const openTool: ToolDef = {
    name: 'dlway_open',
    description: `DLWAY Studio: show one of the Studio's modules to the person (${VIEWS.map((v) => `${v} = ${STUDIO_VIEW_TITLES[v]}`).join(', ')}).`,
    inputSchema: object({ module: { type: 'string', enum: VIEWS, description: 'The module.' } }, ['module']),
    isReadOnly: true,
    execute: async (input) => {
        if (!isStudioViewName(input?.module)) return fail(`module must be one of ${VIEWS.join(', ')}.`);
        openStudioModule(input.module);
        return { success: true, data: `${STUDIO_VIEW_TITLES[input.module as StudioViewName]} is open.` };
    },
};

interface StartedRun {
    run: { runId: string; designSlug: string };
    pid: number;
    device: string;
    command: string;
}

const trainTool: ToolDef = {
    name: 'dlway_train_gpu',
    description:
        "DLWAY Studio: train a Model Builder design with PyTorch on this computer, on the GPU when there is one, in a new run under dlway/runs/. The design must have been trained or exported once from Model Builder (its runner is in the project). Runs in the background; dlway_inventory or `dlway runs <folder>` in a terminal shows how it went. Asks the person first.",
    inputSchema: object({
        design: str("The design's name (slug) or id; the project's first design when left out."),
        device: { type: 'string', enum: ['auto', 'cuda', 'cpu'], description: 'auto (the default): the GPU when PyTorch can use it.' },
    }),
    isReadOnly: false,
    execute: async (input, ctx) => {
        const root = ctx.activeRoot;
        if (!root) return fail('Open a folder first.');
        try {
            const text = await invoke<string>('read_file', { path: `${root.replace(/[\\/]+$/, '')}/dlway.json` }).catch(() => null);
            if (!text) return fail('This folder is not a DLWAY project with a design to train: train or export the design once from Model Builder.');
            const designs = ((JSON.parse(text) as { designs?: { id: string; slug: string }[] }).designs ?? []);
            const wanted = typeof input?.design === 'string' && input.design.trim() ? input.design.trim() : null;
            const design = wanted ? designs.find((d) => d.slug === wanted || d.id === wanted) : designs[0];
            if (!design) return fail(wanted ? `No design "${wanted}". The project has: ${designs.map((d) => d.slug).join(', ') || 'none'}.` : 'The project has no design to train.');
            const device = input?.device === 'cuda' || input?.device === 'cpu' ? input.device : 'auto';
            if (!(await askToRun('dlway_train_gpu', { design: design.slug, device }))) return fail('The person declined the training run.');
            const started = await invoke<StartedRun>('portable_run_start', { path: root, designId: design.id, runId: null, device, resume: false, python: null });
            return { success: true, data: `Started run ${started.run.runId} of ${design.slug} on ${started.device} (process ${started.pid}). Command: ${started.command}` };
        } catch (error) {
            return fail(error instanceof Error ? error.message : String(error));
        }
    },
};

export const STUDIO_AGENT_TOOLS: ToolDef[] = [...SPECS.map(capabilityTool), openTool, trainTool];

// The schemas are asked for as soon as the agent's tools are loaded, and again until the Studio frame answers (it is
// created a moment after the IDE starts). Until then the tools carry a shorter schema of their own.
if (typeof window !== 'undefined') primeSchemas();

/** For the agent's system prompt when a folder is open: what a DLWAY project is and what this computer has. */
export async function dlwayProjectSection(root: string): Promise<string> {
    if (!root) return '';
    const lines = [
        '## DLWAY project',
        'The open folder is also a DLWAY Studio project: its datasets, PrepFlow flows, Model Builder designs, pipelines and dashboards are kept in `.dlway/` (do not edit it by hand), and designs exported for training are in `dlway/` with `dlway.json`.',
        'Use the dlway_* tools for the Studio: dlway_inventory first to find asset ids, dlway_profile_dataset for a dataset, dlway_describe_design before dlway_edit_design, dlway_train_gpu to train on this computer. The person sees changes in the Studio module (dlway_open).',
    ];
    try {
        const { usePythonStore } = await import('../python/pythonStore');
        const { current, gpu } = usePythonStore.getState();
        lines.push(current ? `Python for this project: ${current.name} (${current.version}), ${current.python}.` : 'No Python environment is chosen for this project.');
        if (gpu) lines.push(`GPU: ${gpu.name}${gpu.cuda ? `, CUDA ${gpu.cuda}` : ''}.`);
    } catch {
        /* Python state unavailable */
    }
    return lines.join('\n');
}
