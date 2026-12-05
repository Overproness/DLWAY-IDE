"use client";

// Desktop override of the web's components/studio/builder/memoryBudget.ts (same exports). The web plans a browser run
// within an assumed budget, since a browser does not say how much memory the GPU has. On the desktop, when Train runs
// PyTorch on the CUDA card of this computer, the budget is what that card can give a run now: its free memory, as
// nvidia-smi reports it, times the share the runner's out-of-memory guard holds a run to (overrides/lib/desktop/
// training/memory.ts). So the Builder's check before training holds the design to the real card. A budget the person
// set themselves still wins.

import { useSyncExternalStore } from "react";
import { assumedBrowserBudgetBytes } from "./memoryEstimate";
import type { RuntimeTarget } from "./types";
import { currentReadiness, effectiveEngine, onTrainingChange } from "@/lib/desktop/training/engine";
import { gpuMemory, onGpuMemory } from "@/lib/desktop/training/memory";

export interface MemoryBudget {
  /** Null when there is no budget to compare with. */
  bytes: number | null;
  /** True when nobody set it: it is DLWAY's assumption about this device. */
  assumed: boolean;
  /** Desktop only: the card whose free memory this is, when the budget is the card's (MemoryCheck.tsx says so; a build patch). */
  card?: string;
}

const GIB = 1024 ** 3;
const keyOf = (runtime: RuntimeTarget) => `dlway:builder:memory-budget-gb:${runtime}`;
const NONE: MemoryBudget = { bytes: null, assumed: true };

const cache = new Map<string, MemoryBudget>();
const listeners = new Set<() => void>();

/** The card's budget when Train runs PyTorch on CUDA here; null otherwise (and until the card has been asked). */
function cardBudget(runtime: RuntimeTarget): { bytes: number; name: string } | null {
  if (runtime !== "browser" || effectiveEngine() !== "pytorch" || currentReadiness()?.device !== "cuda") return null;
  const card = gpuMemory();
  return card ? { bytes: card.limitBytes, name: card.name } : null;
}

function read(runtime: RuntimeTarget): MemoryBudget {
  let set: number | null = null;
  try {
    const stored = Number(window.localStorage.getItem(keyOf(runtime)));
    if (Number.isFinite(stored) && stored > 0) set = stored;
  } catch {
    // Storage is unavailable; the assumption stands.
  }
  const card = set === null ? cardBudget(runtime) : null;
  const key = `${runtime}|${set}|${card?.bytes}|${card?.name}`;
  const known = cache.get(key);
  if (known) return known;
  const budget: MemoryBudget =
    set !== null
      ? { bytes: set * GIB, assumed: false }
      : card !== null
        ? { bytes: card.bytes, assumed: false, card: card.name }
        : runtime === "browser"
          ? { bytes: assumedBrowserBudgetBytes((navigator as Navigator & { deviceMemory?: number }).deviceMemory), assumed: true }
          : NONE;
  cache.set(key, budget);
  return budget;
}

/** Sets the budget in gigabytes; null goes back to the card's (or the assumption, or none, for a kernel). */
export function setMemoryBudgetGb(runtime: RuntimeTarget, gigabytes: number | null): void {
  try {
    if (gigabytes === null) window.localStorage.removeItem(keyOf(runtime));
    else window.localStorage.setItem(keyOf(runtime), String(gigabytes));
  } catch {
    // Not remembered this time.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const stopTraining = onTrainingChange(listener);
  const stopGpu = onGpuMemory(listener);
  return () => {
    listeners.delete(listener);
    stopTraining();
    stopGpu();
  };
}

const onServer = (): MemoryBudget => NONE;

export function useMemoryBudget(runtime: RuntimeTarget): MemoryBudget {
  return useSyncExternalStore(subscribe, () => read(runtime), onServer);
}
