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
    openSettings(): void;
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
