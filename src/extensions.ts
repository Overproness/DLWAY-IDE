import { invoke } from './tauri_bridge.ts';
import { useStore } from './store.ts';
import { wireExtHostBridge } from './application/extensions/ExtHostBridge';

export async function initExtensions() {
    console.log("DEBUG: initExtensions called");
    try {
        await invoke("ext_host_init");
        const { getWorkspaceFolders } = await import('./application/workspace/multiRootWorkspace');
        const folders = getWorkspaceFolders();
        if (folders.length > 0) {
            await invoke('ext_host_sync_workspace', {
                folders: folders.map((f) => ({
                    path: f.path,
                    name: f.name,
                    uri: f.path.replace(/\\/g, '/').startsWith('/')
                        ? `file://${f.path.replace(/\\/g, '/')}`
                        : `file:///${f.path.replace(/\\/g, '/')}`,
                })),
            }).catch(() => {});
        }
        await wireExtHostBridge();
        console.log("Extension host initialized");
    } catch (err) {
        console.error("Failed to initialize extension host:", err);
    }

    // Refresh everything via the store
    const { refreshInstalledExtensions, refreshPopularExtensions } = useStore.getState();
    await refreshInstalledExtensions();
    await refreshPopularExtensions();
    void warnAboutBlockedExtensions();
}

/** Installed extensions that Microsoft has since removed as malware etc. get flagged (as in VS Code). */
async function warnAboutBlockedExtensions() {
    try {
        const { fetchExtensionBlocklist } = await import('./infrastructure/extensions/marketplaceSafety');
        const blocked = new Map((await fetchExtensionBlocklist()).map((b) => [b.id, b]));
        const { showToast } = await import('./components/ToastManager');
        for (const ext of useStore.getState().installedExtensions as any[]) {
            const hit = blocked.get(`${ext.publisher}.${ext.name}`.toLowerCase());
            if (hit) {
                showToast(`${ext.publisher}.${ext.name} was reported as ${hit.kind} (${hit.date}). Uninstall it from the Extensions view.`, 'error', 15000);
            }
        }
    } catch { /* offline: checked again next start */ }
}

export async function refreshInstalledExtensions() {
    await useStore.getState().refreshInstalledExtensions();
}

// Keep helper for manual installation if needed by other legacy parts
export async function installExtension(publisher: string, name: string, version: string) {
    try {
        await invoke("install_extension", { publisher, name, version });
        await refreshInstalledExtensions();
        return true;
    } catch (err) {
        console.error("Installation failed:", err);
        throw err;
    }
}
