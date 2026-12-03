// The canvas's node types. A layer is one card — badge, name, a mono line of its configuration,
// and on the right what it produces: output shape over parameter count. Comments and group boxes
// are annotations: drawn on the canvas, never part of the model.
//
// Everything a card shows arrives in `data`, already worked out by the canvas (BuilderCanvas.tsx),
// so a card re-renders only when what it shows changes.

import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { AlertTriangle, Database, Lock, ScanLine } from "lucide-react";
import { xrayTint } from "./XrayViews";
import { cn } from "@/lib/utils";
import { formatCompact } from "../datahub/ui/format";
import { getLayerDef } from "./layerRegistry";
import { NODE_WIDTH } from "./nodeMeta";
import type { SharedDataset } from "./types";
import { LayerBadge } from "./ui";

export interface BuilderNodeFlowData extends Record<string, unknown> {
  nodeType: string;
  title: string;
  summary: string;
  /** Output shape and parameter count — null for a layer no Input reaches, where neither means anything. */
  shape: string | null;
  params: number | null;
  problem: "error" | "warning" | null;
  /** The layer is frozen: its weights are kept as they are while the model trains. */
  frozen?: boolean;
  /** Drawn in a preview of a proposal that is not applied yet: a layer the edit would add (dashed, marked new). */
  ghost?: boolean;
  /** Drawn in a preview of a proposal: a layer whose settings the edit would change. */
  changed?: boolean;
  /** Why this layer keeps the design from being carried to another runtime; unset when it does not. */
  unportable?: string;
  /** What the browser does with this layer: leaves it out of the model it trains, or builds a stand-in for it. */
  build?: "skipped" | "placeholder";
  /** A Hugging Face model whose weights are not trained, drawn with a band: "FROZEN BACKBONE". */
  band?: string;
  /** A line under the shape where a layer has no parameter count to show (an adapter's share of its model). */
  note?: string;
  /** The X-ray view: how large this layer's gradient is among the layers (a level for the tint, its norm in words) and the worst thing found about it. */
  xrayLevel?: number | null;
  xrayText?: string;
  xrayFinding?: "error" | "warning" | "info" | null;
  /** Only set on Input layers, for the dataset preview. */
  dataset?: SharedDataset | null;
  /** Group boxes only. */
  width?: number;
  height?: number;
}

type BuilderNodeProps = NodeProps & { data: BuilderNodeFlowData };

const HANDLE_CLASS =
  "!h-[11px] !w-[11px] !min-h-0 !min-w-0 !rounded-full !border-[1.5px] !border-muted-foreground/45 !bg-card transition-colors group-hover:!border-primary/80 hover:!bg-primary";

function Ports({ type, count }: { type: "target" | "source"; count: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <Handle
          key={index}
          type={type}
          id={String(index)}
          position={type === "target" ? Position.Top : Position.Bottom}
          style={{ left: `${((index + 1) / (count + 1)) * 100}%` }}
          className={HANDLE_CLASS}
        />
      ))}
    </>
  );
}

export const LayerNode = memo(function LayerNode({ data, selected }: BuilderNodeProps) {
  const def = getLayerDef(data.nodeType);
  return (
    <div
      style={{ width: NODE_WIDTH, ...(data.xrayLevel !== undefined ? { backgroundImage: data.xrayLevel === null ? undefined : `linear-gradient(${xrayTint(data.xrayLevel)}, ${xrayTint(data.xrayLevel)})` } : null) }}
      title={data.xrayText}
      className={cn(
        "group relative rounded-[10px] border bg-card text-foreground transition-[border-color,box-shadow]",
        data.ghost && "border-dashed border-primary/70 bg-primary/[0.06]",
        data.changed && !data.ghost && "border-hub-warn/70 ring-2 ring-hub-warn/30",
        selected
          ? "border-primary shadow-[0_0_0_4px_hsl(var(--primary)/0.14)]"
          : data.ghost || data.changed
            ? ""
            : data.problem === "error"
            ? "border-hub-danger/60"
            : "border-border shadow-[0_1px_2px_hsl(240_20%_4%/0.06)] hover:border-foreground/25",
      )}
    >
      {/* A layer this build does not know still keeps one port each way, so its edges stay drawn. */}
      <Ports type="target" count={def ? def.inputs : 1} />
      {data.band && (
        <span className="pointer-events-none absolute -top-[9px] left-3 rounded-[5px] border border-primary/40 bg-background px-1.5 font-mono text-[9px] font-semibold uppercase leading-[16px] tracking-[0.1em] text-primary">{data.band}</span>
      )}
      <div className="flex items-center gap-2.5 px-2.5 py-2">
        <LayerBadge type={data.nodeType} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className={cn("truncate text-[12.5px] font-semibold leading-[1.25]", data.build === "skipped" && "line-through decoration-hub-danger/60")}>{data.title}</span>
            {data.build && (
              <span
                title={data.build === "skipped" ? "TF.js has no such layer, so the model trains without it." : "TF.js has no such layer, so the browser builds a plain Dense layer in its place."}
                className={cn(
                  "shrink-0 rounded-[4px] border px-1 font-mono text-[8.5px] font-semibold uppercase leading-[14px] tracking-[0.06em]",
                  data.build === "skipped" ? "border-hub-danger/45 bg-hub-danger/[0.1] text-hub-danger" : "border-hub-warn/45 bg-hub-warn/[0.1] text-hub-warn",
                )}
              >
                {data.build === "skipped" ? "not built" : "placeholder"}
              </span>
            )}
            {data.ghost && <span className="shrink-0 rounded-[4px] border border-primary/45 bg-primary/[0.1] px-1 font-mono text-[8.5px] font-semibold uppercase leading-[14px] tracking-[0.06em] text-primary">new</span>}
            {data.changed && !data.ghost && <span className="shrink-0 rounded-[4px] border border-hub-warn/45 bg-hub-warn/[0.1] px-1 font-mono text-[8.5px] font-semibold uppercase leading-[14px] tracking-[0.06em] text-hub-warn">changed</span>}
            {data.frozen && <Lock aria-label="Frozen" className="h-3 w-3 shrink-0 text-primary" />}
            {data.xrayFinding && (
              <ScanLine aria-label={`The X-ray found ${data.xrayFinding === "error" ? "an error" : data.xrayFinding === "warning" ? "a warning" : "something worth knowing"} here`} className={cn("h-3 w-3 shrink-0", data.xrayFinding === "error" ? "text-hub-danger" : data.xrayFinding === "warning" ? "text-hub-warn" : "text-muted-foreground")} />
            )}
            {data.unportable && (
              <span
                title={data.unportable}
                aria-label={`Browser only: ${data.unportable}`}
                className="shrink-0 rounded-[4px] border border-hub-warn/45 bg-hub-warn/[0.1] px-1 font-mono text-[8.5px] font-semibold uppercase leading-[14px] tracking-[0.06em] text-hub-warn"
              >
                browser only
              </span>
            )}
            {data.problem && (
              <AlertTriangle aria-label={data.problem === "error" ? "Has an error" : "Has a warning"} className={cn("h-3 w-3 shrink-0", data.problem === "error" ? "text-hub-danger" : "text-hub-warn")} />
            )}
          </div>
          <div className="mt-[3px] truncate font-mono text-[10.5px] leading-[1.25] text-muted-foreground">{data.summary}</div>
        </div>
        {data.shape && (
          <div className="shrink-0 text-right font-mono leading-[1.25]">
            <div
              title={data.shape === "?" ? "Depends on an earlier problem" : undefined}
              className={cn("text-[10.5px]", data.shape === "?" ? "text-muted-foreground" : selected ? "text-primary" : "text-foreground/75")}
            >
              {data.shape}
            </div>
            {!!data.params && <div className="mt-[3px] text-[10px] text-muted-foreground/90">{formatCompact(data.params)}</div>}
            {!data.params && data.note && <div className="mt-[3px] text-[10px] text-muted-foreground/90">{data.note}</div>}
          </div>
        )}
      </div>
      <Ports type="source" count={def ? def.outputs : 1} />
      {data.dataset && <DatasetPreview dataset={data.dataset} />}
    </div>
  );
});

