import { useCallback, useState, useSyncExternalStore } from "react";
import { PageCache, type PageCacheOptions, type PageCacheSnapshot } from "./pageCache";
import type { GridDataSource } from "./types";

export interface UseDataWindowResult extends PageCacheSnapshot {
  pageSize: number;
  totalRows: number;
  /** Call from the virtualizer's visible-range callback; pages outside the range (plus a small
   *  overscan) are fetched, and stale in-flight fetches far outside it are aborted. */
  ensureRange(startRow: number, endRow: number): void;
}

/**
 * Thin React binding over PageCache. Re-keyed on `source.id`, so passing a freshly-constructed
 * adapter with the same id (e.g. a re-render calling dataFrameSource(sameId, sameDf) again) is a
 * no-op — only an id change (a genuinely different dataset/sort/filter) tears down and refetches.
 *
 * Deliberately holds the PageCache in useState, not a ref: React (and its Compiler's
 * react-hooks/refs lint) treats reading a ref's properties during render as unsafe, since the
 * value isn't part of React's own state tracking. Swapping the cache on an id change follows
 * React's documented "adjust state during render" recipe — comparing against a previous-id state
 * value and calling setState synchronously in the render body — so this render's own output
 * reflects the new cache immediately, with no extra render or effect-timing dependency. That also
 * avoids an effect-cleanup-based destroy(), which doesn't survive React StrictMode's dev-only
 * mount -> cleanup -> remount cycle: destroying on unmount there would tear the cache down with
 * nothing left to recreate it, permanently wedging the grid on skeleton rows. A real unmount just
 * lets this be garbage-collected once nothing references it; any in-flight fetch settles into an
 * object nobody reads, a bounded, self-resolving cost for the local, fast sources this chunk
 * targets (arraySource, cursorSource).
 */
export function useDataWindow(source: GridDataSource, options?: PageCacheOptions): UseDataWindowResult {
  const [cache, setCache] = useState(() => new PageCache(source, options));
  const [trackedId, setTrackedId] = useState(source.id);

  let current = cache;
  if (source.id !== trackedId) {
    cache.destroy();
    current = new PageCache(source, options);
    setCache(current);
    setTrackedId(source.id);
  }

  const subscribe = useCallback((listener: () => void) => current.subscribe(listener), [current]);
  const snapshot: PageCacheSnapshot = useSyncExternalStore(subscribe, current.getSnapshot, current.getSnapshot);
  const ensureRange = useCallback((startRow: number, endRow: number) => current.ensureRange(startRow, endRow), [current]);

  return { ...snapshot, pageSize: current.pageSize, totalRows: source.totalRows, ensureRange };
}
