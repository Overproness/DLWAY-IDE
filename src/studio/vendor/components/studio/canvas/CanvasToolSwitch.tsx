"use client";

// The two-button switch between the select tool and the hand (canvasTool.ts), as it appears on a
// canvas: on its own in a toolbar the canvas already has, or as a small floating panel.

import { Panel, useStore, type PanelPosition } from "@xyflow/react";
import { Hand, MousePointer2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { setCanvasTool, useCanvasTool, useCanvasToolShortcuts, type CanvasTool } from "./canvasTool";

const TOOLS: { id: CanvasTool; label: string; hint: string; Icon: typeof Hand }[] = [
  { id: "select", label: "Select tool", hint: "Select (V), drag on the canvas to select what the box touches. Hold Space, or use the middle mouse button, to move the canvas.", Icon: MousePointer2 },
  { id: "pan", label: "Hand tool", hint: "Hand (H), drag to move the canvas. Shift-drag still draws a selection box.", Icon: Hand },
];

export function CanvasToolSwitch({ className }: { className?: string }) {
  const tool = useCanvasTool();
  return (
    <div role="group" aria-label="Pointer tool" className={cn("flex shrink-0 items-center gap-0.5", className)}>
      {TOOLS.map(({ id, label, hint, Icon }) => (
        <button
          key={id}
          type="button"
          aria-pressed={tool === id}
          aria-label={label}
          title={hint}
          onClick={() => setCanvasTool(id)}
          className={cn(
            "grid h-7 w-7 shrink-0 place-items-center rounded-[7px] transition-colors",
            tool === id ? "bg-primary/[0.14] text-primary" : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
          )}
        >
          <Icon aria-hidden className="h-3.5 w-3.5" />
        </button>
      ))}
    </div>
  );
}

/** The switch as a floating panel in a corner of a canvas, with the V and H shortcuts. It goes
 *  inside `<ReactFlow>`. */
export function CanvasToolPanel({ position = "top-left" }: { position?: PanelPosition }) {
  const canvas = useStore((state) => state.domNode);
  useCanvasToolShortcuts(canvas);
  return (
    <Panel position={position} className="!m-2.5">
      <CanvasToolSwitch className="rounded-[10px] border border-studio-border bg-studio-panel p-0.5 shadow-sm" />
    </Panel>
  );
}
