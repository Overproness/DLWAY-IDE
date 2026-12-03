"use client";
import { useState } from "react";
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from "@xyflow/react";
import { X } from "lucide-react";
import { usePrepFlowStore } from "../../../../lib/ml/preprocessing/prepFlowStore";

// Registered as the "default" edge type (PrepFlowCanvas.tsx's edgeTypes) so every connection —
// none of which set an explicit `type` — picks this up automatically. Previously there was no
// way to remove a single connection short of clicking its thin 2px path exactly and pressing
// Delete/Backspace; that path-picking mechanism was already wired up (onEdgesChange -> removeEdge
// in PrepFlowCanvas.tsx) but wasn't discoverable — nodes already get a hover trash icon
// (SourceNode.tsx/StepNode.tsx's group-hover pattern), edges had no equivalent. This adds the same
// affordance: a small hover-revealed × button at the connection's midpoint.
export function DeletableEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  label,
  labelStyle,
  labelShowBg,
  labelBgStyle,
  labelBgPadding,
  labelBgBorderRadius,
}: EdgeProps) {
  const removeEdge = usePrepFlowStore((s) => s.removeEdge);
  const [hovered, setHovered] = useState(false);
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });
  // The join "no matching column names" warning already occupies the midpoint via `label` — push
  // the delete button below it instead of stacking on top when both are present.
  const buttonY = labelY + (label ? 16 : 0);

  return (
    <>
      {/* Wide, invisible hit-path — the visible stroke (2px, see PrepFlowCanvas's EDGE_STYLE) is
          too thin to reliably hover to reveal the delete button otherwise. */}
      <path
        d={edgePath}
        fill="none"
        stroke="transparent"
        strokeWidth={20}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      />
      <BaseEdge
        id={id}
        path={edgePath}
        style={style}
        markerEnd={markerEnd}
        label={label}
        labelStyle={labelStyle}
        labelShowBg={labelShowBg}
        labelBgStyle={labelBgStyle}
        labelBgPadding={labelBgPadding}
        labelBgBorderRadius={labelBgBorderRadius}
      />
      <EdgeLabelRenderer>
        <div
          style={{
            position: "absolute",
            transform: `translate(-50%, -50%) translate(${labelX}px,${buttonY}px)`,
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
              removeEdge(id);
            }}
            title="Remove connection"
            className="flex h-4 w-4 items-center justify-center rounded-full border border-studio-border bg-studio-panel text-muted-foreground hover:border-destructive hover:text-destructive"
          >
            <X className="h-2.5 w-2.5" />
          </button>
        </div>
      </EdgeLabelRenderer>
    </>
  );
}
