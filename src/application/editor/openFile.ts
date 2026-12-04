import { fileRepository } from '../../infrastructure/editor/TauriFileRepository';
import { probeFile } from '../../infrastructure/editor/viewerRepository';
import { useStore } from '../../store';
import type { EditorTab } from '../../store/types';

export function detectLanguage(filename: string): string {
    const ext = filename.split('.').pop()?.toLowerCase() ?? '';
    const map: Record<string, string> = {
        rs: 'rust', ts: 'typescript', tsx: 'typescript', js: 'javascript',
        jsx: 'javascript', json: 'json', css: 'css', html: 'html',
        md: 'markdown', toml: 'toml', yaml: 'yaml', yml: 'yaml',
        sh: 'shell', py: 'python', go: 'go', c: 'c', cpp: 'cpp',
        h: 'c', hpp: 'cpp', txt: 'plaintext',
    };
    return map[ext] ?? 'plaintext';
}

/** Open a file in the editor (or focus existing tab). */
export async function openFile(path: string): Promise<void> {
    await openFileInternal(path, false);
}

/** Open markdown and show VS Code–style side-by-side preview. */
export async function openFileWithMarkdownPreview(path: string): Promise<void> {
    await openFileInternal(path, true);
}

async function openFileInternal(path: string, withPreview: boolean): Promise<void> {
    const st = useStore.getState();
    const existing = st.tabs.find((t) => t.path === path);
    if (existing) {
        st.setActiveTab(existing.id);
        if (withPreview && detectLanguage(path) === 'markdown') {
            useStore.getState().openMarkdownPreview?.();
        }
        return;
    }

    // Agent canvas artifacts render as interactive dashboards, not raw JSON.
    if (path.toLowerCase().endsWith('.canvas.json')) {
        try {
            const { normalizeCanvasSpec } = await import('../../domain/canvas/CanvasSpec');
            const raw = await fileRepository.read(path);
            const spec = normalizeCanvasSpec(raw);
            if (spec) {
                st.upsertCanvas(spec, { open: true, persist: false });
                return;
            }
        } catch { /* fall through to raw JSON */ }
    }

    // A file that is not text (a picture, a PDF, a Parquet file, a model, a large CSV) opens in a viewer, never as
    // text in the editor (docs/native-port/15 item 1).
    const probe = await probeFile(path).catch(() => null);
    if (probe && probe.kind !== 'text') {
        const filename = path.replace(/\\/g, '/').split('/').pop() ?? path;
        const id = `tab-${Date.now()}-${Math.random()}`;
        const tab: EditorTab = { id, filename, path, content: '', isModified: false, language: 'plaintext', type: 'viewer', viewer: { kind: probe.kind, size: probe.size, mime: probe.mime } };
        useStore.setState((state) => {
            const history = state.tabHistory.slice(0, state.tabHistoryIndex + 1);
            history.push(id);
            return { tabs: [...state.tabs, tab], activeTabId: id, tabHistory: history, tabHistoryIndex: history.length - 1 };
        });
        return;
    }

    const content = await fileRepository.read(path);
    const filename = path.replace(/\\/g, '/').split('/').pop() ?? path;
    const id = `tab-${Date.now()}-${Math.random()}`;
    // A notebook opens in the notebook editor (docs/native-port/15 item 5); its text stays in `content` for Save.
    const notebook = /\.ipynb$/i.test(filename);
    const tab: EditorTab = { id, filename, path, content, isModified: false, language: notebook ? 'json' : detectLanguage(filename), ...(notebook ? { type: 'notebook' as const } : {}) };
    useStore.setState((state) => {
        const history = state.tabHistory.slice(0, state.tabHistoryIndex + 1);
        history.push(id);
        return { tabs: [...state.tabs, tab], activeTabId: id, tabHistory: history, tabHistoryIndex: history.length - 1 };
    });
    if (withPreview && tab.language === 'markdown') {
        useStore.getState().openMarkdownPreview?.();
    }
}
