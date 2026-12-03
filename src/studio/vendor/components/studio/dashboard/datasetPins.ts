"use client";

// Keeps a dashboard on the dataset version it was pinned to (see lib/dashboard-store.ts). The Studio hands every view the
// registry of DataSources built from each dataset's CURRENT version; for a pinned dataset this swaps in the source built
// from the pinned version instead — same id and name, so widgets and dataset pickers keep working — and until that source
// is ready the dataset is left out, so the dashboard never flashes the newest data it was pinned away from.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createEngine } from "@/lib/dataHub/engine";
import type { EngineHandle } from "@/lib/dataHub/engine";
import { datasetToDataSource } from "@/lib/dataHub/model/toLegacyDataSource";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DataSource } from "@/lib/dataHub/types";
import { loadDatasetPins, saveDatasetPin, type DatasetPins } from "@/lib/dashboard-store";
import { subscribeProject } from "@/lib/project-store";

/** What was made of a pin: the source for that version, or null when the version is gone (the chart stays unavailable until explicitly rebound). */
export interface ResolvedPin {
  versionId: string;
  source: DataSource | null;
}

/** The sources a dashboard should draw from. Pure, so what happens while a pin is still resolving and when a pin is stale is
 *  pinned down by tests. */
export function applyPins(sources: DataSource[], pins: DatasetPins, resolved: Record<string, ResolvedPin | undefined>): DataSource[] {
  const out: DataSource[] = [];
  for (const source of sources) {
    const pin = pins[source.id];
    if (!pin || source.versionId === pin) {
      out.push(source);
      continue;
    }
    const made = resolved[source.id];
    if (!made || made.versionId !== pin) continue; // still being read: leave it out rather than show the newest
    if (made.source) out.push(made.source);
  }
  return out;
}

/** The pinned versions, kept in step with the project (a pipeline can pin while the dashboard is open). */
export function useDatasetPins(): { pins: DatasetPins; setPin: (datasetId: string, versionId: string | null) => void } {
  const raw = useSyncExternalStore(
    (onChange) => subscribeProject(() => onChange()),
    () => JSON.stringify(loadDatasetPins()),
    () => "{}",
  );
  const pins = useMemo(() => JSON.parse(raw) as DatasetPins, [raw]);
  const setPin = useCallback((datasetId: string, versionId: string | null) => void saveDatasetPin(datasetId, versionId), []);
  return { pins, setPin };
}

export function usePinnedSources(sources: DataSource[], pins: DatasetPins): DataSource[] {
  const [resolved, setResolved] = useState<Record<string, ResolvedPin | undefined>>({});
  // Reads that have started, by "dataset:version", so a re-run of the effect doesn't start them twice.
  const started = useRef(new Set<string>());

  useEffect(() => {
    const todo = sources.filter((s) => pins[s.id] && s.versionId !== pins[s.id] && resolved[s.id]?.versionId !== pins[s.id] && !started.current.has(`${s.id}:${pins[s.id]}`));
    if (todo.length === 0) return;
    for (const s of todo) started.current.add(`${s.id}:${pins[s.id]}`);
    void (async () => {
      let engine: EngineHandle | null = null;
      let failed = false;
      const getEngine = async () => {
        if (engine || failed) return engine;
        try {
          engine = await createEngine();
        } catch {
          failed = true;
        }
        return engine;
      };
      try {
        for (const s of todo) {
          const versionId = pins[s.id];
          const store = useDatasetStore.getState();
          const dataset = store.datasets[s.id];
          let version = store.versions[versionId];
          if (!version && dataset) version = (await store.loadVersionHistory(s.id)).find((v) => v.id === versionId) as typeof version;
          const source = dataset && version ? await datasetToDataSource(dataset, version, getEngine).catch(() => null) : null;
          setResolved((prev) => ({ ...prev, [s.id]: { versionId, source } }));
        }
      } finally {
        await (engine as EngineHandle | null)?.close().catch(() => {});
      }
    })();
  }, [sources, pins, resolved]);

  return useMemo(() => applyPins(sources, pins, resolved), [sources, pins, resolved]);
}
