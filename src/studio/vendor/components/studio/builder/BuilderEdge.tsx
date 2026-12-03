// A connection between two layers. It carries what flows through it: the tensor's shape, written at its midpoint on hover, always when something is wrong with it,
// and always when the canvas is set to show every shape. A connection that cannot work turns red (an error) or amber (a warning), and the mark at its middle is a
// button that says why and offers the fixes (shapes/). Hovering also offers the two things you do to a connection: put a layer on it, or remove it. The canvas hands
// all of it in through `data`, along with whether the graph can be edited at all.

import { useState } from "react";
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from "@xyflow/react";
import { AlertTriangle, Plus, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { NODE_WIDTH, ROW_GAP } from "./nodeMeta";

/** One thing wrong with a connection, ready to show: the words, and what each fix does when pressed. */
export interface EdgeIssueView {
  id: string;
  severity: "error" | "warning";
  message: string;
  detail?: string;
  fixes: { label: string; apply: () => void }[];
}

/** What a connection shows of the shape engine's report. */
export interface EdgeShapeView {
  /** `13×13×32`, or null when the engine has no shape for what flows here. */
  shape: string | null;
  severity?: "error" | "warning";
  issues: EdgeIssueView[];
}

export interface BuilderEdgeData extends Record<string, unknown> {
  editable: boolean;
  onDelete: (id: string) => void;
  onInsert: (id: string) => void;
  /** The canvas shows every connection's shape, not only the hovered and the broken. */
  showShapes?: boolean;
  info?: EdgeShapeView;
}

const CONTROL_CLASS =
  "grid h-[18px] w-[18px] place-items-center rounded-full border border-border bg-card text-muted-foreground shadow-sm transition-colors";

/** A connection that skips rows within its own column — a residual connection — would run straight
 *  down behind the layers it skips. It bows out beside the column instead, on the side its target
 *  port is on, so it reads as the separate path it is. Returns the path and its midpoint. */
function skipPath(sourceX: number, sourceY: number, targetX: number, targetY: number): [string, number, number] {
  const bow = (NODE_WIDTH / 2 + 64) * (targetX >= sourceX ? 1 : -1);
  const rise = (targetY - sourceY) / 4;
  const path = `M ${sourceX},${sourceY} C ${sourceX + bow},${sourceY + rise} ${targetX + bow},${targetY - rise} ${targetX},${targetY}`;
  return [path, (sourceX + targetX) / 2 + bow * 0.75, (sourceY + targetY) / 2];
}

const STROKE = {
  error: "var(--hub-danger)",
  warning: "var(--hub-warn)",
};

export function BuilderEdge({ id, data, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, selected, markerEnd }: EdgeProps) {
  const [hovered, setHovered] = useState(false);
  const [open, setOpen] = useState(false);
  const skips = Math.abs(targetX - sourceX) < NODE_WIDTH / 2 && targetY - sourceY > ROW_GAP * 1.5;
  const [path, labelX, labelY] = skips ? skipPath(sourceX, sourceY, targetX, targetY) : getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const edge = data as BuilderEdgeData | undefined;
  const info = edge?.info;
  const severity = info?.severity;
  const lit = hovered || selected || open;
  const showLabel = !!info?.shape && (lit || edge?.showShapes || !!severity);
  const stroke = severity ? STROKE[severity] : `hsl(var(--primary) / ${lit ? 0.95 : 0.5})`;

  return (
    <>
      {/* The hover is taken from the whole edge: BaseEdge draws a wide invisible stroke over the
          thin visible one, and that stroke is what the pointer actually meets. */}
      <g onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
        <BaseEdge
          id={id}
          path={path}
          markerEnd={markerEnd}
          interactionWidth={22}
          style={{
            stroke,
            strokeWidth: lit || severity ? 2 : 1.5,
            strokeDasharray: severity === "error" ? "6 4" : undefined,
            transition: "stroke 0.12s, stroke-width 0.12s",
          }}
        />
      </g>
      {(edge?.editable || showLabel || severity) && (
        <EdgeLabelRenderer>
          <div
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: hovered || severity || open ? "all" : "none" }}
            className="nodrag nopan absolute flex items-center gap-1"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
          >
            {showLabel && (
              <span
                className={cn(
                  "rounded-[5px] border bg-card px-1.5 font-mono text-[10px] leading-[16px] shadow-sm",
                  severity === "error" ? "border-hub-danger/60 text-hub-danger" : severity === "warning" ? "border-hub-warn/60 text-hub-warn" : "border-border text-muted-foreground",
                )}
              >
                {info!.shape}
              </span>
            )}
            {info && info.issues.length > 0 && (
              <Popover open={open} onOpenChange={setOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    aria-label={`${info.issues.length === 1 ? "A problem" : `${info.issues.length} problems`} with this connection: ${info.issues[0].message}`}
                    title={info.issues[0].message}
                    className={cn(CONTROL_CLASS, severity === "error" ? "border-hub-danger/60 text-hub-danger" : "border-hub-warn/60 text-hub-warn")}
                  >
                    <AlertTriangle aria-hidden className="h-3 w-3" />
                  </button>
                </PopoverTrigger>
                <PopoverContent align="center" className="w-[340px] space-y-3 p-3">
                  {info.issues.map((issue) => (
                    <div key={issue.id}>
                      <p className="text-[12px] leading-snug text-foreground/90">{issue.message}</p>
                      {issue.detail && <p className="mt-1 text-[11px] leading-snug text-muted-foreground">{issue.detail}</p>}
                      {edge?.editable && issue.fixes.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {issue.fixes.map((fix) => (
                            <button
                              key={fix.label}
                              type="button"
                              onClick={() => {
                                setOpen(false);
                                fix.apply();
                              }}
                              className="rounded-[7px] border border-border bg-background px-2 py-1 text-[11.5px] font-medium text-foreground/90 transition-colors hover:border-primary/60 hover:text-primary"
                            >
                              {fix.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </PopoverContent>
              </Popover>
            )}
            {edge?.editable && (
              <div className={cn("flex items-center gap-1 transition-opacity", hovered ? "opacity-100" : "pointer-events-none opacity-0")}>
                <button
                  type="button"
                  title="Insert a layer here"
                  aria-label="Insert a layer on this connection"
                  tabIndex={hovered ? 0 : -1}
                  onClick={(event) => {
                    event.stopPropagation();
                    edge.onInsert(id);
                  }}
                  className={cn(CONTROL_CLASS, "hover:border-primary hover:text-primary")}
                >
                  <Plus className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  title="Remove connection"
                  aria-label="Remove this connection"
                  tabIndex={hovered ? 0 : -1}
                  onClick={(event) => {
                    event.stopPropagation();
                    edge.onDelete(id);
                  }}
                  className={cn(CONTROL_CLASS, "hover:border-hub-danger hover:text-hub-danger")}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
