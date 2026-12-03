// dashboard/resultCache.ts
// The numbers of a visual, kept: the same visual over the same data with the same filters is not worked out a second time. The key is everything the numbers depend on (the visual's settings apart from where it sits, the
// filters that reach it, the parameters, the calculated fields) and the version of the dataset it reads, so a refresh that makes a new version misses by itself, and a dataset that is refreshed or removed can have its
// entries thrown out. Held in the page's memory, apart from the dashboard component, so opening the dashboard again, or going to another page and back, finds them. A small least-recently-used list keeps it from growing.
import { stableStringify } from "@/lib/stableStringify";
import type { DashboardWidget, FilterCondition } from "./types";

export interface ResultCacheStats {
  hits: number;
  misses: number;
  size: number;
}

export interface ResultCache<V> {
  get(key: string): V | undefined;
  set(key: string, value: V, datasetId?: string | null): void;
  /** Throws out what was worked out from a dataset (all its versions). Returns how many entries went. */
  invalidate(datasetId: string): number;
  clear(): void;
  stats(): ResultCacheStats;
}

export function createResultCache<V>(limit = 300): ResultCache<V> {
  const entries = new Map<string, { value: V; datasetId: string | null }>();
  let hits = 0;
  let misses = 0;
  return {
    get(key) {
      const found = entries.get(key);
      if (!found) {
        misses++;
        return undefined;
      }
      hits++;
      entries.delete(key); // used now: to the end of the line
      entries.set(key, found);
      return found.value;
    },
    set(key, value, datasetId = null) {
      entries.delete(key);
      entries.set(key, { value, datasetId });
      while (entries.size > limit) entries.delete(entries.keys().next().value as string);
    },
    invalidate(datasetId) {
      let gone = 0;
      for (const [key, entry] of [...entries]) {
        if (entry.datasetId === datasetId) {
          entries.delete(key);
          gone++;
        }
      }
      return gone;
    },
    clear() {
      entries.clear();
    },
    stats: () => ({ hits, misses, size: entries.size }),
  };
}

/** What a visual's numbers depend on, as one string. `version` is the version of the dataset it reads; without one nothing is kept (null). */
export function resultKey(
  widget: Pick<DashboardWidget, "chartType" | "datasetId" | "shelves" | "marks" | "expandedRows" | "drillPath" | "sliceSelection">,
  context: { conditions: readonly FilterCondition[]; parameters: unknown; calculatedFields: unknown; version: string | null | undefined },
): string | null {
  if (!context.version) return null;
  return stableStringify({
    type: widget.chartType,
    dataset: widget.datasetId,
    version: context.version,
    shelves: widget.shelves,
    // the settings that change the numbers or the titles that quote them (the rest of the marks only change how they are drawn)
    marks: [widget.marks.showEmptyCategories, widget.marks.missingValues, widget.marks.title, widget.marks.xAxisTitle, widget.marks.yAxisTitle],
    expanded: widget.expandedRows,
    drill: widget.drillPath,
    conditions: context.conditions,
    parameters: context.parameters,
    calculated: context.calculatedFields,
  });
}

/**
 * The visual's numbers from the cache, worked out (and kept) when they are not there. `keep` says whether a worked-out value is worth keeping: a visual whose rows have not
 * arrived yet (a page just made, the dataset still loading) works out to nothing, and keeping that would show it empty for as long as the cache holds the key, long after the rows came.
 */
export function cachedResult<V>(cache: ResultCache<V>, key: string | null, datasetId: string | null | undefined, compute: () => V, keep: (value: V) => boolean = () => true): V {
  if (key === null) return compute();
  const found = cache.get(key);
  if (found !== undefined) return found;
  const value = compute();
  if (keep(value)) cache.set(key, value, datasetId ?? null);
  return value;
}
