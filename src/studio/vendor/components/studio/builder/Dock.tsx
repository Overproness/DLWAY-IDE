"use client";

// The dock under the canvas. Closed, it is one line: what the runner is doing, and its tabs.
// Open, a tab shows what the canvas has no room for —
//   Run        the training run: loss and accuracy by epoch beside its output
//   Runs       the runs asked for, waiting and finished, in this project
//   Resources  every layer's output shape and parameters, and each one's share of the total
//   Problems   what is wrong with the graph, each with the layer it is about
//   Code       the training code generated from the graph
//   Compare    every scored model side by side
//   Explain    why a model answers as it does: SHAP values and permutation importance
//   Tune       a search for better settings (grid, random or Bayesian), scored on the validation rows
//
// The run shown is the Studio runner's (lib/studio/runConsole.ts) — the same output the Code
// editor's terminal has — so it is here whether training was started from this view or not.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { AlertTriangle, Check, ChevronDown, ChevronUp, Download, ExternalLink, Info, Loader2, Lock, Play, Square } from "lucide-react";
import { useKeptModel, type KeptModel } from "@/lib/ml/modelSaving";
import { CompareModelsView } from "@/components/studio/ml/CompareModelsDialog";
import { ExplainView } from "@/components/studio/ml/explain/ExplainView";
import { ErrorsView } from "@/components/studio/ml/errors/ErrorsView";
import { TuneView } from "@/components/studio/ml/tune/TuneView";
import type { Portability } from "@/lib/portable/ir/fromBuilderGraph";
import { getActiveProjectId, subscribeProject } from "@/lib/project-store";
import { recordScriptExport } from "@/lib/fineTune/records";
import { epochsFromLog, trainingProgress, type RunEpoch } from "@/lib/studio/runConsole";
import { useTrainingQueue } from "@/lib/studio/trainingQueue";
import { ScriptGenPanel } from "../finetune/ScriptGenPanel";
import { PriorityBar, type BarItem } from "../shell/PriorityBar";
import { requestOpenView } from "@/lib/studioNavigation";
import { cn } from "@/lib/utils";
import { formatBytes, formatCompact, formatDuration, plural } from "../datahub/ui/format";
import { HubButton, ProgressBar, StatBox, Tag } from "../datahub/ui/hub";
import { CopyButton } from "../research/kit";
import { KeptModelStrip } from "./KeptModel";
import { XrayFindings } from "./XrayFindings";
import { MonitorPane } from "./MonitorPane";
import type { XrayFix } from "@/lib/xray/rules";
import { MemoryBudgetControl } from "./MemoryCheck";
import type { MemoryBudget } from "./memoryBudget";
import type { MemoryEstimate } from "./memoryEstimate";
import { formatShape, isAnnotation, nodeTitle } from "./nodeMeta";
import type { ModelEstimate } from "./resourceEstimator";
import type { WarmStartPlan } from "./startingWeights";
import { formatMetric } from "./RunChart";
import { ChartPane, seriesOf } from "./RunCharts";
import { RunsPane } from "./RunsPane";
import type { BuilderNodeData, Connection, RuntimeTarget, SharedDataset, TrainingSettings } from "./types";
import { LayerBadge, MicroLabel } from "./ui";
import type { Generated, HubSummary } from "./useBuilderGraph";
import type { TrainingRun } from "./useTrainingRun";
import type { GraphFix } from "./shapes";
import { describeDifference } from "./shapes/verify";
import type { ShapeCheck } from "./useShapeCheck";
import { fixesOf, type GraphProblem } from "./validation";

export type DockTab = "run" | "runs" | "monitor" | "resources" | "problems" | "code" | "compare" | "explain" | "errors" | "tune";

export interface DockState {
  open: boolean;
  tab: DockTab;
  height: number;
}

export const DOCK_MIN_HEIGHT = 170;
export const DOCK_MAX_HEIGHT = 560;
const TALL_TAB_HEIGHT = 400;

interface DockProps {
  state: DockState;
  onChange: (next: DockState) => void;
  training: TrainingRun;
  nodes: BuilderNodeData[];
  estimate: ModelEstimate | null;
  /** Which layers would start from the chosen saved model's weights; null when none is chosen. */
  warmStart: WarmStartPlan | null;
  /** What a run needs at the chosen batch size, and what it may use. */
  memory: MemoryEstimate | null;
  memoryBudget: MemoryBudget;
  runtimeTarget: RuntimeTarget;
  reachable: ReadonlySet<string>;
  problems: GraphProblem[];
  /** Whether the design can be carried to another runtime, and what keeps it from being (lib/portable/ir/fromBuilderGraph.ts). */
  portability?: Portability;
  code: Generated | null;
  /** The Hugging Face graph's summary, when the graph is one: its Code tab is the script's bundle. */
  hub: HubSummary | null;
  /** The file Train writes and runs — generated_model.js, or .py for a remote kernel. */
  codeFilename: string;
  /** The dataset chosen above: the rows a model is explained and tuned on. */
  dataset: SharedDataset | null;
  /** Put settings found by a search on a node of the graph. */
  onApplyTuning: (nodeId: string, patch: Record<string, string | number>) => void;
  /** The graph's connections and training settings: a network is tuned as a whole. */
  connections: Connection[];
  trainingSettings: TrainingSettings;
  onApplyTrainingSettings: (patch: Partial<TrainingSettings>) => void;
  /** Opens the Export panel on the script (a network drawn here; not a Hugging Face graph or a Research design). */
  onExport?: () => void;
  /** The model's name, which names an exported bundle. */
  modelName: string;
  pinned: boolean;
  selected: string[];
  canTrain: boolean;
  onTrain: () => void;
  onSelectNode: (id: string) => void;
  onApplyFix: (problem: GraphProblem, fix?: GraphFix) => void;
  /** A graph edit that does not come from a problem (an X-ray finding's fix). */
  onApplyGraphFix?: (fix: GraphFix) => void;
  /** An X-ray fix tried on a copy of a run and compared with it. */
  onApplyAndCompare?: (trainingRunId: string, fix: XrayFix) => void;
  canEdit: boolean;
  /** The second opinion from TensorFlow.js on the shapes (shapes/verify.ts). */
  shapeCheck?: ShapeCheck;
}

