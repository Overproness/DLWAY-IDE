"use client";
import { Loader2 } from "lucide-react";
import { usePrepFlowStore } from "../../../lib/ml/preprocessing/prepFlowStore";

import {
  sourceDatasetIdsFeeding,
  resolveDisplayNodeId,
} from "../../../lib/ml/preprocessing/graph/graphUtils";

const STATUS_LABEL: Record<string, string> = {
  idle: "Ready",
  running: "Running…",
  done: "Ready",
  error: "Error",
};

/** Counts and execution scope of the selected result or last successful step. */
export function StatusBar() {
  const graph = usePrepFlowStore((s) => s.graph);
  const selectedNodeId = usePrepFlowStore((s) => s.selectedNodeId);
  const nodeResults = usePrepFlowStore((s) => s.nodeResults);
  const runStatus = usePrepFlowStore((s) => s.runStatus);

  const displayNodeId = resolveDisplayNodeId(
    graph,
    selectedNodeId,
    nodeResults,
  );
  const result = displayNodeId ? nodeResults[displayNodeId] : undefined;
  const shown = result?.status === "ok" ? result.df : null;
  const realRowCount = shown?.rowCount ?? 0;
  const datasets = usePrepFlowStore((s) => s.availableDatasets);
  const feeding =
    displayNodeId && graph
      ? sourceDatasetIdsFeeding(graph.nodes, graph.edges, displayNodeId)
      : [];
  const isSampled = feeding.some((id) =>
    datasets.some(
      (source) =>
        source.id === id && source.queryBacked && source.access !== "cursor",
    ),
  );

  return (
    <div className="flex h-8 flex-shrink-0 items-center gap-4 border-t border-studio-border bg-studio-panel px-3 text-xs text-muted-foreground">
      <span>
        {realRowCount.toLocaleString()} row{realRowCount === 1 ? "" : "s"}
      </span>
      <span>
        {shown?.columns.length ?? 0} column
        {(shown?.columns.length ?? 0) === 1 ? "" : "s"}
      </span>
      <span className={isSampled ? "text-warning" : ""}>
        {isSampled ? "Incomplete database preview" : "Full dataset"}
      </span>
      <span className="ml-auto flex items-center gap-1.5">
        {runStatus === "running" && (
          <Loader2 className="h-3 w-3 animate-spin" />
        )}
        {STATUS_LABEL[runStatus] ?? runStatus}
      </span>
    </div>
  );
}
