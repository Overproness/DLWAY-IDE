// The interface scale (Settings → Appearance → Interface size, Ctrl+= / Ctrl+- / Ctrl+0): saved on this machine and applied to the
// whole window. See domain/layout/uiScale.ts.

import { UI_SCALE_KEY, parseUiScale, percentOf, stepUiScale } from '../../domain/layout/uiScale';
import { setWebviewZoom } from '../../infrastructure/tauri/webviewZoom';

export const UI_SCALE_EVENT = 'dlway:ui-scale';

export function getUiScale(): number {
    try {
        return parseUiScale(localStorage.getItem(UI_SCALE_KEY));
    } catch {
        return 1;
    }
}

/** Saves and applies a scale. Returns the scale used (bounded). */
export async function setUiScale(next: number): Promise<number> {
    const scale = parseUiScale(next);
    try {
        if (scale === 1) localStorage.removeItem(UI_SCALE_KEY);
        else localStorage.setItem(UI_SCALE_KEY, String(scale));
    } catch {
        // Storage unavailable: applied for this session only.
    }
    await setWebviewZoom(scale);
    // Monaco measures its fonts once; a new zoom changes the pixels per character, so its layout is redone.
    window.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new CustomEvent(UI_SCALE_EVENT, { detail: { scale } }));
    return scale;
}

/** At startup, before the workbench is drawn. */
export function initUiScale(): void {
    const scale = getUiScale();
    if (scale !== 1) void setWebviewZoom(scale);
}

export async function zoomUi(direction: 1 | -1 | 0): Promise<void> {
    const scale = await setUiScale(direction === 0 ? 1 : stepUiScale(getUiScale(), direction));
    const { showToast } = await import('../../components/ToastManager');
    showToast(`Interface size ${percentOf(scale)}`, 'info', 1400);
}
