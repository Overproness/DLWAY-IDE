// The contract between the IDE window and the Studio frame (same origin, so plain function calls).
// The IDE puts `__dlwayDesktop` on its own window; the frame puts `__dlwayStudio` on its window.
// Opened on its own in a browser (studio.html), both are absent and the Studio uses fallbacks.

export type StudioViewName =
    | 'data'
    | 'connections'
    | 'prepflow'
    | 'model'
    | 'experiments'
    | 'pipelines'
    | 'research'
    | 'dashboard'
    | 'deploy'
    | 'finetune';

export type ThemeKind = 'dark' | 'light';

export interface IdeBridge {
    getWorkspaceRoot(): string | null;
    getThemeKind(): ThemeKind;
    getView(): StudioViewName;
    /** A Studio tab is open. The IDE also loads the frame ahead of that, to have it ready. */
    isStudioOpen(): boolean;
    /** Absolute path, or relative to the workspace root. */
    openFile(path: string): void;
    /** Write text files under the workspace root (relative paths). */
    writeFiles(files: Record<string, string>, deletions: string[]): Promise<void>;
    /** Opens the IDE's settings, at an item when given (e.g. `models` for AI providers and keys). */
    openSettings(item?: string): void;
    /** The AI the IDE is set up with, which the Studio's AI actions use too (docs/native-port/14 step 1). */
    aiChoice(): Promise<IdeAiChoice>;
    /** The Studio asked to show another module. */
    openView(view: StudioViewName): void;
    /** The Studio has no folder to work in: the IDE's own "Open Folder…" (a dialog, then the Studio binds the folder). */
    openFolder(): void;
    /** A keyboard shortcut pressed inside the frame that belongs to the IDE. */
    forwardKey(init: KeyboardEventInit): void;
    /** Something needs Python and the project has none: show the Python view's setup form. */
    requestPython(): void;
    /** Starts the IDE's debugger on a Python program of the project (relative path), in its environment. True when it started. */
    debugPython(program: string, args: string[], label: string): Promise<boolean>;
    /** A debug session is running in the IDE. */
    isDebugging(): boolean;
}

export interface StudioFrameApi {
    navigate(view: StudioViewName): void;
    /** A module was opened: a frame that was only loaded ahead of time starts working on the project now. */
    activate(): void;
    setWorkspaceRoot(root: string | null): void;
    setThemeKind(kind: ThemeKind): void;
    /** The project's Python environment was chosen or changed. */
    pythonChanged(): void;
    /** The IDE's AI provider, model or keys changed. */
    aiChanged(): void;
    /** "Open in Data Hub" on files in the IDE: show the Data Hub and import them; with `then`, open that module on the
     *  imported dataset once it is in the project ("Prepare with PrepFlow", "Open in Model Builder", "Open in Dashboard"). */
    importFiles(paths: string[], then?: StudioViewName): Promise<void>;
    /** The Studio's jobs that are queued or running, for the IDE's Jobs panel (docs/native-port/16 step 2). */
    jobs(): Promise<StudioJobSummary[]>;
    cancelJob(id: string): Promise<void>;
    /** The last training run as the run console holds it, for the training benchmark (scripts/bench/train-engines.mjs). */
    lastRun(): Promise<StudioRunSummary>;
    /** The Studio capabilities the IDE's agent can call, with their input schemas (docs/native-port/14 step 4). */
    agentCapabilities(): Promise<AgentCapabilityInfo[]>;
    /** Runs one of them on the open project. */
    runAgentCapability(id: string, input: unknown): Promise<AgentCapabilityResult>;
}

/** A Studio capability as the IDE's agent sees it (`host/agentCapabilities.ts`). */
export interface AgentCapabilityInfo {
    id: string;
    title: string;
    description: string;
    effects: 'read' | 'artifact' | 'execution' | 'external' | 'code';
    /** JSON Schema of the input. */
    inputSchema: Record<string, unknown>;
    /** Why it cannot run now (an AI switch is off), or null. */
    unavailable: string | null;
}

export interface AgentCapabilityResult {
    summary: string;
    outputs: Record<string, unknown>;
    artifacts: { label: string; module: string; assetId?: string; path?: string }[];
}

export interface StudioRunSummary {
    /** Advances with each run. */
    runId: number;
    running: boolean;
    runner: 'tfjs' | 'python' | null;
    command: string | null;
    startedAt: number | null;
    finishedAt: number | null;
    epochs: { epoch: number; totalEpochs?: number; loss?: number; valLoss?: number; accuracy?: number; valAccuracy?: number; at?: number }[];
    /** What the run ran on (backend, engine, the portable run's id). */
    runInfo: Record<string, unknown> | null;
    /** The console's last lines, for an error. */
    tail: string[];
}

export interface StudioJobSummary {
    id: string;
    title: string;
    state: 'queued' | 'running';
    /** 0–100, or null when the job cannot say. */
    percent: number | null;
    stage: string | null;
}

/** The IDE's AI set-up, as the Studio needs it. Keys are never part of it: they stay in the system keychain. */
export interface IdeAiChoice {
    /** The Ollama server, e.g. http://localhost:11434. */
    ollamaUrl: string;
    /** The model the IDE's agent uses ('' when none is chosen). */
    model: string;
    /** The provider of that model, lower case ('ollama', 'anthropic', 'openai', 'google', …). */
    provider: string;
    /** Models the IDE found on Ollama. */
    ollamaModels: string[];
    /** Providers with a key saved in Settings (key names: 'anthropic', 'openai', 'google', 'deepseek', …). */
    keys: string[];
    /** Address overrides saved in Settings (`anthropic_base_url`, …). */
    baseUrls: Record<string, string>;
}

export const STUDIO_VIEW_TITLES: Record<StudioViewName, string> = {
    data: 'Data Hub',
    connections: 'Connections',
    prepflow: 'PrepFlow',
    model: 'Model Builder',
    experiments: 'Experiments',
    pipelines: 'Pipelines',
    research: 'Research',
    dashboard: 'Dashboard',
    deploy: 'Deployment',
    finetune: 'Fine-Tune',
};

export function isStudioViewName(value: unknown): value is StudioViewName {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(STUDIO_VIEW_TITLES, value);
}

declare global {
    interface Window {
        __dlwayDesktop?: IdeBridge;
        __dlwayStudio?: StudioFrameApi;
    }
}

/** The IDE that hosts this frame, or null when the page is opened on its own. */
export function hostIde(): IdeBridge | null {
    try {
        return window.parent !== window ? (window.parent.__dlwayDesktop ?? null) : null;
    } catch {
        return null;
    }
}