// ─── Run ────────────────────────────────────────────────────────────────────

/** The run's flat numeric results, when it reported some that are not per-epoch (a classical model). */
function resultFigures(result: Record<string, unknown> | null): [string, number][] {
  const metrics = result?.metrics;
  if (!metrics || typeof metrics !== "object") return [];
  return Object.entries(metrics as Record<string, unknown>).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]));
}

/** A line a runtime prints for an uncaught failure: the worker's "[error] …", a JavaScript
 *  "TypeError: …", a Python traceback. A stop asked for by the person is not one. */
function isErrorLine(line: string): boolean {
  if (line.includes("Stopped by user")) return false;
  return /^\[error\]|^(?:Uncaught\s+)?[A-Za-z]*(?:Error|Exception): |^Traceback \(most recent call last\)/.test(line);
}

function lineTone(line: string): string {
  if (line.startsWith("$ ")) return "text-foreground";
  if (isErrorLine(line) || line.includes("Stopped by user")) return "text-hub-danger";
  if (/^\[warn\]/i.test(line)) return "text-hub-warn";
  if (/^─── |^--- |^■ /.test(line)) return "text-muted-foreground";
  return "text-foreground/80";
}

interface XrayProps {
  nodes: BuilderNodeData[];
  connections: Connection[];
  trainingSettings: TrainingSettings;
  rows: number | null;
  canEdit: boolean;
  onApplyGraphFix?: (fix: GraphFix) => void;
  onApplyTraining: (patch: Partial<TrainingSettings>) => void;
  onSelectNode: (id: string) => void;
  /** Apply and compare, from the run's own record (given the record's id). */
  onApplyAndCompare?: (trainingRunId: string, fix: XrayFix) => void;
}

function RunPane({ training, epochs, height, canTrain, onTrain, codeFilename, kept, hub, xray }: { training: TrainingRun; epochs: RunEpoch[]; height: number; canTrain: boolean; onTrain: () => void; codeFilename: string; kept: KeptModel | null; hub: boolean; xray: XrayProps }) {
  const { run } = training;
  const log = useRef<HTMLDivElement>(null);
  const pinnedToEnd = useRef(true);
  // Follow new output, unless the person scrolled up to read something.
  useEffect(() => {
    const element = log.current;
    if (element && pinnedToEnd.current) element.scrollTop = element.scrollHeight;
  }, [run.lines]);

  if (hub) {
    return (
      <p className="grid h-full place-items-center px-6 text-center text-[12.5px] leading-relaxed text-muted-foreground">
        <span className="max-w-[64ch]">
          A Hugging Face fine-tune runs as a Python script on a GPU machine or in Colab, not here. The Code tab has the script, its requirements, the rows and a notebook; no model comes back to the project.
        </span>
      </p>
    );
  }

  if (run.runId === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="max-w-[60ch] text-[12.5px] leading-relaxed text-muted-foreground">
          Train writes <span className="font-mono text-foreground/85">{codeFilename}</span> from the graph and runs it. Its output appears here as it arrives, with loss and accuracy charted epoch by epoch.
        </p>
        <HubButton variant="outline" disabled={!canTrain || training.starting} busy={training.starting} onClick={onTrain}>
          {!training.starting && <Play aria-hidden className="h-3 w-3" />}
          Train
        </HubButton>
      </div>
    );
  }

  const loss = seriesOf(epochs, "loss", "valLoss");
  const accuracy = seriesOf(epochs, "accuracy", "valAccuracy");
  const hasAccuracy = accuracy.some((entry) => entry.points.length > 0);
  const figures = resultFigures(run.result);
  // What the run kept, once it has ended — and only this run's: an older run's model is not offered here.
  const keptHere = kept && kept.runId === run.runId && !run.running ? kept : null;
  const chartHeight = Math.max(96, height - 92 - (keptHere ? 38 : 0));

  const progress = trainingProgress(run, epochs);
  // Time left: the pace so far, as of the last report, times what is still to do.
  let remaining: string | null = null;
  if (run.running && progress && progress.at && run.startedAt && progress.fraction > 0.02 && progress.fraction < 1) {
    const elapsed = progress.at - run.startedAt;
    remaining = formatDuration((elapsed / progress.fraction) * (1 - progress.fraction));
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {keptHere && <KeptModelStrip kept={keptHere} />}
      {run.xray.length > 0 && (
        <XrayFindings frames={run.xray} epochs={epochs} running={run.running} nodes={xray.nodes} connections={xray.connections} training={xray.trainingSettings} rows={xray.rows} canEdit={xray.canEdit && !!xray.onApplyGraphFix} onApplyGraphFix={xray.onApplyGraphFix ?? (() => undefined)} onApplyTraining={xray.onApplyTraining} onSelectNode={xray.onSelectNode}
          onApplyAndCompare={keptHere?.trainingRunId && xray.canEdit && xray.onApplyAndCompare ? (fix) => xray.onApplyAndCompare!(keptHere.trainingRunId!, fix) : undefined} />
      )}
      <div className="flex min-h-0 flex-1">
      {epochs.length > 0 && (
        <div className="flex min-w-0 flex-[1.8] divide-x divide-border/70 overflow-x-auto">
          <ChartPane title="Loss" series={loss} height={chartHeight} />
          {hasAccuracy && <ChartPane title="Accuracy" series={accuracy} height={chartHeight} />}
        </div>
      )}
      <section aria-label="Output" className={cn("flex min-w-0 flex-1 flex-col px-4 py-3", epochs.length > 0 && "border-l border-border/70")}>
        <div className="mb-1.5 flex items-baseline justify-between gap-3">
          <MicroLabel>Output</MicroLabel>
          <span className="font-mono text-[10.5px] text-muted-foreground">{run.runner === "python" ? "Python" : "TF.js"}</span>
        </div>
        {figures.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {figures.map(([name, value]) => (
              <StatBox key={name} label={name} value={formatMetric(value)} className="px-2.5 py-1.5" />
            ))}
          </div>
        )}
        <div
          ref={log}
          role="log"
          aria-label="Run output"
          tabIndex={0}
          onScroll={(event) => {
            const element = event.currentTarget;
            pinnedToEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
          }}
          className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-[1.55] outline-none"
        >
          {run.lines.map((line, index) => (
            <div key={index} className={lineTone(line)}>
              {line}
            </div>
          ))}
        </div>
        {progress ? (
          <div className="mt-2 shrink-0" role="progressbar" aria-label="Training progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.fraction * 100)}>
            <ProgressBar pct={progress.fraction * 100} />
            <div className="mt-1 flex items-center justify-between gap-3 font-mono text-[10.5px] text-muted-foreground">
              <span className="flex items-center gap-1.5">
                {run.running && <Loader2 aria-hidden className="h-3 w-3 animate-spin" />}
                epoch {progress.epoch} / {progress.totalEpochs}
                {progress.totalBatches ? ` · batch ${progress.batch} / ${progress.totalBatches}` : ""}
              </span>
              {remaining && <span>about {remaining} left</span>}
            </div>
          </div>
        ) : run.running ? (
          <div className="mt-2 flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] text-muted-foreground">
            <Loader2 aria-hidden className="h-3 w-3 animate-spin" />
            running…
          </div>
        ) : null}
      </section>
      </div>
    </div>
  );
}

