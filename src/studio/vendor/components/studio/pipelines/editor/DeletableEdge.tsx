"use client";
import { useState } from "react";
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from "@xyflow/react";
import { X } from "lucide-react";

export interface DeletableEdgeData extends Record<string, unknown> {
  onDelete?: (edgeId: string) => void;
  readOnly?: boolean;
}

/** A small, local, self-contained hover-delete-button edge — written fresh rather than imported
 *  from PrepFlowPanel/canvas/DeletableEdge.tsx (which reads/writes usePrepFlowStore directly) to
 *  keep this feature directory independent of PrepFlow's. The delete callback comes through the
 *  edge's own `data.onDelete` (PipelineCanvas wires this at edge-creation time) rather than a
 *  shared store, since PipelineEditor owns {nodes, edges} as plain useState. */
export function DeletableEdge({
  id,
  data,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
}: EdgeProps) {
  const [hovered, setHovered] = useState(false);
  const [edgePath, labelX, labelY] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const onDelete = (data as DeletableEdgeData | undefined)?.onDelete;
  // a wire drawn to a collapsed group's box stands for a wire inside it: it is removed by expanding the group
  const readOnly = (data as DeletableEdgeData | undefined)?.readOnly === true;

  return (
    <>
      {/* Wide, invisible hit-path — the visible stroke is too thin to reliably hover otherwise. */}
      <path d={edgePath} fill="none" stroke="transparent" strokeWidth={20} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} />
      <BaseEdge id={id} path={edgePath} style={style} markerEnd={markerEnd} />
      {!readOnly && <EdgeLabelRenderer>
        <div
          style={{
            position: "absolute",
            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            pointerEvents: "all",
            opacity: hovered ? 1 : 0,
            transition: "opacity 0.12s",
          }}
          className="nodrag nopan"
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDelete?.(id);
            }}
            title="Remove connection"
            className="flex h-4 w-4 items-center justify-center rounded-full border border-studio-border bg-studio-panel text-muted-foreground hover:border-destructive hover:text-destructive"
          >
            <X className="h-2.5 w-2.5" />
          </button>
        </div>
      </EdgeLabelRenderer>}
    </>
  );
}
