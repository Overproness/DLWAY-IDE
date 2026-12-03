"use client";

// The parts of the run screen that are only for a LoRA run on a kernel: what it is doing in words, the buttons for a run that is going
// or that lost its kernel, the loss at each step, what the kernel printed, and what can be done with the adapter once it is back. The
// charts, tables and result panels the other runs use are RunPanels'; these are added to them for method "lora".

import { Download, Loader2, Server, Trash2 } from "lucide-react";
import { HubButton, Tag } from "../datahub/ui/hub";
import { RunChart, formatMetric } from "../builder/RunChart";
import type { RecoveryEntry } from "@/lib/fineTune/kernel/protocol";
import type { RunView } from "./runView";

export interface KernelHandlers {
  /** The kernel is attached, so a run on it can be looked at again. */
  connected: boolean;
  onReconnect(): void;
  onDetach(): void;
  onDownload(bundleAssetId: string, name: string): void;
  onFetchAgain(runAssetId: string): void;
  onRemove(runAssetId: string): void;
}

const STAGE_TITLE: Record<string, string> = {
  starting: "Starting on the kernel",
  installing: "Installing what the kernel lacks",
  loading: "Loading the model and the data",
  training: "Training on the kernel",
  saving: "Saving the adapter",
  fetching: "Bringing the adapter back",
  lost: "Lost contact with the kernel",
  done: "Finished",
  failed: "Failed",
};

/** The title, the sentence under it and how far along the run is, for a LoRA run in progress. */
export function loraProgress(view: RunView): { title: string; description: string; pct: number } {
  const kernel = view.kernel;
  if (!kernel) return { title: "Training", description: "Starting…", pct: 0 };
  const last = kernel.steps[kernel.steps.length - 1];
  const lastEpoch = view.epochs[view.epochs.length - 1];
  const total = lastEpoch?.totalEpochs ?? view.hyperparams?.epochs ?? 0;
  let pct = 0;
  let detail = kernel.message;
  if (kernel.fetching) {
    pct = kernel.fetching.total > 0 ? (kernel.fetching.done / kernel.fetching.total) * 100 : 0;
    detail = `${(kernel.fetching.done / 1024 / 1024).toFixed(1)} of ${(kernel.fetching.total / 1024 / 1024).toFixed(1)} MB`;
  } else if (kernel.stage === "training" && last && last.maxSteps > 0) {
    pct = (last.step / last.maxSteps) * 100;
    detail = `Step ${last.step} of ${last.maxSteps}${total ? ` · epoch ${Math.min(total, Math.floor(last.epoch) + 1)} of ${total}` : ""} · loss ${formatMetric(last.loss)}${view.base?.accuracy !== undefined ? ` · always the most common class scores ${(view.base.accuracy * 100).toFixed(1)}%` : ""}`;
  }
  const notes: string[] = [];
  if (kernel.stopping) notes.push("Asked to stop: it stops after its current step and keeps its best epoch.");
  if (kernel.contact === "busy") notes.push("The kernel was busy with another request for a moment.");
  if (kernel.contact === "lost") notes.push("The run may still be going. Reconnect to look again, or stop watching: it goes on, and this project's record of it can be picked up later.");
  if (kernel.detached) notes.push("Nothing here is watching this run. Reconnect to look at it again.");
  return { title: STAGE_TITLE[kernel.stage] ?? "Training on the kernel", description: [detail, ...notes].filter(Boolean).join(" · "), pct };
}

/** Stop, for a run being watched; Reconnect and Stop watching, for one that lost its kernel or is not being watched. */
export function KernelControls({ view, onStop, handlers }: { view: RunView; onStop: () => void; handlers: KernelHandlers }) {
  const kernel = view.kernel;
  if (!kernel) return null;
  if (kernel.contact === "lost" || kernel.detached) {
    return (
      <div className="flex items-center gap-2">
        <HubButton size="sm" variant="gradient" disabled={!handlers.connected} onClick={handlers.onReconnect} title={handlers.connected ? "Look at the run on the kernel again" : "Attach the kernel the run is on first"}>
          Reconnect
        </HubButton>
        {!kernel.detached && (
          <HubButton size="sm" variant="outline" onClick={handlers.onDetach} title="Stop watching. The run goes on, on the kernel.">
            Stop watching
          </HubButton>
        )}
      </div>
    );
  }
  return (
    <HubButton variant="danger" size="sm" disabled={kernel.stopping || !!kernel.fetching} onClick={onStop} title="Ask the run to stop after its current step. The best epoch so far is kept.">
      {kernel.stopping ? "Stopping…" : "Stop"}
    </HubButton>
  );
}

