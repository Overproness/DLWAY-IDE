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
    /** A keyboard shortcut pressed inside the frame that belongs to the IDE. */
    forwardKey(init: KeyboardEventInit): void;
    /** Something needs Python and the project has none: show the Python view's setup form. */
    requestPython(): void;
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
    /** "Open in Data Hub" on files in the IDE: show the Data Hub and import them. */
    importFiles(paths: string[]): Promise<void>;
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
