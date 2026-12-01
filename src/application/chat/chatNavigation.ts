/**
 * Window-event contract for steering the chat panel from anywhere in the IDE.
 *
 *  - `right-sidebar:set-view` { view }            → switch panel surface
 *  - `ide:open-studio`        { tab, query?, url? } → open an Agent Studio view
 *
 * Event names are kept from the previous panel so existing callers still work.
 */
import type { AgentStudioSubView } from '../../domain/agentStudio/AgentStudioSubView';
import { useStore } from '../../store';

export type ChatSurface = 'chat' | 'studio' | 'memory';

export const SET_VIEW_EVENT = 'right-sidebar:set-view';
export const OPEN_STUDIO_EVENT = 'ide:open-studio';
export const SHOW_HELP_EVENT = 'copilot:show-help';

/** Legacy view names accepted from older callers. */
export function normalizeSurface(view: string | undefined | null): { surface: ChatSurface; studio?: AgentStudioSubView } | null {
    switch ((view || '').toLowerCase()) {
        case 'chat':
        case 'history':
            return { surface: 'chat' };
        case 'kortex':
        case 'memory':
            return { surface: 'memory' };
        case 'studio':
        case 'dashboard':
        case 'manager':
            return { surface: 'studio' };
        case 'research':
        case 'specs':
        case 'rules':
            return { surface: 'studio', studio: view!.toLowerCase() as AgentStudioSubView };
        default:
            return null;
    }
}

export function openStudioView(tab: AgentStudioSubView, detail?: { query?: string; url?: string }): void {
    useStore.getState().openAiriPanel?.();
    window.dispatchEvent(new CustomEvent(OPEN_STUDIO_EVENT, { detail: { tab, ...detail } }));
}

export function showChatSurface(view: ChatSurface): void {
    window.dispatchEvent(new CustomEvent(SET_VIEW_EVENT, { detail: { view } }));
}

export const FOCUS_COMPOSER_EVENT = 'chat:focus-composer';

/** Show the chat surface and put the cursor in its message box (Ctrl+L). */
export function focusChatComposer(): void {
    showChatSurface('chat');
    // A panel that is just opening focuses its composer when it mounts.
    window.dispatchEvent(new CustomEvent(FOCUS_COMPOSER_EVENT));
}

/* ── Panel variant (new panel vs. the classic one, during the transition) ── */

export type ChatPanelVariant = 'new' | 'classic';
const VARIANT_KEY = 'chat.panelVariant';
export const PANEL_VARIANT_EVENT = 'chat:panel-variant';

export function getChatPanelVariant(): ChatPanelVariant {
    try { return localStorage.getItem(VARIANT_KEY) === 'classic' ? 'classic' : 'new'; } catch { return 'new'; }
}

export function setChatPanelVariant(variant: ChatPanelVariant): void {
    try { localStorage.setItem(VARIANT_KEY, variant); } catch { /* */ }
    window.dispatchEvent(new CustomEvent(PANEL_VARIANT_EVENT, { detail: { variant } }));
}
