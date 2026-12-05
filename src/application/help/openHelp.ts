// Opens "DLWAY Help" in one editor tab (a second request shows the page in the same tab).
import { useStore } from '../../store';
import type { EditorTab } from '../../store/types';
import { HELP_HOME } from './helpContent';

export const HELP_SCHEME = 'dlway-help://';

export function openHelp(pageId: string = HELP_HOME): void {
    const path = `${HELP_SCHEME}${pageId}`;
    useStore.setState((state) => {
        const existing = state.tabs.find((t) => t.type === 'help');
        if (existing) return { tabs: state.tabs.map((t) => (t.id === existing.id ? { ...t, path } : t)), activeTabId: existing.id };
        const tab: EditorTab = { id: `help-${Date.now()}`, filename: 'DLWAY Help', path, content: '', isModified: false, language: 'markdown', type: 'help' };
        return { tabs: [...state.tabs, tab], activeTabId: tab.id };
    });
}

export function helpPageOf(tab: EditorTab): string {
    return tab.path.startsWith(HELP_SCHEME) ? tab.path.slice(HELP_SCHEME.length) : HELP_HOME;
}
