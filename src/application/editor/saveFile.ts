import { fileRepository } from '../../infrastructure/editor/TauriFileRepository';
import { useStore } from '../../store';

/** Save the active editor tab to disk. */
export async function saveActiveFile(): Promise<void> {
    const { activeTabId } = useStore.getState();
    if (activeTabId) await saveTab(activeTabId);
}

/** Save one editor tab to disk, whether or not it is the one on screen. Throws when the file cannot be written. */
export async function saveTab(tabId: string): Promise<void> {
    const tab = useStore.getState().tabs.find((t) => t.id === tabId);
    if (!tab || tab.type === 'settings' || tab.type === 'studio' || tab.type === 'python' || tab.type === 'viewer') return;

    await fileRepository.write(tab.path, tab.content);
    useStore.setState((state) => ({
        tabs: state.tabs.map((t) => (t.id === tabId ? { ...t, isModified: false } : t)),
    }));

    const { syncDocumentSaved } = await import('../extensions/extHostDocumentSync');
    await syncDocumentSaved(tab.path).catch(() => {});

    const { runWorkspaceHooks } = await import('../workspace/runWorkspaceHooks');
    await runWorkspaceHooks('on_save', tab.path);
}