/** What the bound dataset holds, shown beside an Input layer while it is hovered. */
function DatasetPreview({ dataset }: { dataset: SharedDataset }) {
  const headers = dataset.headers.slice(0, 6);
  return (
    <div
      className="nodrag pointer-events-none absolute left-full top-[-6px] z-50 ml-3 hidden w-[320px] rounded-[10px] border border-border bg-popover p-3 shadow-xl group-hover:block"
      role="tooltip"
    >
      <div className="mb-2 flex items-center gap-1.5">
        <Database aria-hidden className="h-3 w-3 shrink-0 text-primary" />
        <span className="truncate text-xs font-semibold text-foreground">{dataset.name}</span>
        <span className="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground">
          {dataset.records.length.toLocaleString()} × {dataset.headers.length}
        </span>
      </div>
      <div className="overflow-hidden rounded-md border border-border/70">
        <table className="w-full table-fixed font-mono text-[9.5px]">
          <thead>
            <tr className="bg-foreground/[0.04] text-left text-muted-foreground">
              {headers.map((header) => (
                <th key={header} className="truncate px-1.5 py-1 font-medium">
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {dataset.records.slice(0, 3).map((record, index) => (
              <tr key={index} className="border-t border-border/50 text-foreground/75">
                {headers.map((header) => (
                  <td key={header} className="truncate px-1.5 py-[3px]">
                    {String(record[header] ?? "")}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {dataset.headers.length > headers.length && (
        <p className="mt-1.5 font-mono text-[9.5px] text-muted-foreground">+{dataset.headers.length - headers.length} more columns</p>
      )}
    </div>
  );
}

/** A comment: text on the canvas. */
export const NoteNode = memo(function NoteNode({ data, selected }: BuilderNodeProps) {
  return (
    <div
      style={{ width: NODE_WIDTH }}
      className={cn(
        "rounded-[10px] border border-dashed px-3 py-2 transition-colors",
        selected ? "border-primary bg-primary/[0.07]" : "border-foreground/25 bg-foreground/[0.03] hover:border-foreground/40",
      )}
    >
      <span className="block font-mono text-[9.5px] uppercase tracking-[0.12em] text-muted-foreground">note</span>
      <p className="mt-1 line-clamp-6 whitespace-pre-wrap break-words text-[12px] leading-snug text-foreground/85">{data.summary}</p>
    </div>
  );
});

/** A group box: a labelled frame behind the layers it gathers. Only its label takes the pointer,
 *  so the canvas inside it still pans and the layers on it still select. */
export const FrameNode = memo(function FrameNode({ data, selected }: BuilderNodeProps) {
  return (
    <div
      style={{ width: data.width, height: data.height }}
      className={cn("rounded-[14px] border border-dashed transition-colors", selected ? "border-primary/80 bg-primary/[0.05]" : "border-foreground/20 bg-foreground/[0.02]")}
    >
      <span
        className={cn(
          "pointer-events-auto inline-block max-w-full cursor-grab truncate rounded-br-[10px] rounded-tl-[13px] px-2.5 py-1 font-mono text-[10.5px] uppercase tracking-[0.1em] active:cursor-grabbing",
          selected ? "bg-primary/[0.16] text-primary" : "bg-foreground/[0.06] text-muted-foreground",
        )}
      >
        {data.title}
      </span>
    </div>
  );
});
