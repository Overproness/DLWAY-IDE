"use client";

import { useEffect, useRef } from "react";
import { usePrepFlowStore } from "@/lib/ml/preprocessing/prepFlowStore";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { resolveDataSourceSample } from "@/lib/ml/preprocessing/datasetLoader";
import { inferSchema } from "@/lib/ml/preprocessing/schemaInference";
import { bridgeToDataFrame } from "@/lib/ml/preprocessing/dataframeBridge";
import { engineSource, readsInEngine, readsInlineInEngine } from "@/lib/ml/preprocessing/graph/engineSteps";

// Cache reads by immutable source identity so settings and the source bridge share the same data.
const sourceReads = new WeakMap<
  import("@/lib/dataHub/types").DataSource,
  Promise<
    Extract<
      import("@/lib/ml/preprocessing/graph/types").NodeResult,
      { status: "ok" }
    >
  >
>();

/** Shared full-data read for attached sources and an explicitly chosen, unsaved settings input. */
export function readPrepFlowSource(
  source: import("@/lib/dataHub/types").DataSource,
) {
  const cached = sourceReads.get(source);
  if (cached) return cached;
  const read = (async () => {
    // Too big for the page: the Source is the engine's table, and the steps that fold run on it there (engineSteps.ts). The same for a dataset the page does hold when the person asked for the
    // engine from that many rows (`inlineFlowEngineMinRows`, D-64); that one falls back to the page's rows when the engine cannot read its file.
    const tooBig = readsInEngine(source);
    if (tooBig || readsInlineInEngine(source)) {
      try {
        const { df, frame } = await engineSource(source);
        const versionNumber = source.versionId ? useDatasetStore.getState().versions[source.versionId]?.versionNumber : undefined;
        return {
          status: "ok" as const,
          df,
          log: [
            `Reading “${source.name}”${versionNumber ? ` (v${versionNumber})` : ""} in the data engine: ${frame.totalRows.toLocaleString()} row(s), ${tooBig ? "more than the page holds" : "as the setting for the data engine asks"}. The first ${df.rowCount.toLocaleString()} are shown; the steps that run in SQL run on every row.`,
          ],
          engine: frame,
          ...(source.versionId ? { version: { id: source.versionId, number: versionNumber } } : {}),
        };
      } catch (error) {
        if (tooBig) throw error;
      }
    }
    const resolved = await resolveDataSourceSample(source);
    if (!resolved) throw new Error("Could not load this dataset.");
    const schema = inferSchema(
      source.id,
      source.name,
      resolved.parsed.headers,
      resolved.parsed.rows,
      resolved.sourceKind,
    );
    const frame = bridgeToDataFrame(
      resolved.parsed.headers,
      resolved.parsed.rows,
      schema,
    );
    const versionId = source.versionId;
    const versionNumber = versionId
      ? useDatasetStore.getState().versions[versionId]?.versionNumber
      : undefined;
    return {
      status: "ok" as const,
      df: frame,
      log: [
        `Loaded ${frame.rowCount.toLocaleString()} row(s) from “${source.name}”${versionNumber ? ` (v${versionNumber})` : ""}`,
      ],
      ...(versionId
        ? { version: { id: versionId, number: versionNumber } }
        : {}),
    };
  })();
  sourceReads.set(source, read);
  void read.catch(() => {
    if (sourceReads.get(source) === read) sourceReads.delete(source);
  });
  return read;
}

async function resolveDataset(datasetId: string): Promise<void> {
  const { availableDatasets, setNodeResult, graph } = usePrepFlowStore.getState();
  const graphId = graph?.id;
  const nodeId = `source-${datasetId}`;
  const source = availableDatasets.find((s) => s.id === datasetId);
  if (!source) return;
  const isCurrent = () => usePrepFlowStore.getState().graph?.id === graphId && usePrepFlowStore.getState().availableDatasets.find((item) => item.id === datasetId) === source;
  try {
    const result = await readPrepFlowSource(source);
    const state = usePrepFlowStore.getState();
    if (
      isCurrent() && state.attachedDatasetIds.includes(datasetId) &&
      state.graph?.nodes.some((n) => n.id === nodeId) &&
      !state.nodeResults[nodeId]
    )
      setNodeResult(nodeId, result);
  } catch (error) {
    if (!isCurrent()) return;
    setNodeResult(nodeId, {
      status: "error",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Forces a dataset's Source node to be re-resolved right now — a plain function, not a hook, so
 *  it's safe to call from any component (SourceNode's per-dataset "Refresh" button) without
 *  mounting a second copy of the resolution effect in useAttachedDatasetsBridge below. */
export function refreshAttachedDataset(datasetId: string): void {
  const state = usePrepFlowStore.getState();
  const source = state.availableDatasets.find((s) => s.id === datasetId);
  if (!source) return;
  const isCurrent = () => usePrepFlowStore.getState().graph?.id === state.graph?.id && usePrepFlowStore.getState().availableDatasets.find((item) => item.id === datasetId) === source;
  sourceReads.delete(source);
  void readPrepFlowSource(source)
    .then((result) => {
      if (isCurrent() && usePrepFlowStore.getState().attachedDatasetIds.includes(datasetId))
        state.setNodeResult(`source-${datasetId}`, result);
    })
    .catch((error) =>
      isCurrent() && state.setNodeResult(`source-${datasetId}`, {
        status: "error",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
}

/** Resolves every dataset attached to the current workflow into a cached Source-node result
 *  (nodeResults["source-<datasetId>"]) — the graph-canvas sibling of use-dataset-bridge.tsx,
 *  built from the same primitives (resolveDataSourceSample / inferSchema / bridgeToDataFrame),
 *  generalized from "one primary dataset" to "N attached datasets, each its own always-present
 *  Source node" (redesign PLAN §3.1). Mount this once per workspace (PrepFlowPanel/index.tsx) —
 *  not per node; use refreshAttachedDataset for a one-off re-resolve elsewhere. */
export function useAttachedDatasetsBridge() {
  const attachedDatasetIds = usePrepFlowStore((s) => s.attachedDatasetIds);
  const availableDatasets = usePrepFlowStore((s) => s.availableDatasets);

  const previousSources = useRef(availableDatasets);
  useEffect(() => {
    let cancelled = false;
    const state = usePrepFlowStore.getState();
    for (const datasetId of attachedDatasetIds) {
      const source = availableDatasets.find((item) => item.id === datasetId);
      const previous = previousSources.current.find((item) => item.id === datasetId);
      if (!source) {
        if (state.nodeResults[`source-${datasetId}`]?.status === "error") continue;
        state.setNodeResult(`source-${datasetId}`, { status: "error", error: "Input dataset unavailable. Restore it in Data Hub; this workflow is preserved." });
      } else if (!previous || previous.versionId !== source.versionId || state.nodeResults[`source-${datasetId}`]?.status === "error") {
        const results = { ...usePrepFlowStore.getState().nodeResults };
        delete results[`source-${datasetId}`];
        usePrepFlowStore.setState({ nodeResults: results });
      }
    }
    previousSources.current = availableDatasets;

    async function resolveAll() {
      for (const datasetId of attachedDatasetIds) {
        if (cancelled) return;
        if (usePrepFlowStore.getState().nodeResults[`source-${datasetId}`])
          continue;
        if (!availableDatasets.some((s) => s.id === datasetId)) continue;
        await resolveDataset(datasetId);
      }
    }

    void resolveAll();
    return () => {
      cancelled = true;
    };
  }, [attachedDatasetIds, availableDatasets]);
}
