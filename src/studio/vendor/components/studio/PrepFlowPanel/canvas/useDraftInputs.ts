"use client";
import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { usePrepFlowStore } from "@/lib/ml/preprocessing/prepFlowStore";
import { readPrepFlowSource } from "@/hooks/use-attached-datasets-bridge";
import type { DataSource } from "@/lib/dataHub/types";
import type { NodeResult } from "@/lib/ml/preprocessing/graph/types";

/** An input can be inspected before its source or wire is saved to the graph. */
export function useDraftInputs(ids: string[]) {
  const saved = usePrepFlowStore(
    useShallow((s) => ids.map((id) => s.nodeResults[id])),
  );
  const datasets = usePrepFlowStore((s) => s.availableDatasets);
  const toLoad = useMemo(
    () =>
      ids.flatMap((id, i) => {
        const source = datasets.find((ds) => `source-${ds.id}` === id);
        return !saved[i] && source ? [source] : [];
      }),
    [ids, saved, datasets],
  );
  const [loaded, setLoaded] = useState<
    { source: DataSource; result: NodeResult }[]
  >([]);
  useEffect(() => {
    if (!toLoad.length) return;
    let active = true;
    void Promise.all(
      toLoad.map(async (source) => {
        try {
          return { source, result: await readPrepFlowSource(source) };
        } catch (error) {
          return {
            source,
            result: {
              status: "error" as const,
              error: error instanceof Error ? error.message : String(error),
            },
          };
        }
      }),
    ).then((results) => {
      if (active) setLoaded(results);
    });
    return () => {
      active = false;
    };
  }, [toLoad]);
  return useMemo(
    () =>
      saved.every(Boolean)
        ? saved
        : ids.map(
            (id, i) =>
              saved[i] ??
              loaded.find(
                (entry) =>
                  `source-${entry.source.id}` === id &&
                  datasets.includes(entry.source),
              )?.result,
          ),
    [ids, saved, loaded, datasets],
  );
}
