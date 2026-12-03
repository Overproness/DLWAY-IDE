"use client";
// The things on the canvas that are not steps: an annotation (a coloured box with text), a group of steps collapsed into one box (with the wires that cross its edge as its ports), and the frame drawn round an
// expanded group. They are drawn from the working copy's canvas objects (lib/pipelines/canvasObjects.ts) and do nothing when the pipeline runs.
import { memo } from "react";
import { Handle, NodeResizer, Position, type NodeProps } from "@xyflow/react";
import { ChevronsDownUp, ChevronsUpDown, Layers, Trash2, Ungroup } from "lucide-react";
import { ANNOTATION_COLORS, type AnnotationColor, type BoxPort } from "@/lib/pipelines/canvasObjects";
import { PORT_LABELS } from "@/lib/pipelines/operations/operationInfo";

const COLOR_CLASS: Record<AnnotationColor, string> = {
  yellow: "bg-yellow-200/80 border-yellow-500/60 text-yellow-950",
  blue: "bg-sky-200/80 border-sky-500/60 text-sky-950",
  green: "bg-emerald-200/80 border-emerald-500/60 text-emerald-950",
  pink: "bg-pink-200/80 border-pink-500/60 text-pink-950",
  grey: "bg-slate-200/80 border-slate-500/60 text-slate-900",
};

export interface AnnotationNodeData extends Record<string, unknown> {
  text: string;
  color: AnnotationColor;
  onChange: (patch: { text?: string; color?: AnnotationColor }) => void;
  onResize: (size: { width: number; height: number }) => void;
  onRemove: () => void;
}

