"use client";

import { useReactFlow, useViewport } from "@xyflow/react";
import { cn } from "@/lib/utils";

/** The design's "100% ⊕ ⊖" zoom control for the ERD and lineage canvases. Must render inside a
 *  ReactFlowProvider; clicking the percentage fits the diagram to the view. */
export function ZoomPill({ floating, className }: { floating?: boolean; className?: string }) {
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  const { zoom } = useViewport();
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1.5 rounded-lg border border-border px-2.5 py-1 font-mono text-[11px] text-muted-foreground",
        floating && "absolute right-3 top-3 z-10 bg-background/80 backdrop-blur",
        className,
      )}
    >
      <button type="button" onClick={() => fitView({ padding: 0.3, maxZoom: 1, duration: 200 })} title="Fit to view" className="hover:text-foreground">
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" onClick={() => zoomIn({ duration: 150 })} title="Zoom in" className="hover:text-foreground">
        ⊕
      </button>
      <button type="button" onClick={() => zoomOut({ duration: 150 })} title="Zoom out" className="hover:text-foreground">
        ⊖
      </button>
    </div>
  );
}
