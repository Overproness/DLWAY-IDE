"use client";
import { memo, useState } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import {
  Check,
  Copy,
  MoreHorizontal,
  Pencil,
  Plus,
  Settings2,
  Trash2,
  AlertCircle,
  Circle,
  Loader2,
} from "lucide-react";
import { usePrepFlowStore } from "@/lib/ml/preprocessing/prepFlowStore";
import { getTransform } from "@/lib/ml/preprocessing/registry";
import { useCustomSteps } from "@/lib/ml/preprocessing/customSteps/store";
import { isCustomStepId } from "@/lib/ml/preprocessing/customSteps/types";
import {
  presentationFor,
  configurationSummary,
} from "@/lib/ml/preprocessing/nodePresentation";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { StepNodeData } from "@/lib/ml/preprocessing/graph/types";
import { useNodeActions } from "./NodeActionsContext";

interface StepNodeProps extends NodeProps {
  data: StepNodeData;
}
export const StepNode = memo(function StepNode({
  id,
  data,
  selected,
}: StepNodeProps) {
  const { openSettings } = useNodeActions();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");
  const running = usePrepFlowStore(
    (s) => s.runStatus === "running" && s.runningNodeId === id,
  );
  const result = usePrepFlowStore((s) => s.nodeResults[id]);
  const connected = usePrepFlowStore(
    (s) =>
      s.graph?.edges
        .filter((e) => e.target === id)
        .map((e) => e.targetHandle ?? "")
        .join("|") ?? "",
  );
  const update = usePrepFlowStore((s) => s.updateNodeData);
  const remove = usePrepFlowStore((s) => s.removeNode);
  const setAfter = usePrepFlowStore((s) => s.setAddingAfter);
  // The steps people wrote are registered a moment after the project opens, and can be deleted: this node is drawn again when they change.
  useCustomSteps((s) => s.revision);
  const transform = getTransform(data.transformId);
  if (!transform) {
    return isCustomStepId(data.transformId) ? (
      <div className="w-56 rounded-lg border border-dashed border-destructive/60 bg-card p-3 text-xs">
        <Handle type="target" position={Position.Left} id="input" />
        <div className="font-semibold text-destructive">A step of yours is missing</div>
        <div className="mt-1 text-muted-foreground">“{data.label || data.transformId}” is not in this project&apos;s steps (it was deleted, or is still loading). Add it again, or import its file, and this node works again.</div>
        <Handle type="source" position={Position.Right} id="output" />
      </div>
    ) : null;
  }
  const ui = presentationFor(transform);
  const count = connected ? connected.split("|").length : 0;
  const handles = transform.multiInput
    ? data.transformId === "join"
      ? [
          { id: "left", label: "Left" },
          { id: "right", label: "Right" },
        ]
      : Array.from({ length: count + 1 }, (_, i) => ({
          id: String(i),
          label: `Input ${i + 1}`,
        }))
    : [{ id: "input", label: "Input" }];
  const status = !data.enabled
    ? "Disabled · first input passes through"
    : running
      ? "Running"
      : data.status === "error" || result?.status === "error"
        ? "Needs attention"
        : result?.status === "ok"
          ? "Result available"
          : data.status === "not_configured"
            ? "Needs settings"
            : "Needs rerun";
  const icon = running ? (
    <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
  ) : status === "Result available" ? (
    <Check className="h-3.5 w-3.5 text-success" />
  ) : status === "Needs attention" ? (
    <AlertCircle className="h-3.5 w-3.5 text-destructive" />
  ) : (
    <Circle className="h-3 w-3 text-muted-foreground" />
  );
  const duplicate = () => {
    const state = usePrepFlowStore.getState();
    const node = state.graph?.nodes.find((n) => n.id === id);
    if (!node) return;
    state.pasteNodes(
      [
        {
          ...node,
          id: `step-${crypto.randomUUID()}`,
          position: { x: node.position.x + 40, y: node.position.y + 160 },
          data: {
            ...structuredClone(data),
            label: `${data.label ?? ui.name} copy`,
            status: Object.keys(data.params).length
              ? "configured"
              : "not_configured",
            errorMessage: undefined,
          },
          selected: false,
        },
      ],
      [],
    );
  };
  return (
    <>
      <div
        className={`w-[242px] rounded-xl border bg-studio-panel shadow-sm ${selected ? "border-primary ring-2 ring-primary/15" : "border-studio-border"} ${!data.enabled ? "opacity-60" : ""}`}
      >
        {handles.map((handle, i) => (
          <Handle
            key={handle.id}
            id={handle.id}
            type="target"
            position={Position.Left}
            title={handle.label}
            style={{
              top: `${((i + 1) / (handles.length + 1)) * 100}%`,
              width: 12,
              height: 12,
              borderWidth: 2,
            }}
            className={
              connected.split("|").includes(handle.id)
                ? "!border-success !bg-success"
                : "!border-muted-foreground !bg-studio-panel"
            }
          >
            <span className="pointer-events-none absolute right-4 top-[-3px] whitespace-nowrap rounded bg-studio-bg px-1 text-[9px] text-muted-foreground">
              {transform.multiInput ? handle.label : ""}
            </span>
          </Handle>
        ))}
        <div className="flex items-start gap-2 px-3 pb-2 pt-3">
          <span className="mt-0.5 rounded-md bg-primary/10 p-1.5 text-primary">
            <Settings2 className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="break-words text-[13px] font-semibold leading-snug">
              {data.label ?? ui.name}
            </p>
            <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
              {ui.plain.toLowerCase() === (data.label ?? ui.name).toLowerCase() ? ui.group : ui.plain}
            </p>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Actions for ${data.label ?? ui.name}`}
                className="nodrag rounded p-1 text-muted-foreground hover:bg-muted"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={() => openSettings(id)}>
                <Settings2 className="mr-2 h-4 w-4" />
                Settings
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  setName(data.label ?? ui.name);
                  setRenaming(true);
                }}
              >
                <Pencil className="mr-2 h-4 w-4" />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={duplicate}>
                <Copy className="mr-2 h-4 w-4" />
                Duplicate
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => update(id, { enabled: !data.enabled })}
              >
                {data.enabled ? "Disable step" : "Enable step"}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-destructive"
                onSelect={() => remove(id)}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                Delete step
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <p className="px-3 pb-3 text-xs leading-relaxed text-muted-foreground">
          {configurationSummary(transform, data.params)}
        </p>
        <div className="flex items-center gap-1.5 border-t border-studio-border px-3 py-2 text-[11px]">
          {icon}
          <span className="flex-1">{status}</span>
          {result?.status === "ok" && (
            <span className="tabular-nums text-muted-foreground">
              {result.df.rowCount.toLocaleString()} rows
            </span>
          )}
        </div>
        <div className="nodrag flex items-center border-t border-studio-border">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openSettings(id);
            }}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-bl-xl px-2 py-2 text-xs text-primary hover:bg-primary/5"
          >
            <Settings2 className="h-3.5 w-3.5" />
            Settings
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setAfter(id);
            }}
            title="Add step after this"
            aria-label={`Add step after ${data.label ?? ui.name}`}
            className="flex flex-1 items-center justify-center gap-1.5 border-l border-studio-border px-2 py-2 text-xs text-muted-foreground hover:bg-muted/40"
          >
            <Plus className="h-3.5 w-3.5" />
            Next step
          </button>
        </div>
        <Handle
          id="output"
          type="source"
          position={Position.Right}
          title="Output"
          style={{ width: 12, height: 12, borderWidth: 2 }}
          className="!border-primary !bg-primary"
        />
      </div>
      <Dialog open={renaming} onOpenChange={setRenaming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename this step</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) {
                update(id, { label: name.trim() });
                setRenaming(false);
              }
            }}
            className="space-y-4"
          >
            <input
              aria-label="Step name"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-10 w-full rounded-md border bg-background px-3 text-sm"
            />
            <Button type="submit" disabled={!name.trim()}>
              Save name
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
});
