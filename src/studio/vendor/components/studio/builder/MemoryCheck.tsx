"use client";

// The pieces that show what a run needs in memory (memoryEstimate.ts) against what it may use
// (memoryBudget.ts): where the memory goes, the fixes that would lower it, and the budget itself.
// Used by the check before training and by the dock's Resources tab.

import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { formatBytes } from "../datahub/ui/format";
import { HubButton } from "../datahub/ui/hub";
import { TextInput } from "../research/kit";
import { setMemoryBudgetGb, type MemoryBudget } from "./memoryBudget";
import type { MemoryEstimate, MemoryFix } from "./memoryEstimate";
import { layerNames } from "./nodeMeta";

export { layerNames };
import type { BuilderNodeData, RuntimeTarget } from "./types";

const GIB = 1024 ** 3;

/** What a fix does, in the words of the layer it touches. */
export function describeMemoryFix(fix: MemoryFix, nodes: readonly BuilderNodeData[]): string {
  if (fix.kind === "batch") return `Batch size ${fix.from} → ${fix.to}`;
  const name = layerNames(nodes).get(fix.kind === "units" ? fix.nodeId : fix.flattenId) ?? "the layer";
  return fix.kind === "units" ? `Reduce ${name} units ${fix.from} → ${fix.to}` : `Add MaxPool2D before ${name}`;
}

/** "4.0 GB budget (assumed)", or what to say when there is none. */
export function budgetText(budget: MemoryBudget): string {
  if (budget.bytes === null) return "no budget set";
  return `${formatBytes(budget.bytes)} budget${budget.assumed ? " (assumed)" : ""}`;
}

/** The budget, and a way to say what the machine really has. */
export function MemoryBudgetControl({ runtime, budget, className }: { runtime: RuntimeTarget; budget: MemoryBudget; className?: string }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const value = Number(draft);
  const valid = draft.trim() !== "" && Number.isFinite(value) && value > 0 && value <= 1024;
  const where = runtime === "remote" ? "the kernel's GPU" : "your GPU";
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setDraft(budget.bytes !== null && !budget.assumed ? String(Number((budget.bytes / GIB).toFixed(2))) : "");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn("rounded-md px-1 py-0.5 text-left font-mono text-[11px] text-muted-foreground underline decoration-dotted underline-offset-2 transition-colors hover:text-foreground", className)}
          title="Set how much memory a run may use"
        >
          {budget.bytes === null ? "Set a memory budget" : `Budget ${formatBytes(budget.bytes)}${budget.assumed ? " · assumed" : ""}`}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[300px] space-y-3 p-3.5">
        <p className="text-[12px] leading-snug text-muted-foreground">
          {runtime === "remote"
            ? "DLWAY cannot see the attached kernel's GPU. Enter its memory to be warned when a model will not fit."
            : budget.assumed
              ? "A browser does not say how much memory the GPU has, so this is an assumption: half of the memory the browser reports for this device. Enter what your GPU has to replace it."
              : "This is the figure you entered. A browser does not report GPU memory itself."}
        </p>
        <label className="block">
          <span className="text-[11.5px] text-foreground/90">Memory of {where}, in GB</span>
          <TextInput type="number" min={0.1} step={0.5} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="e.g. 8" className="mt-1 font-mono text-[12px]" autoFocus />
        </label>
        <div className="flex items-center justify-end gap-2">
          {!budget.assumed && (
            <HubButton
              size="sm"
              onClick={() => {
                setMemoryBudgetGb(runtime, null);
                setOpen(false);
              }}
            >
              {runtime === "remote" ? "Remove" : "Use the assumption"}
            </HubButton>
          )}
          <HubButton
            size="sm"
            variant="solid"
            disabled={!valid}
            onClick={() => {
              setMemoryBudgetGb(runtime, value);
              setOpen(false);
            }}
          >
            Set budget
          </HubButton>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Where the memory goes: the heaviest layers as bars, and the rest as one. */
export function MemoryBars({ memory, nodes, count = 3 }: { memory: MemoryEstimate; nodes: readonly BuilderNodeData[]; count?: number }) {
  const names = layerNames(nodes);
  const shown = memory.layers.filter((layer) => names.has(layer.id)).slice(0, count);
  const rest = memory.totalBytes - shown.reduce((sum, layer) => sum + layer.bytes, 0);
  const rows = [...shown.map((layer) => ({ key: layer.id, name: names.get(layer.id)!, bytes: layer.bytes })), ...(rest > 0 ? [{ key: "other", name: "other layers", bytes: rest }] : [])];
  const largest = Math.max(1, ...rows.map((row) => row.bytes));
  return (
    <ul className="space-y-1.5" aria-label="Memory by layer">
      {rows.map((row) => (
        <li key={row.key} className="grid grid-cols-[minmax(0,9rem)_1fr_4.5rem] items-center gap-3 font-mono text-[11.5px]">
          <span className="truncate text-foreground/90">{row.name}</span>
          <span aria-hidden className="h-[3px] overflow-hidden rounded-full bg-foreground/[0.08]">
            <span className={cn("block h-full rounded-full", row.bytes >= memory.totalBytes / 2 ? "bg-hub-danger" : "bg-primary")} style={{ width: `${Math.max(1.5, (row.bytes / largest) * 100)}%` }} />
          </span>
          <span className="text-right tabular-nums text-muted-foreground">{formatBytes(row.bytes)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The fixes, each with what it would save on its own, to tick or leave. */
export function MemoryFixes({ fixes, nodes, chosen, onToggle, disabled }: { fixes: readonly MemoryFix[]; nodes: readonly BuilderNodeData[]; chosen: ReadonlySet<string>; onToggle: (id: string) => void; disabled?: boolean }) {
  return (
    <ul className="divide-y divide-border/70 border-y border-border/70">
      {fixes.map((fix) => (
        <li key={fix.id}>
          <label className={cn("flex items-center gap-3 py-2.5 text-[12.5px]", disabled ? "opacity-60" : "cursor-pointer")}>
            <input type="checkbox" className="h-3.5 w-3.5 accent-[hsl(var(--primary))]" checked={chosen.has(fix.id)} disabled={disabled} onChange={() => onToggle(fix.id)} />
            <span className="min-w-0 flex-1 text-foreground/90">{describeMemoryFix(fix, nodes)}</span>
            <span className="font-mono text-[11.5px] tabular-nums text-hub-success">−{formatBytes(fix.savingBytes)}</span>
          </label>
        </li>
      ))}
    </ul>
  );
}