export const AnnotationNode = memo(function AnnotationNode({ data, selected }: NodeProps & { data: AnnotationNodeData }) {
  return (
    <div className={`flex h-full w-full flex-col rounded-md border p-1.5 shadow-sm ${COLOR_CLASS[data.color]}`} data-annotation>
      <NodeResizer isVisible={selected} minWidth={80} minHeight={40} onResizeEnd={(_, size) => data.onResize({ width: Math.round(size.width), height: Math.round(size.height) })} />
      <textarea
        aria-label="Annotation"
        className="nodrag nopan min-h-0 w-full flex-1 resize-none bg-transparent text-xs outline-none placeholder:text-current/50"
        placeholder="Write a note…"
        value={data.text}
        onChange={(e) => data.onChange({ text: e.target.value })}
      />
      {selected && (
        <div className="nodrag nopan mt-1 flex items-center gap-1">
          {ANNOTATION_COLORS.map((c) => (
            <button key={c} type="button" aria-label={`Colour ${c}`} className={`h-3.5 w-3.5 rounded-full border ${COLOR_CLASS[c]} ${c === data.color ? "ring-2 ring-primary" : ""}`} onClick={() => data.onChange({ color: c })} />
          ))}
          <button type="button" aria-label="Delete annotation" className="ml-auto text-current/70 hover:text-destructive" onClick={data.onRemove}>
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>
  );
});

export interface GroupBoxData extends Record<string, unknown> {
  groupId: string;
  name: string;
  size: number;
  inputs: BoxPort[];
  outputs: BoxPort[];
  /** What each port stands for, for its label: "Read orders · data". */
  labelOf: (port: BoxPort) => string;
  onRename: (name: string) => void;
  onExpand: () => void;
  onUngroup: () => void;
}

/** A group of steps drawn as one box. Its ports are the wires that cross the group's edge. */
export const GroupBoxNode = memo(function GroupBoxNode({ data, selected }: NodeProps & { data: GroupBoxData }) {
  const rows = Math.max(data.inputs.length, data.outputs.length, 1);
  return (
    <div className={`w-[220px] rounded-lg border-2 border-dashed bg-studio-panel shadow-sm ${selected ? "border-primary" : "border-primary/50"}`} data-group-box={data.groupId} style={{ minHeight: 56 + rows * 16 }}>
      {data.inputs.map((port, i, all) => (
        <Handle key={port.handle} type="target" position={Position.Left} id={port.handle} title={data.labelOf(port)} style={{ top: `${((i + 1) / (all.length + 1)) * 100}%`, width: 12, height: 12, borderWidth: 2 }} className="!border-slate-400 !bg-slate-200 dark:!bg-slate-600" />
      ))}
      <div className="flex items-center gap-1.5 border-b border-studio-border px-2 py-1.5">
        <Layers className="h-3.5 w-3.5 text-primary" />
        <input
          aria-label="Group name"
          className="nodrag nopan min-w-0 flex-1 bg-transparent text-xs font-semibold outline-none"
          value={data.name}
          onChange={(e) => data.onRename(e.target.value)}
        />
      </div>
      <div className="px-2 py-1.5">
        <p className="text-[11px] text-muted-foreground">{data.size} steps collapsed</p>
        <div className="nodrag nopan mt-1 flex items-center gap-2">
          <button type="button" className="flex items-center gap-0.5 text-[10px] text-muted-foreground hover:text-foreground" onClick={data.onExpand}>
            <ChevronsUpDown className="h-3 w-3" /> Expand
          </button>
          <button type="button" className="flex items-center gap-0.5 text-[10px] text-muted-foreground hover:text-foreground" onClick={data.onUngroup}>
            <Ungroup className="h-3 w-3" /> Ungroup
          </button>
        </div>
      </div>
      {data.outputs.map((port, i, all) => (
        <Handle key={port.handle} type="source" position={Position.Right} id={port.handle} title={data.labelOf(port)} style={{ top: `${((i + 1) / (all.length + 1)) * 100}%`, width: 12, height: 12, borderWidth: 2 }} className="!border-slate-400 !bg-slate-500" />
      ))}
      {(data.inputs.length > 1 || data.outputs.length > 1) &&
        [...data.inputs.map((p, i, all) => ({ p, i, n: all.length, side: "left" as const })), ...data.outputs.map((p, i, all) => ({ p, i, n: all.length, side: "right" as const }))].map(({ p, i, n, side }) => (
          <span key={p.handle} className={`pointer-events-none absolute -translate-y-1/2 text-[9px] text-muted-foreground ${side === "left" ? "left-3" : "right-3"}`} style={{ top: `${((i + 1) / (n + 1)) * 100}%` }}>
            {PORT_LABELS[p.port] ?? p.port}
          </span>
        ))}
    </div>
  );
});

export interface GroupFrameData extends Record<string, unknown> {
  groupId: string;
  name: string;
  onRename: (name: string) => void;
  onCollapse: () => void;
  onUngroup: () => void;
}

/** The dashed frame round the steps of an expanded group, with its name and the button that folds it up. */
export const GroupFrameNode = memo(function GroupFrameNode({ data }: NodeProps & { data: GroupFrameData }) {
  return (
    <div className="pointer-events-none h-full w-full rounded-xl border-2 border-dashed border-primary/40 bg-primary/[0.04]" data-group-frame={data.groupId}>
      <div className="pointer-events-auto flex items-center gap-2 px-2 py-1">
        <Layers className="h-3 w-3 text-primary" />
        <input aria-label="Group name" className="nodrag nopan w-40 bg-transparent text-[11px] font-semibold outline-none" value={data.name} onChange={(e) => data.onRename(e.target.value)} />
        <button type="button" className="nodrag nopan flex items-center gap-0.5 text-[10px] text-muted-foreground hover:text-foreground" onClick={data.onCollapse}>
          <ChevronsDownUp className="h-3 w-3" /> Collapse
        </button>
        <button type="button" className="nodrag nopan flex items-center gap-0.5 text-[10px] text-muted-foreground hover:text-foreground" onClick={data.onUngroup}>
          <Ungroup className="h-3 w-3" /> Ungroup
        </button>
      </div>
    </div>
  );
});
