// What the Studio frame may ask of the IDE (src/studio/desktop/bridge.ts is the contract), and what
// the IDE tells the frame when the workspace or theme changes.
import { invoke } from '../../tauri_bridge';
import { Channel, invoke as tauriInvoke } from '@tauri-apps/api/core';
import { trustAware } from '../../infrastructure/workspace/trust';
import { listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import { useStore } from '../../store';
import { openFile } from '../editor/openFile';
import type { IdeBridge, StudioFrameApi, ThemeKind, StudioViewName } from '../../studio/desktop/bridge';
import { openStudioModule } from './studioViews';
import { usePythonStore } from '../python/pythonStore';
import { openPythonView } from '../python/runFile';
import { currentAiChoice, watchAiChoice } from './aiChoice';

const isAbsolute = (path: string) => /^([a-zA-Z]:[\\/]|\/|\\\\)/.test(path);

/** A path under the workspace root; refuses ones that would leave it. */
export function workspacePath(root: string, relative: string): string {
    const parts = relative.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.');
    if (isAbsolute(relative) || parts.includes('..')) throw new Error(`Not a path inside the project: ${relative}`);
    return `${root.replace(/[\\/]+$/, '')}/${parts.join('/')}`;
}

export function themeKind(): ThemeKind {
    const background = getComputedStyle(document.documentElement).getPropertyValue('--vscode-editor-background').trim();
    const hex = background.match(/^#([0-9a-f]{6})/i)?.[1];
    if (!hex) return 'dark';
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? 'light' : 'dark';
}

function activeView(): StudioViewName {
    const { tabs, activeTabId } = useStore.getState();
    return tabs.find((t) => t.id === activeTabId)?.studioView ?? 'data';
}

export const ideBridge: IdeBridge = {
    getWorkspaceRoot: () => useStore.getState().activeRoot || null,
    getThemeKind: themeKind,
    getView: activeView,
    isStudioOpen: () => useStore.getState().tabs.some((t) => t.type === 'studio'),
    openFile: (path) => {
        const root = useStore.getState().activeRoot;
        if (!root && !isAbsolute(path)) return;
        void openFile(isAbsolute(path) ? path : workspacePath(root as string, path)).catch((error) => console.error('[studio] open', error));
    },
    writeFiles: async (files, deletions) => {
        const root = useStore.getState().activeRoot;
        if (!root) throw new Error('Open a folder first.');
        for (const [relative, content] of Object.entries(files)) {
            await invoke('write_file_content', { path: workspacePath(root, relative), content });
        }
        for (const relative of deletions) await invoke('delete_path', { path: workspacePath(root, relative) });
        await useStore.getState().refreshFileTree();
    },
    openSettings: (item) => {
        if (item) {
            try { localStorage.setItem('settings.item', item); } catch { /* storage unavailable */ }
            window.dispatchEvent(new CustomEvent('settings:open-item', { detail: { item } }));
        }
        useStore.getState().openSettings();
    },
    aiChoice: currentAiChoice,
    openView: openStudioModule,
    forwardKey: (init) => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', init));
    },
    requestPython: () => {
        usePythonStore.getState().requestPython();
        openPythonView();
    },
};

/** Tell the frame about changes in the IDE. Returns an unsubscribe. */
export function syncStudioFrame(frame: () => StudioFrameApi | undefined): () => void {
    const shownView = (state: ReturnType<typeof useStore.getState>) => state.tabs.find((t) => t.id === state.activeTabId)?.studioView;
    let root = useStore.getState().activeRoot;
    // The module on screen. A module page changes module without changing tab, so this follows the view.
    let view = shownView(useStore.getState());
    const unsubscribe = useStore.subscribe((state) => {
        if (state.activeRoot !== root) {
            root = state.activeRoot;
            frame()?.setWorkspaceRoot(root || null);
        }
        const next = shownView(state);
        if (next !== view) {
            view = next;
            if (next) frame()?.navigate(next);
        }
    });
    const onTheme = () => requestAnimationFrame(() => frame()?.setThemeKind(themeKind()));
    let python = usePythonStore.getState().current?.python;
    const stopPython = usePythonStore.subscribe((state) => {
        if (state.current?.python !== python) {
            python = state.current?.python;
            frame()?.pythonChanged();
        }
    });
    window.addEventListener('theme:changed', onTheme);
    // The Studio's AI actions use the IDE's AI set-up (docs/native-port/14 step 1).
    const stopAi = watchAiChoice(() => frame()?.aiChanged?.());
    return () => {
        unsubscribe();
        stopPython();
        stopAi();
        window.removeEventListener('theme:changed', onTheme);
    };
}

// The Studio frame calls Tauri through these (Rust sends channel messages and events to this window only;
// see src/infrastructure/tauri/ipc.ts).
window.__dlwayTauri = {
    // A refusal for want of trust shows the IDE's trust banner and comes back as a plain message.
    invoke: trustAware(tauriInvoke),
    Channel,
    listen,
    dialog: { open: open as never, save: save as never },
};
