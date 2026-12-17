// The window's page zoom. In the desktop app the webview itself is zoomed (everything is laid out again at the new size, so nothing is
// cut off or blurred); in a plain browser (npm run dev) the page's CSS zoom stands in for it.

export async function setWebviewZoom(scale: number): Promise<void> {
    if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
        try {
            const { getCurrentWebview } = await import('@tauri-apps/api/webview');
            await getCurrentWebview().setZoom(scale);
            document.documentElement.style.removeProperty('zoom');
            return;
        } catch (error) {
            console.warn('[ui-scale] the webview could not be zoomed, using CSS zoom instead', error);
        }
    }
    if (scale === 1) document.documentElement.style.removeProperty('zoom');
    else document.documentElement.style.setProperty('zoom', String(scale));
}
