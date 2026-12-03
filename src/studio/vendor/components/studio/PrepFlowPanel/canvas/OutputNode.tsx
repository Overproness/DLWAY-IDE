"use client";
import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { HardDriveDownload, Trash2 } from "lucide-react";
import { usePrepFlowStore } from "../../../../lib/ml/preprocessing/prepFlowStore";
import type { OutputNodeData } from "../../../../lib/ml/preprocessing/graph/types";

interface OutputNodeProps extends NodeProps {
  data: OutputNodeData;
}

/** Materialize marker (PLAN §6) — wire any executed node's output into one of these to flag it
 *  for "Save as Dataset". The actual materialize action lives on the node's hover toolbar /
 *  right-click menu (same as any other node) since materializing doesn't require this node type
 *  — it's here for users who prefer an explicit, visible "this is a final output" marker.
 *  Wrapped in memo() so it only re-renders when React Flow actually gives it new props (its own
 *  data/selected changed), not on every unrelated canvas-wide re-render. */
export const OutputNode = memo(function OutputNode({
  id,
  data,
  selected,
}: OutputNodeProps) {
  const removeNode = usePrepFlowStore((s) => s.removeNode);

  return (
    <div
      className={`group w-[220px] rounded-xl border border-dashed bg-studio-panel px-3 py-2 shadow-sm ${selected ? "border-primary" : "border-emerald-400"}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        id="input"
        style={{ width: 12, height: 12, borderWidth: 2 }}
        className="!border-emerald-300 !bg-emerald-500"
      />
      <div className="flex items-center gap-1.5">
        <HardDriveDownload className="h-3.5 w-3.5 flex-shrink-0 text-emerald-600" />
        <span
          className="min-w-0 flex-1 truncate text-xs font-semibold"
          title={data.name}
        >
          {data.name}
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            removeNode(id);
          }}
          aria-label="Delete output marker"
          className="nodrag flex-shrink-0 text-muted-foreground hover:text-destructive"
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {data.materializedAssetId ? "Materialized" : "Output"}
      </p>
    </div>
  );
});