/** The loss at each logged step: it moves before the first epoch ends, which an epoch chart cannot show. */
export function StepLoss({ view }: { view: RunView }) {
  const steps = view.kernel?.steps ?? [];
  if (steps.length < 2) return null;
  // A dashed line where the run ran out of memory and went on at another split.
  const markers = (view.kernel?.recoveries ?? []).flatMap((entry) => (entry.type === "recovery" ? [{ epoch: entry.step, label: entry.message }] : []));
  return (
    <div>
      <p className="mb-1 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80">Training loss by step</p>
      <RunChart metric="step loss" series={[{ key: "train", points: steps.map((step) => ({ epoch: step.step, value: step.loss })) }]} height={150} markers={markers} />
    </div>
  );
}

const PHASE_WORDS: Record<string, string> = { forward: "the forward pass", backward: "the backward pass", optimizer: "the optimizer's step", eval: "evaluation", micro: "a pass" };

/** One line for each time the run ran out of memory: where, and what it did about it. */
export function recoveryLines(recoveries: readonly RecoveryEntry[]): { key: string; text: string; changesNumbers: boolean }[] {
  const lines: { key: string; text: string; changesNumbers: boolean }[] = [];
  let pending: Extract<RecoveryEntry, { type: "oom" }> | null = null;
  recoveries.forEach((entry, index) => {
    if (entry.type === "oom") {
      pending = entry;
      return;
    }
    const where = pending && pending.step === entry.step ? `ran out of memory in ${PHASE_WORDS[pending.phase] ?? pending.phase}` : "ran out of memory";
    const lost = entry.lostSteps === 0 ? "nothing lost" : entry.lostSteps === null ? "went back to a checkpoint" : `${entry.lostSteps} steps redone`;
    const to = entry.to ? ` · continued at ${entry.to.microBatch} × ${entry.to.accumulation}` : "";
    lines.push({ key: `${index}`, text: `Step ${entry.step} · ${where}${to} · ${entry.changesNumbers ? "the numbers change" : lost}`, changesNumbers: entry.changesNumbers });
    pending = null;
  });
  return lines;
}

