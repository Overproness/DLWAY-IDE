/**
 * Show the Extensions view with a search already typed in (e.g. "@category:themes"
 * from the color theme picker). The view is mounted only while it is showing,
 * so a request made before it exists waits for it.
 */
import { useStore } from '../../store';

export const EXTENSIONS_SEARCH_EVENT = 'extensions:search';

let pending: string | null = null;

export function openExtensionsSearch(query: string): void {
    pending = query;
    const store = useStore.getState();
    if (store.activeSidebarView !== 'extensions-view' || !store.isSidebarOpen) store.setActiveSidebarView('extensions-view');
    window.dispatchEvent(new CustomEvent<string>(EXTENSIONS_SEARCH_EVENT, { detail: query }));
}

/** For the Extensions view: the search waiting for it, if any (cleared once read). */
export function takePendingExtensionsSearch(): string | null {
    const query = pending;
    pending = null;
    return query;
}
