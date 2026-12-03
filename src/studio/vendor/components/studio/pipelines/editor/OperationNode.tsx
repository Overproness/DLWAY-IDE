"use client";
import { memo } from "react";
import { Handle, Position, useNodeConnections, useNodeId, type NodeProps } from "@xyflow/react";
import { ListOrdered, OctagonPause, Settings2, ShieldCheck, SlidersHorizontal, StickyNote, Timer } from "lucide-react";
import { getOperationAdapter, portsOf } from "@/lib/pipelines/adapters/registry";
import type { OperationNodeData } from "./graphMapping";
import { operationLabel, PORT_LABELS } from "@/lib/pipelines/operations/operationInfo";
import { summarizeNode } from "./nodeSummary";
import { useNodeActions } from "./nodeActions";

function formatLimit(ms: number): string {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} s`;
  const minutes = ms / 60_000;
  return minutes >= 120 ? `${+(minutes / 60).toFixed(1)} h` : `${+minutes.toFixed(1)} min`;
}

interface OperationNodeProps extends NodeProps {
  data: OperationNodeData;
}

/** One generic node component for every operation kind. Handles are rendered from the adapter's
 *  own registered inputPorts/outputPorts (looked up by operationId), so a node with zero input
 *  ports (dataHub.readDataset) simply has no target handle at all; a node with several labels them,
 *  so two edges into the same node can't be mixed up. */
export const OperationNode = memo(function OperationNode({ data, selected }: OperationNodeProps) {
  const adapter = getOperationAdapter(data.operationId);
  const label = operationLabel(data.operationId);
  const unknown = !adapter;
  const connectedPorts = useNodeConnections({ handleType: "target" }).map((c) => c.targetHandle ?? "primary");
  const summaryLines = summarizeNode(data, connectedPorts);
  const ports = portsOf(data.operationId, data.config);
  const inputPorts = ports?.inputs ?? [];
  const labelPorts = inputPorts.length > 1;
  const outputPorts = ports?.outputs ?? [];
  const labelOutputs = outputPorts.length > 1;
  const boundCount = Object.keys(data.parameterBindings ?? {}).length;
  const nodeId = useNodeId();
  const actions = useNodeActions();

  return (
    <div className={`w-[200px] rounded-lg border-2 bg-studio-panel shadow-sm ${selected ? "border-primary" : "border-studio-border"}`}>
      {inputPorts.map((port, i, all) => (
        <Handle
          key={port.name}
          type="target"
          position={Position.Left}
          id={port.name}
          style={{ top: `${((i + 1) / (all.length + 1)) * 100}%`, width: 12, height: 12, borderWidth: 2 }}
          className="!border-slate-400 !bg-slate-200 dark:!bg-slate-600"
        />
      ))}
      {labelPorts &&
        inputPorts.map((port, i, all) => (
          <span
            key={port.name}
            className="pointer-events-none absolute left-3 -translate-y-1/2 text-[9px] text-muted-foreground"
            style={{ top: `${((i + 1) / (all.length + 1)) * 100}%` }}
          >
            {PORT_LABELS[port.name] ?? port.name}
          </span>
        ))}

      <div className="flex items-center gap-1.5 border-b border-studio-border px-2 py-1.5">
        <span
          className={`h-2 w-2 flex-shrink-0 rounded-full ${unknown ? "bg-destructive" : "bg-success"}`}
          title={unknown ? `Unknown operation "${data.operationId}"` : label}
        />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold" title={label}>
          {label}
        </span>
      </div>
      <div className={`space-y-0.5 px-2 py-1.5 ${labelPorts ? "pl-9" : ""} ${labelOutputs ? "pr-10" : ""}`}>
        {summaryLines.map((line, i) => (
          <p key={i} className={i === 0 ? "truncate text-[11px] font-medium" : "truncate text-[10px] text-muted-foreground"} title={line}>
            {line}
          </p>
        ))}
        <button
          type="button"
          className="nodrag nopan flex items-center gap-0.5 rounded text-[9px] text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-1 focus-visible:outline-primary"
          aria-label={`Open settings for ${label}`}
          title="Open this step's settings (or double-click the step)"
          onClick={(e) => {
            e.stopPropagation();
            if (nodeId) actions?.openSettings(nodeId);
          }}
        >
          <Settings2 className="h-2.5 w-2.5" /> double-click to configure
        </button>
        {data.timeoutMs !== undefined && (
          <span className="flex items-center gap-0.5 text-[9px] text-muted-foreground" title="The step is stopped, and the run fails, if it runs longer than this">
            <Timer className="h-2.5 w-2.5" /> limit {formatLimit(data.timeoutMs)}
          </span>
        )}
        {data.comment && (
          <p className="flex items-start gap-0.5 text-[9px] leading-snug text-amber-700 dark:text-amber-400" title={data.comment} data-step-note>
            <StickyNote className="mt-px h-2.5 w-2.5 shrink-0" /> <span className="line-clamp-2">{data.comment}</span>
          </p>
        )}
        {(data.runAfter?.length ?? 0) > 0 && (
          <span className="flex items-center gap-0.5 text-[9px] text-muted-foreground" title="This step waits for these steps to finish first">
            <ListOrdered className="h-2.5 w-2.5" /> runs after {data.runAfter!.length} step{data.runAfter!.length === 1 ? "" : "s"}
          </span>
        )}
        {data.onFailure && (
          <span className="flex items-center gap-0.5 text-[9px] text-muted-foreground" title="If this step fails, the run carries on without it">
            <ShieldCheck className="h-2.5 w-2.5" /> carries on if it fails
          </span>
        )}
        {data.breakpoint && (
          <span className="flex items-center gap-0.5 text-[9px] text-destructive" title="The run stops before this step">
            <OctagonPause className="h-2.5 w-2.5" /> breakpoint
          </span>
        )}
        {boundCount > 0 && (
          <span className="flex items-center gap-0.5 text-[9px] text-primary" title="Some settings of this step come from the pipeline's parameters">
            <SlidersHorizontal className="h-2.5 w-2.5" /> {boundCount} from parameter{boundCount === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {labelOutputs &&
        outputPorts.map((port, i, all) => (
          <span
            key={port.name}
            className="pointer-events-none absolute right-3 -translate-y-1/2 text-[9px] text-muted-foreground"
            style={{ top: `${((i + 1) / (all.length + 1)) * 100}%` }}
          >
            {PORT_LABELS[port.name] ?? port.name}
          </span>
        ))}
      {outputPorts.map((port, i, all) => (
        <Handle
          key={port.name}
          type="source"
          position={Position.Right}
          id={port.name}
          style={{ top: `${((i + 1) / (all.length + 1)) * 100}%`, width: 12, height: 12, borderWidth: 2 }}
          className="!border-slate-400 !bg-slate-500"
        />
      ))}
    </div>
  );
});