/** What happened to the run's memory, under the chart: the list of recoveries, and the diagnosis when nothing fit. */
export function RecoveryList({ view }: { view: RunView }) {
  const kernel = view.kernel;
  if (!kernel) return null;
  const lines = recoveryLines(kernel.recoveries);
  if (lines.length === 0 && !kernel.memoryFailure) return null;
  return (
    <div className="space-y-2">
      {lines.length > 0 && (
        <div>
          <p className="mb-1 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80">What happened to the GPU&apos;s memory</p>
          <ul aria-label="Out-of-memory recoveries" className="space-y-1">
            {lines.map((line) => (
              <li key={line.key} className="flex items-start gap-2 text-[12px] leading-snug text-foreground/85">
                <span aria-hidden className={`mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full ${line.changesNumbers ? "bg-hub-danger" : "bg-hub-warn"}`} />
                {line.text}
              </li>
            ))}
          </ul>
        </div>
      )}
      {kernel.memoryFailure && (
        <div role="alert" className="rounded-[10px] border border-hub-danger/40 bg-hub-danger/[0.05] px-3 py-2.5">
          <p className="text-[12.5px] font-medium leading-snug text-foreground">{kernel.memoryFailure.message}</p>
          {kernel.memoryFailure.suggestions.length > 0 && (
            <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[12px] leading-snug text-muted-foreground">
              {kernel.memoryFailure.suggestions.map((suggestion) => (
                <li key={suggestion}>{suggestion}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** What the kernel printed, for when something goes wrong or is slow. */
export function KernelLog({ view }: { view: RunView }) {
  const lines = view.kernel?.log ?? [];
  if (lines.length === 0) return null;
  return (
    <details className="rounded-[9px] border border-border">
      <summary className="cursor-pointer px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80">What the kernel printed</summary>
      <pre aria-label="What the kernel printed" className="max-h-[220px] overflow-auto border-t border-border px-3 py-2 font-mono text-[11px] leading-[1.45] text-foreground/85">{lines.slice(-60).join("\n")}</pre>
    </details>
  );
}

export function loraResultDescription(view: RunView): string | undefined {
  const kernel = view.kernel;
  if (view.status === "failed") return view.error ?? undefined;
  if (!kernel) return undefined;
  if (kernel.adapterBundleId) {
    return `The adapter “${view.title}, adapter” is in this project${view.status === "stopped" ? " (the best epoch so far)" : ""}. It holds only the weights LoRA trained, so it needs ${view.baseModelName} to run; DLWAY cannot run it. Download it and load it with PEFT: the README inside shows how.`;
  }
  if (kernel.fetchError) return `The run finished, but its adapter was not brought back. ${kernel.fetchError}`;
  if (view.status === "stopped") return "Stopped. Nothing was kept.";
  return undefined;
}

/** What can be done with a finished LoRA run: the adapter, and what it left on the kernel. */
export function KernelResultActions({ view, handlers }: { view: RunView; handlers: KernelHandlers }) {
  const kernel = view.kernel;
  if (!kernel || !view.runAssetId) return null;
  const runAssetId = view.runAssetId;
  return (
    <>
      {kernel.adapterBundleId && (
        <HubButton variant="gradient" size="sm" onClick={() => handlers.onDownload(kernel.adapterBundleId!, view.title)} title="The adapter's files, as a zip: the weights, their settings, the tokenizer and a README on using them">
          <Download aria-hidden className="h-3.5 w-3.5" /> Download adapter (.zip)
        </HubButton>
      )}
      {!kernel.adapterBundleId && kernel.fetchError && kernel.filesOnKernel && (
        <HubButton size="sm" variant="outline" disabled={!handlers.connected} onClick={() => handlers.onFetchAgain(runAssetId)} title="Try again to bring the adapter from the kernel">
          Bring the adapter back
        </HubButton>
      )}
      {kernel.filesOnKernel && (
        <HubButton size="sm" variant="outline" disabled={!handlers.connected} onClick={() => handlers.onRemove(runAssetId)} title={handlers.connected ? `Remove the run's folder (${kernel.folder}) from the kernel` : "Attach the kernel the run is on first"}>
          <Trash2 aria-hidden className="h-3.5 w-3.5" /> Remove from the kernel
        </HubButton>
      )}
    </>
  );
}

/** Where the run is, as a line of facts for the result panel. */
export function kernelFacts(view: RunView): { label: string; value: string; mono?: boolean }[] {
  const kernel = view.kernel;
  if (!kernel) return [];
  const where = kernel.filesOnKernel ? `${kernel.label} · ${kernel.folder}` : `${kernel.label} · its files were removed`;
  const facts = [{ label: "Kernel", value: where, mono: true }];
  const recovered = kernel.recoveries.filter((entry) => entry.type === "oom").length;
  if (recovered > 0 && kernel.finalSettings) {
    const { microBatch, accumulation, checkpointing, precision } = kernel.finalSettings;
    facts.push({
      label: "Memory",
      value: `Ran out of memory ${recovered} ${recovered === 1 ? "time" : "times"} and finished with ${microBatch} rows at a time × ${accumulation} per step${checkpointing ? ", activation checkpointing on" : ""}${precision !== "fp32" ? `, ${precision}` : ""}.`,
      mono: false,
    });
  }
  return facts;
}

export function KernelBadge({ view }: { view: RunView }) {
  if (!view.kernel) return null;
  return (
    <Tag tone="accent">
      <Server aria-hidden className="mr-1 inline h-3 w-3" />
      {view.kernel.label}
    </Tag>
  );
}

export function KernelSpinner({ view }: { view: RunView }) {
  if (view.status !== "running" || view.kernel?.contact === "lost" || view.kernel?.detached) return null;
  return (
    <p className="flex items-center gap-2 text-[12px] text-muted-foreground">
      <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> The run is on {view.kernel?.label ?? "the kernel"}. It goes on if you close this tab.
    </p>
  );
}
