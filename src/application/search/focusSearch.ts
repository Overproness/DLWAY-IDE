/**
 * Open the Search sidebar and put the cursor in its query (or replace) box.
 *
 * The Search view is lazy and only mounted while it is the active sidebar view,
 * so a request made before it exists is kept until it mounts and takes it.
 */
import { useStore } from '../../store';

export const SEARCH_FOCUS_EVENT = 'search:focus';

export interface SearchFocusRequest {
    replace: boolean;
}

let pending: SearchFocusRequest | null = null;

export function focusSearchView(request: SearchFocusRequest): void {
    pending = request;
    useStore.getState().setActiveSidebarView('search-view');
    // A mounted view takes it now; otherwise the view takes it when it mounts.
    window.dispatchEvent(new CustomEvent<SearchFocusRequest>(SEARCH_FOCUS_EVENT, { detail: request }));
}

/** For the Search view: the request waiting for it, if any (cleared once read). */
export function takePendingSearchFocus(): SearchFocusRequest | null {
    const request = pending;
    pending = null;
    return request;
}
