"use client";

// How much memory a training run may plan to use, per runtime. A browser does not say how much
// memory the GPU has, so for the browser runtime the budget starts as an assumption (see
// memoryEstimate.ts) that the person can replace with what their machine really has. An attached
// kernel has no budget until one is set: its GPU is somewhere else, and nothing here knows it.
//
// Remembered in this browser, per runtime.

import { useSyncExternalStore } from "react";
import { assumedBrowserBudgetBytes } from "./memoryEstimate";
import type { RuntimeTarget } from "./types";

export interface MemoryBudget {
  /** Null when there is no budget to compare with. */
  bytes: number | null;
  /** True when nobody set it: it is DLWAY's assumption about this device. */
  assumed: boolean;
}

const GIB = 1024 ** 3;
const keyOf = (runtime: RuntimeTarget) => `dlway:builder:memory-budget-gb:${runtime}`;
const NONE: MemoryBudget = { bytes: null, assumed: true };

const cache = new Map<RuntimeTarget, MemoryBudget>();
const listeners = new Set<() => void>();

function read(runtime: RuntimeTarget): MemoryBudget {
  const known = cache.get(runtime);
  if (known) return known;
  let set: number | null = null;
  try {
    const stored = Number(window.localStorage.getItem(keyOf(runtime)));
    if (Number.isFinite(stored) && stored > 0) set = stored;
  } catch {
    // Storage is unavailable; the assumption stands.
  }
  const budget: MemoryBudget =
    set !== null
      ? { bytes: set * GIB, assumed: false }
      : runtime === "browser"
        ? { bytes: assumedBrowserBudgetBytes((navigator as Navigator & { deviceMemory?: number }).deviceMemory), assumed: true }
        : NONE;
  cache.set(runtime, budget);
  return budget;
}

/** Sets the budget in gigabytes; null goes back to the assumption (or to none, for a kernel). */
export function setMemoryBudgetGb(runtime: RuntimeTarget, gigabytes: number | null): void {
  try {
    if (gigabytes === null) window.localStorage.removeItem(keyOf(runtime));
    else window.localStorage.setItem(keyOf(runtime), String(gigabytes));
  } catch {
    // Not remembered this time.
  }
  cache.delete(runtime);
  if (gigabytes !== null) cache.set(runtime, { bytes: gigabytes * GIB, assumed: false });
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const onServer = (): MemoryBudget => NONE;

export function useMemoryBudget(runtime: RuntimeTarget): MemoryBudget {
  return useSyncExternalStore(subscribe, () => read(runtime), onServer);
}