// ─── Resources ──────────────────────────────────────────────────────────────

function ResourcesPane({ nodes, estimate, warmStart, memory, memoryBudget, runtimeTarget, reachable, selected, onSelectNode }: Pick<DockProps, "nodes" | "estimate" | "warmStart" | "memory" | "memoryBudget" | "runtimeTarget" | "reachable" | "selected" | "onSelectNode">) {
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const starts = useMemo(() => new Map((warmStart?.rows ?? []).map((row) => [row.nodeId, row])), [warmStart]);
  if (!estimate) return <p className="grid h-full place-items-center px-6 text-center text-[12.5px] text-muted-foreground">Add layers to see what the model weighs.</p>;

  // The estimator lists layers in the order they run.
  const rows = [...estimate.perLayerParams.entries()].flatMap(([id, layer]) => {
    const node = byId.get(id);
    return node && !isAnnotation(node.type) ? [{ node, layer, reached: reachable.has(id) }] : [];
  });
  const total = estimate.totalParams;
  const heaviest = rows.reduce<(typeof rows)[number] | null>((best, row) => (row.layer.params > (best?.layer.params ?? 0) ? row : best), null);

  return (
    <div className="flex h-full min-h-0">
      <div className="flex w-[232px] shrink-0 flex-col gap-2 overflow-y-auto border-r border-border/70 p-3">
        <StatBox label="Parameters" value={total.toLocaleString()} />
        {estimate.frozenParams > 0 && (
          <div className="flex flex-col" title={`${estimate.frozenParams.toLocaleString()} parameters are in frozen layers and are not changed by training.`}>
            <StatBox label="Trainable" value={`${formatCompact(estimate.trainableParams)} · ${total > 0 ? Math.round((estimate.trainableParams / total) * 100) : 0}%`} />
          </div>
        )}
        <StatBox label="Training memory" value={`~${formatBytes(memory ? memory.totalBytes : estimate.estimatedVRAMBytes)}`} />
        <StatBox label="Largest layer" value={heaviest ? `${nodeTitle(heaviest.node)} · ${formatCompact(heaviest.layer.params)}` : "-"} />
        {memory && (
          <p className="px-0.5 text-[11px] leading-snug text-muted-foreground">
            At batch {memory.batchSize}: {formatBytes(memory.parameterBytes)} for parameters (weights, gradients, optimizer state) and {formatBytes(memory.activationBytes)} for the activations kept for the backward pass. An
            estimate from the layers&apos; shapes.
          </p>
        )}
        <div className="px-0.5">
          <MemoryBudgetControl runtime={runtimeTarget} budget={memoryBudget} className={cn(memory && memoryBudget.bytes !== null && memory.totalBytes > memoryBudget.bytes && "text-hub-warn")} />
        </div>
      </div>
      <div className="min-w-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-[12px]">
          <thead className="sticky top-0 z-10 bg-background">
            <tr className="text-left">
              {["#", "Layer", "Output", "Params", "Share"].map((heading, index) => (
                <th key={heading} scope="col" className={cn("border-b border-border/70 px-3 py-2 font-normal", index === 3 && "text-right")}>
                  <MicroLabel>{heading}</MicroLabel>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ node, layer, reached }, index) => {
              const share = total > 0 && reached ? layer.params / total : 0;
              return (
                <tr
                  key={node.id}
                  onClick={() => onSelectNode(node.id)}
                  aria-selected={selected.includes(node.id)}
                  className={cn("cursor-pointer border-b border-border/40 transition-colors hover:bg-foreground/[0.04] aria-selected:bg-primary/[0.08]", (!reached || layer.params === 0) && "text-muted-foreground")}
                >
                  <td className="w-10 px-3 py-[5px] font-mono text-[10.5px] tabular-nums text-muted-foreground">{String(index + 1).padStart(2, "0")}</td>
                  <td className="px-3 py-[5px]">
                    <button
                      type="button"
                      className="flex min-w-0 items-center gap-2 text-left"
                      onClick={(event) => {
                        event.stopPropagation();
                        onSelectNode(node.id);
                      }}
                    >
                      <LayerBadge type={node.type} size={20} />
                      <span className={cn("truncate", reached && layer.params > 0 && "text-foreground/90")}>{nodeTitle(node)}</span>
                      {layer.frozen && <Lock aria-label="Frozen" className="h-3 w-3 shrink-0 text-primary" />}
                      {starts.get(node.id) && (
                        <span title={starts.get(node.id)!.reason ?? "Starts from the saved model's weights"} className={cn("shrink-0 font-mono text-[10px]", starts.get(node.id)!.status === "warm" ? "text-hub-success" : "text-hub-warn")}>
                          {starts.get(node.id)!.status === "warm" ? "weights" : "fresh"}
                        </span>
                      )}
                    </button>
                  </td>
                  <td className="px-3 py-[5px] font-mono text-[11px]">{reached ? formatShape(layer.outputShape) : "-"}</td>
                  <td className={cn("px-3 py-[5px] text-right font-mono text-[11px] tabular-nums", share >= 0.5 && "font-semibold text-hub-warn")}>{reached ? layer.params.toLocaleString() : "-"}</td>
                  <td className="w-[26%] min-w-[110px] px-3 py-[5px]">
                    {share > 0 && (
                      <span className="flex items-center gap-2">
                        <ProgressBar pct={Math.max(1.5, share * 100)} tone={share >= 0.5 ? "warn" : "gradient"} className="flex-1" />
                        <span className="w-9 shrink-0 text-right font-mono text-[10px] tabular-nums text-muted-foreground">{share >= 0.1 ? Math.round(share * 100) : (share * 100).toFixed(1)}%</span>
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─── Problems ───────────────────────────────────────────────────────────────

/** The portability group of the Problems tab: what keeps the design from being carried to another runtime, and the places where the browser does something other than what the canvas shows. */
function PortabilityGroup({ portability, onSelectNode }: { portability: Portability; onSelectNode: (id: string) => void }) {
  const { portable, blockers, notes } = portability;
  return (
    <section aria-label="Portability" className="border-t border-border/60 py-1">
      <h3 className="flex items-center gap-2 px-4 pb-0.5 pt-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
        Portability
        <span className={cn("rounded-[4px] px-1 py-px text-[9.5px] font-semibold", portable ? "bg-hub-success/[0.12] text-hub-success" : "bg-hub-warn/[0.14] text-hub-warn")}>{portable ? "portable" : `browser only · ${blockers.length}`}</span>
      </h3>
      <ul>
        {portable && notes.length === 0 && (
          <li className="flex items-start gap-2.5 px-4 py-2">
            <Check aria-hidden className="mt-[2px] h-3.5 w-3.5 shrink-0 text-hub-success" strokeWidth={2.5} />
            <p className="min-w-0 flex-1 text-[12.5px] leading-snug text-foreground/90">Every layer and setting is in the portable model format, so this design can be carried to another runtime.</p>
          </li>
        )}
        {[...blockers, ...notes].map((diagnostic) => (
          <li key={diagnostic.id} className="flex items-start gap-2.5 px-4 py-2 hover:bg-foreground/[0.03]">
            {diagnostic.severity === "blocker" ? <AlertTriangle aria-hidden className="mt-[2px] h-3.5 w-3.5 shrink-0 text-hub-warn" /> : <Info aria-hidden className="mt-[2px] h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
            <p className="min-w-0 flex-1 text-[12.5px] leading-snug text-foreground/90">
              <span className="sr-only">{diagnostic.severity === "blocker" ? "Browser only: " : "Note: "}</span>
              {diagnostic.message}
            </p>
            {diagnostic.nodeId && (
              <HubButton size="xs" variant="ghost" onClick={() => onSelectNode(diagnostic.nodeId!)}>
                Show layer
              </HubButton>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The button that asks TensorFlow.js, and what it said. */
function ShapeCheckBar({ check }: { check: ShapeCheck }) {
  const { result, running } = check;
  let text: ReactNode = "Builds the model in TensorFlow.js (it does not train) and compares every layer with the shapes shown here.";
  if (running) text = "Asking TensorFlow.js…";
  else if (result?.status === "agree") text = <span className="text-hub-success">TensorFlow.js built the model: all {result.layers} layers have the shape and weights shown here.</span>;
  else if (result?.status === "differ") text = <span className="text-hub-warn">TensorFlow.js built layers differently from what is shown: {result.differences.map(describeDifference).join(" · ")}. The canvas shows TensorFlow.js&apos;s numbers for them.</span>;
  else if (result?.status === "agree-on-error") text = <span>TensorFlow.js agrees there is a problem: {result.message}</span>;
  else if (result?.status === "tfjs-refused") text = <span className="text-hub-danger">TensorFlow.js says: {result.message} The checker above did not find this: it is a gap in DLWAY&apos;s checker, not only in your model.</span>;
  else if (result?.status === "unavailable") text = <span>{result.message}</span>;
  return (
    <div className="flex items-center gap-3 border-b border-border/70 px-4 py-2">
      <HubButton size="xs" variant="outline" disabled={running} onClick={check.check}>
        Check with TensorFlow.js
      </HubButton>
      <p className="min-w-0 flex-1 text-[11.5px] leading-snug text-muted-foreground">{text}</p>
    </div>
  );
}

function ProblemsPane({ problems, portability, nodes, canEdit, onSelectNode, onApplyFix, shapeCheck }: Pick<DockProps, "problems" | "portability" | "nodes" | "canEdit" | "onSelectNode" | "onApplyFix" | "shapeCheck">) {
  if (nodes.length === 0) return <p className="grid h-full place-items-center px-6 text-center text-[12.5px] text-muted-foreground">Nothing to check yet.</p>;
  const group = portability ? <PortabilityGroup portability={portability} onSelectNode={onSelectNode} /> : null;
  const bar = shapeCheck ? <ShapeCheckBar check={shapeCheck} /> : null;
  if (problems.length === 0) {
    return (
      <div className="h-full overflow-y-auto">
        {bar}
        <div className="flex flex-col items-center justify-center gap-2 px-6 py-6 text-center">
          <span className="grid h-8 w-8 place-items-center rounded-full border border-hub-success/45 bg-hub-success/[0.1] text-hub-success">
            <Check aria-hidden className="h-4 w-4" strokeWidth={2.5} />
          </span>
          <p className="text-[12.5px] font-medium text-foreground">No problems found</p>
          <p className="max-w-[64ch] text-[11.5px] leading-relaxed text-muted-foreground">
            Checked as you edit: an Input layer exists, every layer has its inputs, the connections form no loop, and code can be generated. With a dataset bound, the Input shape, the target columns and the
            final layer are checked against it too.
          </p>
        </div>
        {group}
      </div>
    );
  }
  // The shape engine's problems (E1 to E9) are a group of their own, as the portability notes are.
  const shaped = problems.filter((problem) => problem.code);
  const others = problems.filter((problem) => !problem.code);
  const row = (problem: GraphProblem) => (
          <li key={problem.id} className="flex items-start gap-2.5 px-4 py-2 hover:bg-foreground/[0.03]">
            <AlertTriangle aria-hidden className={cn("mt-[2px] h-3.5 w-3.5 shrink-0", problem.severity === "error" ? "text-hub-danger" : "text-hub-warn")} />
            <p className="min-w-0 flex-1 text-[12.5px] leading-snug text-foreground/90">
              <span className="sr-only">{problem.severity === "error" ? "Error: " : "Warning: "}</span>
              {problem.message}
            </p>
            <span className="flex shrink-0 items-center gap-1.5">
              {canEdit &&
                fixesOf(problem)
                  .slice(0, 3)
                  .map((fix) => (
                    <HubButton key={fix.label} size="xs" variant="outline" onClick={() => onApplyFix(problem, fix)}>
                      {fix.label}
                    </HubButton>
                  ))}
              {problem.nodeId && (
                <HubButton size="xs" variant="ghost" onClick={() => onSelectNode(problem.nodeId!)}>
                  Show layer
                </HubButton>
              )}
            </span>
          </li>
  );
  return (
    <div className="h-full overflow-y-auto">
      {bar}
      {others.length > 0 && <ul className="py-1">{others.map(row)}</ul>}
      {shaped.length > 0 && (
        <>
          <p className="px-4 pb-0.5 pt-2.5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Shapes</p>
          <ul className="pb-1">{shaped.map(row)}</ul>
        </>
      )}
      {group}
    </div>
  );
}

// ─── Code ───────────────────────────────────────────────────────────────────

function CodePane({ code, pinned, empty, hub, modelName, onExport }: { code: Generated | null; pinned: boolean; empty: boolean; hub: HubSummary | null; modelName: string; onExport?: () => void }) {
  const message = (children: ReactNode) => <p className="grid h-full place-items-center px-6 text-center text-[12.5px] leading-relaxed text-muted-foreground">{children}</p>;
  if (pinned) return message("This architecture is pinned by Research, where its source code lives. The builder generates no code for it.");
  if (empty) return message("Add layers and the training code appears here.");
  if (!code) return message("Generating…");
  // A Hugging Face fine-tune is a script to run elsewhere: the bundle is added to the project or downloaded, and the export is noted.
  if (hub) {
    if (!hub.script?.ok) {
      return (
        <div className="flex h-full items-center justify-center px-6">
          <p className="flex max-w-[70ch] items-start gap-2 text-[12.5px] leading-snug text-foreground/90">
            <AlertTriangle aria-hidden className="mt-[2px] h-3.5 w-3.5 shrink-0 text-hub-warn" />
            The script cannot be written yet: {hub.script?.error ?? "the graph is not complete."}
          </p>
        </div>
      );
    }
    const bundle = hub.script.bundle;
    return (
      <div className="h-full overflow-auto px-4 py-3">
        <ScriptGenPanel
          script={bundle.script}
          requirementsTxt={bundle.requirementsTxt}
          datasetCsv={bundle.datasetCsv}
          datasetFileName={bundle.datasetFileName}
          notebook={bundle.notebook}
          outputBaseName={modelName.trim() || "finetune"}
          onExported={(how) => recordScriptExport({ modelId: bundle.modelId, task: bundle.task, outputName: modelName.trim() || "finetune", hyperparams: {}, how })}
        />
      </div>
    );
  }
  if (!code.ok) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <p className="flex max-w-[70ch] items-start gap-2 text-[12.5px] leading-snug text-foreground/90">
          <AlertTriangle aria-hidden className="mt-[2px] h-3.5 w-3.5 shrink-0 text-hub-danger" />
          Training code cannot be generated: {code.error}
        </p>
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border/70 px-4 py-1.5">
        <Tag tone="neutral">{code.filename}</Tag>
        <span className="font-mono text-[10.5px] text-muted-foreground">{plural(code.code.split("\n").length, "line")}</span>
        {code.requirementsFilename && <Tag tone="neutral">+ {code.requirementsFilename}</Tag>}
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-muted-foreground">Regenerated from the graph as you edit, change the graph, not this file.</span>
        <CopyButton text={code.code} label="Copy code" />
        {onExport && (
          <HubButton size="xs" variant="outline" onClick={onExport} title="A PyTorch script, a notebook, a Keras script, the trained model or the whole project, to download or add to the project">
            <Download aria-hidden className="h-3 w-3" />
            Export…
          </HubButton>
        )}
        <HubButton size="xs" variant="outline" onClick={() => requestOpenView({ view: "code" })}>
          <ExternalLink aria-hidden className="h-3 w-3" />
          Open in Explorer
        </HubButton>
      </div>
      <pre tabIndex={0} aria-label={`Generated ${code.filename}`} className="min-h-0 flex-1 overflow-auto px-4 py-3 font-mono text-[11.5px] leading-[1.6] text-foreground/85 outline-none">
        {code.code}
      </pre>
    </div>
  );
}

// ─── The dock ───────────────────────────────────────────────────────────────

function statusLine(training: TrainingRun, epochs: RunEpoch[], codeFilename: string, pinned: boolean, kept: KeptModel | null, hub: boolean): { text: string; tone: "idle" | "busy" | "bad" } {
  const { run } = training;
  if (hub) return { text: "Hugging Face fine-tune, a script to run elsewhere; it is in the Code tab", tone: "idle" };
  if (training.starting) return { text: "starting the runtime…", tone: "busy" };
  if (run.running) {
    const latest = epochs[epochs.length - 1];
    const progress = trainingProgress(run, epochs);
    if (progress && progress.totalBatches) {
      const parts = [`epoch ${progress.epoch} / ${progress.totalEpochs}`, `batch ${progress.batch} / ${progress.totalBatches}`];
      if (latest?.loss !== undefined) parts.push(`loss ${formatMetric(latest.loss)}`);
      if (latest?.accuracy !== undefined) parts.push(`acc ${formatMetric(latest.accuracy)}`);
      return { text: parts.join(" · "), tone: "busy" };
    }
    if (latest) {
      const parts = [`epoch ${latest.epoch}${latest.totalEpochs ? ` / ${latest.totalEpochs}` : ""}`];
      if (latest.loss !== undefined) parts.push(`loss ${formatMetric(latest.loss)}`);
      if (latest.valLoss !== undefined) parts.push(`val_loss ${formatMetric(latest.valLoss)}`);
      if (latest.accuracy !== undefined) parts.push(`acc ${formatMetric(latest.accuracy)}`);
      return { text: parts.join(" · "), tone: "busy" };
    }
    return { text: run.lines[run.lines.length - 1] ?? "running…", tone: "busy" };
  }
  if (run.runId > 0) {
    const took = run.startedAt && run.finishedAt ? ` · ${formatDuration(run.finishedAt - run.startedAt)}` : "";
    if (run.lines.some((line) => line.includes("Stopped by user"))) return { text: `stopped${took}`, tone: "idle" };
    if (run.lines.some(isErrorLine)) return { text: `ended with an error${took}`, tone: "bad" };
    return { text: `run complete${took}${kept && kept.runId === run.runId ? ` · kept ${kept.name} ${kept.location === "browser" ? "in this browser" : "in the project folder"}` : ""}`, tone: "idle" };
  }
  if (pinned) return { text: "pinned architecture, run it from Research", tone: "idle" };
  return { text: `ready: Train generates ${codeFilename} and runs it here`, tone: "idle" };
}

/** Every model scored in this project side by side: precision, recall and F1, train against validation, and the verdict on overfitting. */
function ComparePane({ active }: { active: boolean }) {
  const projectId = getActiveProjectId();
  return (
    <div className="h-full overflow-y-auto p-4">
      {projectId ? <CompareModelsView projectId={projectId} active={active} /> : <p className="text-xs text-muted-foreground">Open a project to compare its models.</p>}
    </div>
  );
}

/** Why a model answers as it does: SHAP values and permutation importance, on the rows of the dataset open above. */
function ExplainPane({ active, dataset }: { active: boolean; dataset: SharedDataset | null }) {
  const projectId = getActiveProjectId();
  return (
    <div className="h-full overflow-y-auto p-4">
      {projectId ? <ExplainView projectId={projectId} dataset={dataset} active={active} /> : <p className="text-xs text-muted-foreground">Open a project to explain its models.</p>}
    </div>
  );
}

/** Where a model fails: confusion pairs, the hardest rows, calibration and the subgroups it errs on, from an evaluation's per-row predictions. */
function ErrorsPane({ active, dataset }: { active: boolean; dataset: SharedDataset | null }) {
  const projectId = getActiveProjectId();
  return (
    <div className="h-full overflow-y-auto p-4">
      {projectId ? <ErrorsView projectId={projectId} dataset={dataset} active={active} /> : <p className="text-xs text-muted-foreground">Open a project to see where its models fail.</p>}
    </div>
  );
}

/** Find better settings for the model on the canvas, scored on the validation rows. */
function TunePane({ active, props }: { active: boolean; props: DockProps }) {
  const projectId = getActiveProjectId();
  return (
    <div className="h-full overflow-y-auto p-4">
      {projectId ? (
        <TuneView projectId={projectId} nodes={props.nodes} dataset={props.dataset} active={active} onApply={props.onApplyTuning} onTrain={props.canTrain ? props.onTrain : undefined} canEdit={props.canEdit} connections={props.connections} training={props.trainingSettings} onApplyTraining={props.onApplyTrainingSettings} />
      ) : (
        <p className="text-xs text-muted-foreground">Open a project to tune a model.</p>
      )}
    </div>
  );
}

export function Dock(props: DockProps) {
  const { state, onChange, training, problems, pinned, codeFilename } = props;
  const { run } = training;
  const kept = useKeptModel();
  // Most TF.js runs report each epoch as data; the rest, and every Python run, only print them.
  const epochs = useMemo(() => (run.epochs.length > 0 ? run.epochs : epochsFromLog(run.lines)), [run.epochs, run.lines]);
  const status = statusLine(training, epochs, codeFilename, pinned, kept, !!props.hub);

  const errors = problems.filter((problem) => problem.severity === "error").length;
  const warnings = problems.length - errors;
  // Runs asked for and not yet finished, in this project: the Runs tab says so without being opened.
  const openProjectId = useSyncExternalStore(subscribeProject, getActiveProjectId, () => null);
  const queued = useTrainingQueue().filter((entry) => entry.projectId === openProjectId && (entry.status === "queued" || entry.status === "starting" || entry.status === "running")).length;
  const tabs: { id: DockTab; label: string; badge?: ReactNode }[] = [
    { id: "run", label: "Run" },
    { id: "runs", label: "Runs", badge: queued > 0 ? <span className="font-mono text-[10.5px] tabular-nums text-primary" title="Runs waiting or going">{queued}</span> : undefined },
    { id: "monitor", label: "Monitor", badge: run.running ? <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" title="Training is running" /> : undefined },
    { id: "resources", label: "Resources" },
    {
      id: "problems",
      label: "Problems",
      badge: (
        <span className={cn("font-mono text-[10.5px] tabular-nums", errors > 0 ? "text-hub-danger" : warnings > 0 ? "text-hub-warn" : "text-muted-foreground/70")}>{problems.length}</span>
      ),
    },
    { id: "code", label: "Code" },
    { id: "compare", label: "Compare" },
    { id: "explain", label: "Explain" },
    { id: "errors", label: "Errors" },
    { id: "tune", label: "Tune" },
  ];

  // Plots need room: Compare and Explain open at least this tall, and stay as tall as the person drags them.
  const pick = (tab: DockTab) =>
    onChange(state.open && state.tab === tab ? { ...state, open: false } : { ...state, open: true, tab, height: tab === "explain" || tab === "errors" || tab === "compare" || tab === "tune" ? Math.max(state.height, TALL_TAB_HEIGHT) : state.height });

  // Drag the top edge to resize.
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const drag = useRef<{ startY: number; startHeight: number } | null>(null);
  const height = dragHeight ?? state.height;
  const onResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startY: event.clientY, startHeight: state.height };
  };
  const onResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    setDragHeight(Math.max(DOCK_MIN_HEIGHT, Math.min(DOCK_MAX_HEIGHT, drag.current.startHeight + drag.current.startY - event.clientY)));
  };
  const onResizeEnd = () => {
    if (!drag.current) return;
    drag.current = null;
    if (dragHeight !== null) onChange({ ...state, height: dragHeight });
    setDragHeight(null);
  };

  // How often each tab is wanted decides which go into the menu first.
  const TAB_PRIORITY: Record<DockTab, number> = { run: 90, runs: 88, monitor: 87, problems: 86, code: 70, resources: 60, compare: 50, explain: 45, errors: 44, tune: 40 };
  const problemCount = problems.length > 0 ? `${plural(errors, "error")} · ${plural(warnings, "warning")}` : "none";
  const barItems: BarItem[] = [
    {
      id: "status",
      priority: 95,
      grow: true,
      basis: 112,
      render: () => (
        <button type="button" onClick={() => pick("run")} title={`${status.text} (show the run)`} className="flex min-w-0 flex-1 items-center gap-2 text-left font-mono text-[11.5px] text-muted-foreground transition-colors hover:text-foreground">
          <span aria-hidden className="shrink-0 text-[12px] font-semibold text-primary">
            $
          </span>
          {status.tone === "busy" && <Loader2 aria-hidden className="h-3 w-3 shrink-0 animate-spin text-primary" />}
          <span className={cn("truncate", status.tone === "bad" && "text-hub-danger")} aria-live="polite">
            {status.text}
          </span>
        </button>
      ),
    },
    ...(run.running
      ? [
          {
            id: "stop",
            priority: 99,
            render: () => (
              <HubButton size="xs" variant="danger" onClick={training.stop}>
                <Square aria-hidden className="h-2.5 w-2.5 fill-current" />
                Stop
              </HubButton>
            ),
          },
        ]
      : []),
    ...tabs.map((tab, index): BarItem => {
      const active = state.open && state.tab === tab.id;
      return {
        id: `tab:${tab.id}`,
        // The open tab never goes into the menu.
        priority: active ? 98 : TAB_PRIORITY[tab.id],
        menu: { label: tab.label, onSelect: () => pick(tab.id), detail: tab.id === "problems" ? problemCount : tab.id === "runs" && queued > 0 ? `${queued} waiting or going` : undefined },
        render: () => (
          <button
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => pick(tab.id)}
            className={cn(
              "flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 font-mono text-[11.5px] transition-colors",
              index === 0 && "ml-1",
              active ? "bg-foreground/[0.07] font-semibold text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
            {tab.badge}
            {active && <ChevronDown aria-hidden className="h-3 w-3 text-muted-foreground" />}
          </button>
        ),
      };
    }),
    {
      id: "toggle",
      priority: 97,
      render: () => (
        <button
          type="button"
          onClick={() => onChange({ ...state, open: !state.open })}
          title={state.open ? "Close the dock" : "Open the dock"}
          aria-label={state.open ? "Close the dock" : "Open the dock"}
          aria-expanded={state.open}
          className="grid h-7 w-7 place-items-center rounded-[7px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          {state.open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
        </button>
      ),
    },
  ];

  return (
    <div className="shrink-0 border-t border-border/70 bg-background/60">
      {state.open && (
        <div className="relative" style={{ height }}>
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize the dock"
            onPointerDown={onResizeStart}
            onPointerMove={onResizeMove}
            onPointerUp={onResizeEnd}
            onPointerCancel={onResizeEnd}
            className="absolute inset-x-0 -top-[3px] z-20 h-[6px] cursor-row-resize transition-colors hover:bg-primary/30"
          />
          <div role="tabpanel" aria-label={tabs.find((tab) => tab.id === state.tab)?.label} className="h-full min-h-0 overflow-hidden border-b border-border/70">
            {state.tab === "run" && <RunPane training={training} epochs={epochs} height={height} canTrain={props.canTrain} onTrain={props.onTrain} codeFilename={codeFilename} kept={kept} hub={!!props.hub} xray={{ nodes: props.nodes, connections: props.connections, trainingSettings: props.trainingSettings, rows: props.dataset?.records.length ? Math.round(props.dataset.records.length * 0.8) : null, canEdit: props.canEdit, onApplyGraphFix: props.onApplyGraphFix, onApplyTraining: props.onApplyTrainingSettings, onSelectNode: props.onSelectNode, onApplyAndCompare: props.onApplyAndCompare }} />}
            {state.tab === "runs" && <RunsPane height={height} canEdit={props.canEdit} onOpenTab={(tab) => onChange({ ...state, open: true, tab, height: Math.max(state.height, TALL_TAB_HEIGHT) })} />}
            {state.tab === "monitor" && <MonitorPane run={run} />}
            {state.tab === "resources" && (
              <ResourcesPane
                nodes={props.nodes}
                estimate={props.estimate}
                warmStart={props.warmStart}
                memory={props.memory}
                memoryBudget={props.memoryBudget}
                runtimeTarget={props.runtimeTarget}
                reachable={props.reachable}
                selected={props.selected}
                onSelectNode={props.onSelectNode}
              />
            )}
            {state.tab === "problems" && <ProblemsPane problems={problems} portability={props.portability} nodes={props.nodes} canEdit={props.canEdit} onSelectNode={props.onSelectNode} onApplyFix={props.onApplyFix} shapeCheck={props.shapeCheck} />}
            {state.tab === "compare" && <ComparePane active={state.open && state.tab === "compare"} />}
            {state.tab === "explain" && <ExplainPane active={state.open && state.tab === "explain"} dataset={props.dataset} />}
            {state.tab === "errors" && <ErrorsPane active={state.open && state.tab === "errors"} dataset={props.dataset} />}
            {state.tab === "tune" && <TunePane active={state.open && state.tab === "tune"} props={props} />}
            {state.tab === "code" && <CodePane code={props.code} pinned={pinned} empty={props.nodes.length === 0} hub={props.hub} modelName={props.modelName} onExport={props.onExport} />}
          </div>
        </div>
      )}

      {/* One row that never wraps: the run's status takes what the tabs leave, and the tabs used least go into a
          "More" menu when the editor area is narrow. The open tab always stays in view. */}
      <div className="flex h-[38px] items-center px-4">
        <PriorityBar items={barItems} gap={4} moreLabel="More tabs" moreWidth={28} moreClassName="h-7 rounded-[7px] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground data-[state=open]:bg-foreground/[0.07] data-[state=open]:text-foreground" moreBefore="toggle" groupRole="tablist" groupLabel="Dock" />
      </div>
    </div>
  );
}
