// Framework-agnostic windowed page cache backing useDataWindow. Kept free of React so the
// caching/eviction/abort logic is unit-testable under plain vitest, same as tabLock.ts.

import type { CellValue, GridDataSource } from "./types";

export interface PageCacheOptions {
  pageSize?: number;
  /** LRU cap on cached pages (not in-flight ones). */
  maxPages?: number;
  /** Pages of slack fetched beyond the visible range on each side. */
  overscanPages?: number;
}

export interface PageCacheSnapshot {
  /** Absolute row index -> row. Only rows whose page is currently cached are present; callers
   *  render a skeleton for any row missing from this map. */
  rows: ReadonlyMap<number, CellValue[]>;
  loadingPages: ReadonlySet<number>;
  errorPages: ReadonlyMap<number, string>;
}

const DEFAULT_PAGE_SIZE = 200;
const DEFAULT_MAX_PAGES = 20;
const DEFAULT_OVERSCAN_PAGES = 2;

export class PageCache {
  readonly sourceId: string;
  readonly pageSize: number;

  private readonly source: GridDataSource;
  private readonly maxPages: number;
  private readonly overscanPages: number;

  // Map iteration order == insertion order, so re-inserting a touched key on access turns this
  // into a cheap LRU: the least-recently-used page is always the first key.
  private pages = new Map<number, CellValue[][]>();
  private inFlight = new Map<number, AbortController>();
  private errorPages = new Map<number, string>();
  private listeners = new Set<() => void>();
  private destroyed = false;
  private snapshot: PageCacheSnapshot | null = null;

  constructor(source: GridDataSource, options: PageCacheOptions = {}) {
    this.source = source;
    this.sourceId = source.id;
    this.pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
    this.maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
    this.overscanPages = options.overscanPages ?? DEFAULT_OVERSCAN_PAGES;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Stable reference until something actually changes — required for useSyncExternalStore,
   *  which treats a new reference on every call as "changed" and can loop forever otherwise. */
  getSnapshot = (): PageCacheSnapshot => {
    if (!this.snapshot) {
      const rows = new Map<number, CellValue[]>();
      for (const [pageIndex, pageRows] of this.pages) {
        const offset = pageIndex * this.pageSize;
        pageRows.forEach((row, i) => rows.set(offset + i, row));
      }
      this.snapshot = {
        rows,
        loadingPages: new Set(this.inFlight.keys()),
        errorPages: new Map(this.errorPages),
      };
    }
    return this.snapshot;
  };

  /** Ensures every page overlapping [startRow, endRow) — plus overscan — is cached or in
   *  flight, and aborts in-flight fetches that have drifted well outside that window (e.g. a
   *  fast scroll past them before they resolved). */
  ensureRange(startRow: number, endRow: number): void {
    if (this.destroyed || endRow <= startRow) return;
    const total = this.source.totalRows;
    const clampedEnd = total < 0 ? endRow : Math.min(endRow, total);
    const startPage = Math.max(0, Math.floor(startRow / this.pageSize) - this.overscanPages);
    const endPage = Math.max(startPage, Math.ceil(clampedEnd / this.pageSize) - 1 + this.overscanPages);

    const abortMargin = this.overscanPages * 3;
    for (const [pageIndex, controller] of this.inFlight) {
      if (pageIndex < startPage - abortMargin || pageIndex > endPage + abortMargin) {
        controller.abort();
        this.inFlight.delete(pageIndex);
      }
    }

    for (let pageIndex = startPage; pageIndex <= endPage; pageIndex++) {
      this.touchOrFetch(pageIndex);
    }
  }

  private touchOrFetch(pageIndex: number): void {
    if (pageIndex < 0) return;
    if (this.pages.has(pageIndex)) {
      const rows = this.pages.get(pageIndex)!;
      this.pages.delete(pageIndex);
      this.pages.set(pageIndex, rows); // bump to most-recently-used
      return;
    }
    if (this.inFlight.has(pageIndex) || this.errorPages.has(pageIndex)) return;

    const controller = new AbortController();
    this.inFlight.set(pageIndex, controller);
    const offset = pageIndex * this.pageSize;

    this.source
      .getPage(offset, this.pageSize, controller.signal)
      .then((page) => {
        if (this.destroyed || controller.signal.aborted) return;
        this.inFlight.delete(pageIndex);
        this.pages.set(pageIndex, page.rows);
        this.evictIfNeeded();
        this.invalidate();
      })
      .catch((err) => {
        if (this.destroyed || controller.signal.aborted) return;
        this.inFlight.delete(pageIndex);
        this.errorPages.set(pageIndex, err instanceof Error ? err.message : String(err));
        this.invalidate();
      });

    this.invalidate(); // surface the new loading state immediately, before the fetch resolves
  }

  private evictIfNeeded(): void {
    while (this.pages.size > this.maxPages) {
      const oldestKey = this.pages.keys().next().value;
      if (oldestKey === undefined) break;
      this.pages.delete(oldestKey);
    }
  }

  private invalidate(): void {
    this.snapshot = null;
    for (const listener of this.listeners) listener();
  }

  destroy(): void {
    this.destroyed = true;
    for (const controller of this.inFlight.values()) controller.abort();
    this.inFlight.clear();
    this.listeners.clear();
  }
}
