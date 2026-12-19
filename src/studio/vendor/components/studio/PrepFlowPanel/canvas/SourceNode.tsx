"use client";
import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Database, FileText, RefreshCw, Trash2 } from "lucide-react";
import { usePrepFlowStore } from "../../../../lib/ml/preprocessing/prepFlowStore";
import { useDatasetStore } from "../../../../lib/dataHub/store/datasetStore";
import { refreshAttachedDataset } from "../../../../hooks/use-attached-datasets-bridge";
import { askConfirm } from "@/lib/askDialogs";
import type {
  PrepFlowNode,
  SourceNodeData,
} from "../../../../lib/ml/preprocessing/graph/types";

/** Always-present, undeletable node for a dataset attached to this workflow (PLAN §3.1) — one
 *  per entry in `attachedDatasetIds`, created/removed only via the DatasetBrowserPanel sidebar,
 *  never from the canvas itself (PrepFlowCanvas.tsx's onNodesChange blocks removing these).
 *  memo()-wrapped, and the availableDatasets selector resolves down to just this node's own
 *  source (a stable object reference, not the whole array) so it only re-renders when ITS OWN
 *  source data actually changes. */
export const SourceNode = memo(function SourceNode({
  id,
  data,
  selected,
}: NodeProps<PrepFlowNode & { data: SourceNodeData }>) {
  const result = usePrepFlowStore((s) => s.nodeResults[id]);
  const source = usePrepFlowStore((s) =>
    s.availableDatasets.find((ds) => ds.id === data.datasetId),
  );
  const setAddingAfter = usePrepFlowStore((s) => s.setAddingAfter);
  const detachDataset = usePrepFlowStore((s) => s.detachDataset);
  // The version this node read, against the dataset's current one: a result saved as a new version (here, or by Transform) leaves the node on the version it started from, and says so.
  const read = result?.status === "ok" ? result.version : undefined;
  const currentVersionId = source?.versionId;
  const currentNumber = useDatasetStore((s) =>
    currentVersionId ? s.versions[currentVersionId]?.versionNumber : undefined,
  );
  const newerAvailable =
    !!read && !!currentVersionId && read.id !== currentVersionId;

  return (
    <div
      className={`group w-[242px] rounded-xl border bg-studio-panel px-3 py-2 shadow-sm ${selected ? "border-primary" : "border-studio-border"}`}
    >
      <div className="flex items-center gap-1.5">
        {source?.sourceKind === "databaseQuery" ? (
          <Database className="h-3.5 w-3.5 flex-shrink-0 text-sky-600" />
        ) : (
          <FileText className="h-3.5 w-3.5 flex-shrink-0 text-sky-600" />
        )}
        <span
          className="truncate text-xs font-semibold"
          title={data.datasetName}
        >
          {data.datasetName}
        </span>
        <div className="ml-auto flex flex-shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              refreshAttachedDataset(data.datasetId);
            }}
            title="Refresh data"
            aria-label="Refresh data"
            className="text-muted-foreground hover:text-foreground"
          >
            <RefreshCw className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void askConfirm(`Any steps built on it will need to be set up again. The dataset itself stays in the Data Hub.`, {
                title: `Remove “${data.datasetName}” from this PrepFlow?`,
                kind: "danger",
                okLabel: "Remove",
              }).then((ok) => {
                if (ok) detachDataset(data.datasetId);
              });
            }}
            title="Remove from PrepFlow"
            aria-label="Remove dataset from this flow"
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Source</p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {result?.status === "ok" &&
          `${result.df.rowCount.toLocaleString()} rows · ${result.df.columns.length} cols${read?.number ? ` · v${read.number}` : ""}`}
        {result?.status === "error" && (
          <span className="text-destructive">{result.error}</span>
        )}
        {!result && "Loading…"}
      </p>
      {newerAvailable && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            refreshAttachedDataset(data.datasetId);
          }}
          title="The dataset has a newer version than the one this workflow read. Click to read it; steps built on this source are then worked out from it."
          className="mt-1 w-full rounded border border-warning/50 bg-warning/10 px-1.5 py-0.5 text-left text-[10px] text-warning hover:bg-warning/20"
        >
          {currentNumber
            ? `v${currentNumber} is newer`
            : "A newer version exists"}{" "}
          · read it
        </button>
      )}
      <Handle
        type="source"
        position={Position.Right}
        id="output"
        style={{ width: 12, height: 12, borderWidth: 2 }}
        className="!border-sky-300 !bg-sky-500"
      />
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setAddingAfter(id);
        }}
        className="nodrag mt-3 flex w-full items-center justify-center gap-1.5 rounded-md border px-2 py-2 text-xs text-primary hover:bg-primary/5"
      >
        Add step after this
      </button>
    </div>
  );
});
