"use client";

// The builder's three dialogs: how training runs, a model in and out as JSON, and the check before
// a run that is likely to struggle — with, for a run that needs more memory than it may use, the
// changes that would bring it down.

import { useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Cpu, Download, FileUp } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatBytes, formatCompact } from "../datahub/ui/format";
import { HubButton, Pill, Segmented } from "../datahub/ui/hub";
import type { ModelRegistryEntry } from "@/lib/ml/modelRegistry";
import { CopyButton, SelectField, Switch, TextInput } from "../research/kit";
import { isImageManifest } from "./datasetHints";
import { CheckpointSettings } from "./BrowserCheckpoints";
import { TrainingPresets } from "./TrainingPresets";
import { MemoryBars, MemoryBudgetControl, MemoryFixes, budgetText } from "./MemoryCheck";
import type { MemoryBudget } from "./memoryBudget";
import type { MemoryEstimate, MemoryFix } from "./memoryEstimate";
import { nodeTitle } from "./nodeMeta";
import type { ModelEstimate } from "./resourceEstimator";
import type { StartingModel } from "./useStartingModel";
import type { BuilderNodeData, RuntimeTarget, SharedDataset, TrainingSettings } from "./types";
import { LayerBadge, MicroLabel } from "./ui";
import type { GraphFix } from "./shapes";
import { fixesOf, type GraphProblem } from "./validation";
import type { IntegrityReport } from "@/lib/dataHub/integrity/types";

const SHELL = "gap-0 overflow-hidden rounded-[14px] border-border bg-background p-0 sm:rounded-[14px]";

function Header({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-b border-border/70 px-5 pb-3.5 pt-4 pr-12">
      <DialogTitle className="font-display text-[15px] font-semibold tracking-tight">{title}</DialogTitle>
      <DialogDescription className="mt-1 text-[12.5px] leading-snug text-muted-foreground">{children}</DialogDescription>
    </div>
  );
}

function Footer({ children }: { children: ReactNode }) {
  return <div className="flex items-center justify-end gap-2 border-t border-border/70 px-5 py-3">{children}</div>;
}

// ─── Training settings ──────────────────────────────────────────────────────

const BATCH_SIZES = [16, 32, 64, 128];
const CHECKPOINTS: { value: number; label: string }[] = [
  { value: 0, label: "Off" },
  { value: 1, label: "Every epoch" },
  { value: 5, label: "Every 5" },
  { value: 10, label: "Every 10" },
];

function positiveInt(text: string): number | null {
  const value = Math.floor(Number(text));
  return text.trim() !== "" && Number.isFinite(value) && value >= 1 ? value : null;
}

/** A whole number ≥ 1 that can be cleared and retyped; what is stored is always a valid number. */
function CountInput({ id, value, onChange, disabled, className }: { id?: string; value: number; onChange: (value: number) => void; disabled?: boolean; className?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <TextInput
      id={id}
      type="number"
      min={1}
      step={1}
      disabled={disabled}
      value={draft ?? String(value)}
      onChange={(event) => {
        setDraft(event.target.value);
        const parsed = positiveInt(event.target.value);
        if (parsed !== null) onChange(parsed);
      }}
      onBlur={() => setDraft(null)}
      className={cn("font-mono text-[12px]", className)}
    />
  );
}

function SwitchRow({ id, label, hint, checked, onChange, disabled }: { id: string; label: string; hint?: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <label htmlFor={id} className="min-w-0">
        <span className="block text-[12.5px] text-foreground/90">{label}</span>
        {hint && <span className="mt-0.5 block text-[11.5px] leading-snug text-muted-foreground">{hint}</span>}
      </label>
      <Switch id={id} checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  );
}

/** What the generated code does with these settings, in the order it does it. Each sentence
 *  follows a branch of the generators (tfCodeGenerator.ts, pythonCodeGenerator.ts), which differ by
 *  runtime and by the kind of dataset bound. */
function trainingPlan(training: TrainingSettings, dataset: SharedDataset | null, runtimeTarget: RuntimeTarget, classical: string | null, start: StartingModel): string[] {
  const name = training.modelName.trim() || "my-model";
  const remote = runtimeTarget === "remote";
  const split = !!dataset?.headers.includes("split");
  const images = !!dataset && isImageManifest(dataset);

  if (classical) {
    const plan = [`${classical} is a classical algorithm: it is fitted once, with the settings on its own layer. Epochs, batch size, shuffling, early stopping and checkpoints do not apply to it.`];
    if (!dataset) plan.push("No dataset is bound yet. It needs one to fit.");
    else if (split) plan.push(`${dataset.name} has a split column: the “train” rows are fitted, and every other row evaluates the result.`);
    return plan;
  }

  const plan: string[] = [];
  if (training.startFrom && !remote) {
    const from = start.name ?? "the saved model";
    plan.push(
      start.plan
        ? `Begins from the weights of “${from}”: ${start.plan.warm} ${start.plan.warm === 1 ? "layer takes" : "layers take"} them and ${start.plan.cold} ${start.plan.cold === 1 ? "starts" : "start"} fresh.`
        : `Begins from the weights of “${from}”, matched to layers by name.`,
    );
  }
  plan.push(`Trains for ${training.epochs} ${training.epochs === 1 ? "epoch" : "epochs"} in batches of ${training.batchSize}${training.shuffle ? ", shuffling the training rows every epoch" : ", taking the rows in order"}.`);
  // Whether a validation loss exists decides what early stopping watches.
  let validates = false;
  if (!dataset) {
    plan.push(remote ? "No dataset is bound. The script stops with an error until one is." : "No dataset is bound, so the code falls back to a demo on 500 random samples in two classes. Bind a dataset to train on real data.");
  } else if (remote && images) {
    plan.push("A remote kernel cannot read an image dataset; the script stops with an error. Use the browser runtime for images.");
  } else if (remote) {
    validates = true;
    plan.push(split ? `${dataset.name} has a split column: the “train” rows are trained on and every other row validates each epoch.` : `${dataset.name} has no split column, so 20% of its rows are held out for validation.`);
  } else if (images) {
    plan.push(`${split ? "The images marked “train” are" : "Every image is"} trained on, batch by batch. There is no validation pass.`);
  } else if (dataset.queryBacked) {
    plan.push(`${dataset.name} is streamed from its database in pages of 1,000 rows. There is no validation pass.`);
  } else {
    validates = true;
    plan.push(
      split
        ? `${dataset.name} has a split column: “train” rows are trained on, “val” rows validate each epoch, and “test” rows are held out for one evaluation at the end.`
        : `${dataset.name} has no split column, so 20% of its rows are held out for validation, at random and from every class, the same rows on every run. A PrepFlow Dataset Split step controls the split.`,
    );
  }
  if (training.earlyStoppingEnabled) {
    plan.push(`Stops early once the ${validates ? "validation" : "training"} loss has gone ${training.earlyStoppingPatience} ${training.earlyStoppingPatience === 1 ? "epoch" : "epochs"} without improving${remote ? ", and keeps the best weights" : ""}.`);
  }
  if (training.checkpointFrequency > 0) {
    const every = training.checkpointFrequency === 1 ? "every epoch" : `every ${training.checkpointFrequency} epochs`;
    plan.push(remote ? `Saves the weights to ${name}.checkpoint.weights.h5 ${every}, on the kernel.` : `Writes a rolling checkpoint for “${name}” ${every}.`);
  }
  if (training.resume) {
    plan.push(remote ? `Loads ${name}.checkpoint.weights.h5 first, when it exists.` : `Starts from the last checkpoint of “${name}” when one exists. Only the weights come back. The optimizer starts fresh, so this is a warm start.`);
  }
  plan.push(
    remote
      ? `Saves the trained model to ${name}.keras on the kernel.`
      : `Saves the trained model as “${name}”. ${training.checkpointFrequency > 0 ? "Checkpoints go to the project folder, or to this browser when there is none (Save progress in this browser); the model goes" : "It goes"} to the project folder when one is open, and is kept in this browser when none is.`,
  );
  return plan;
}

interface TrainingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  training: TrainingSettings;
  setTraining: (patch: Partial<TrainingSettings>) => void;
  dataset: SharedDataset | null;
  runtimeTarget: RuntimeTarget;
  /** The classical algorithm on the canvas, when the graph is one: these settings do not reach it. */
  classical: string | null;
  /** The models a run can start from, and what is known about the one chosen. */
  models: ModelRegistryEntry[];
  /** How many saved models are left out because each is a head on an encoder: it reads the encoder's vectors, so its weights fit no layer of a graph. */
  encoderModels?: number;
  start: StartingModel;
  nodes: BuilderNodeData[];
  onShowCode: () => void;
  /** "Train on this computer's GPU": opens the design in DLWAY Desktop (lib/portable). Absent when the screen offers no such thing. */
  onTrainOnGpu?: () => void;
  /** Why it cannot be offered for this design (it is browser only), shown in place of the button's hint. */
  gpuBlockedNote?: string | null;
}

/** "Start from": the weights training begins with, and which layers would take them. */
function StartFrom({ training, setTraining, models, encoderModels = 0, start, nodes, runtimeTarget, disabled }: Pick<TrainingDialogProps, "training" | "setTraining" | "models" | "encoderModels" | "start" | "nodes" | "runtimeTarget"> & { disabled: boolean }) {
  const titles = new Map(nodes.map((node) => [node.id, nodeTitle(node)]));
  const chosen = training.startFrom;
  return (
    <div className={cn("space-y-2", disabled && "opacity-50")}>
      <label className="flex flex-col gap-1.5">
        <MicroLabel>Start from</MicroLabel>
        <SelectField aria-label="Start from" value={chosen ?? ""} disabled={disabled} onChange={(event) => setTraining({ startFrom: event.target.value || null })}>
          <option value="">Random weights</option>
          {chosen && !models.some((model) => model.path === chosen) && <option value={chosen}>{start.name ?? chosen}</option>}
          {models.map((model) => (
            <option key={model.path} value={model.path}>
              {model.name} · {model.storage === "browser" ? "this browser" : "project folder"}
            </option>
          ))}
        </SelectField>
        <span className="text-[11.5px] leading-snug text-muted-foreground">
          Begin from a trained model’s weights, as transfer learning does. Weights go to layers by name; a layer that is new, or whose shape changed, starts fresh. Freeze layers on the canvas to keep their weights as they are.
        </span>
        {encoderModels > 0 && (
          <span className="text-[11.5px] leading-snug text-muted-foreground">
            {encoderModels === 1 ? "1 saved model is" : `${encoderModels} saved models are`} not offered: {encoderModels === 1 ? "it is a head" : "each is a head"} on a pretrained encoder and reads that encoder’s vectors, so its weights fit no layer of a graph.
          </span>
        )}
      </label>
      {chosen && runtimeTarget !== "browser" && <p className="text-[11.5px] leading-snug text-hub-warn">Starting weights work in the browser runtime only; a run on the kernel starts from random weights.</p>}
      {chosen && start.status === "loading" && <p className="text-[11.5px] text-muted-foreground">Reading the model…</p>}
      {chosen && start.status === "missing" && (
        <p role="alert" className="text-[11.5px] leading-snug text-hub-danger">
          {start.name ?? "The model"} could not be read. If it is in the project folder, the folder may need reconnecting.
        </p>
      )}
      {chosen && start.plan && (
        <div role="group" aria-label="Which layers take the weights" className="rounded-[9px] border border-border">
          <p className="border-b border-border/70 px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
            {start.plan.warm} take its weights · {start.plan.cold} start fresh
            {start.plan.leftBehind.length > 0 ? ` · ${start.plan.leftBehind.length} of its layers left behind` : ""}
          </p>
          <ul className="max-h-[132px] overflow-y-auto py-1">
            {start.plan.rows.map((row) => (
              <li key={row.nodeId} className="flex items-baseline gap-2 px-3 py-[3px] text-[11.5px]">
                <span className={cn("w-[74px] shrink-0 font-mono text-[10.5px]", row.status === "warm" ? "text-hub-success" : "text-hub-warn")}>{row.status === "warm" ? "weights" : "fresh"}</span>
                <span className="min-w-0 flex-1 truncate" title={row.reason ?? undefined}>
                  <span className="text-foreground/90">{titles.get(row.nodeId) ?? row.layer}</span>
                  {row.reason && <span className="text-muted-foreground">: {row.reason}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function TrainingDialog({ open, onOpenChange, training, setTraining, dataset, runtimeTarget, classical, models, encoderModels, start, nodes, onShowCode, onTrainOnGpu, gpuBlockedNote }: TrainingDialogProps) {
  const customBatch = !BATCH_SIZES.includes(training.batchSize);
  const off = classical !== null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(SHELL, "max-w-[820px]")}>
        <Header title="Training settings">How the generated code fits the model. Changes apply to the next run and are saved with the graph.</Header>
        <div className="grid max-h-[min(70vh,560px)] grid-cols-1 overflow-y-auto md:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
          <div className="space-y-5 px-5 py-4">
            <label className="flex flex-col gap-1.5">
              <MicroLabel>Model name</MicroLabel>
              <TextInput value={training.modelName} onChange={(event) => setTraining({ modelName: event.target.value })} placeholder="my-model" spellCheck={false} className="font-mono text-[12px]" />
              <span className="text-[11.5px] leading-snug text-muted-foreground">Names the saved model and its checkpoints.</span>
            </label>

            {off && (
              <p className="rounded-lg border border-border bg-foreground/[0.03] px-3 py-2 text-[12px] leading-snug text-muted-foreground">
                The settings below shape a neural network’s training loop. {classical} has none, so they are off.
              </p>
            )}

            <StartFrom training={training} setTraining={setTraining} models={models} encoderModels={encoderModels} start={start} nodes={nodes} runtimeTarget={runtimeTarget} disabled={off} />

            {runtimeTarget === "browser" && !off && <TrainingPresets training={training} setTraining={setTraining} />}

            <div className={cn("grid grid-cols-[110px_minmax(0,1fr)] gap-4", off && "opacity-50")}>
              <label className="flex flex-col gap-1.5">
                <MicroLabel>Epochs</MicroLabel>
                <CountInput value={training.epochs} onChange={(epochs) => setTraining({ epochs })} disabled={off} />
              </label>
              <div className="flex flex-col gap-1.5">
                <MicroLabel>Batch size</MicroLabel>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span role="radiogroup" aria-label="Batch size" className="flex flex-wrap gap-1">
                    {BATCH_SIZES.map((size) => (
                      <Pill key={size} role="radio" aria-checked={training.batchSize === size} active={training.batchSize === size} disabled={off} onClick={() => setTraining({ batchSize: size })} className="font-mono">
                        {size}
                      </Pill>
                    ))}
                  </span>
                  <label className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                    other
                    <CountInput value={training.batchSize} onChange={(batchSize) => setTraining({ batchSize })} disabled={off} className={cn("h-7 w-[72px]", !customBatch && "text-muted-foreground")} />
                  </label>
                </div>
              </div>
            </div>

            <SwitchRow id="training-shuffle" label="Shuffle every epoch" checked={training.shuffle} onChange={(shuffle) => setTraining({ shuffle })} disabled={off} />

            <SwitchRow
              id="training-xray"
              label="X-ray: look inside each layer after every epoch"
              hint="Measures what each layer does on a fixed batch of rows (its activations, its gradients, how far its weights moved) and says what looks wrong, at the layer: dead units, gradients that fade, a learning rate that is off. Training is unchanged. Probes fewer rows if it would slow training by more than 5%."
              checked={training.xray === true}
              onChange={(xray) => setTraining({ xray: xray ? true : undefined, ...(xray ? null : { xrayDetailed: undefined }) })}
              disabled={off}
            />
            {training.xray === true && (
              <SwitchRow
                id="training-xray-detailed"
                label="Detailed: about four probes an epoch"
                hint="Short runs (under five epochs) get these in their first epoch anyway."
                checked={training.xrayDetailed === true}
                onChange={(xrayDetailed) => setTraining({ xrayDetailed: xrayDetailed ? true : undefined })}
                disabled={off}
              />
            )}

            <div className={cn("flex items-start justify-between gap-4 text-[12.5px] text-foreground/90", off && "opacity-50")}>
              <span className="min-w-0">
                Runs
                <span className="mt-0.5 block text-[11.5px] leading-snug text-muted-foreground">
                  {(training.repeats ?? 1) > 1
                    ? `The run and ${(training.repeats ?? 1) - 1} more, each with the next seed, as one group: the Runs tab shows their mean and its 95% interval, which is what a single run cannot say. The others wait in the queue.`
                    : "One run gives one number, and a different seed would have given another. Three or five runs give the number and how much it moves."}
                </span>
              </span>
              <span role="radiogroup" aria-label="Runs" className="flex shrink-0 gap-1">
                {[1, 3, 5].map((count) => (
                  <Pill key={count} role="radio" aria-checked={(training.repeats ?? 1) === count} active={(training.repeats ?? 1) === count} disabled={off} onClick={() => setTraining({ repeats: count === 1 ? undefined : count })} className="font-mono">
                    {count}
                  </Pill>
                ))}
              </span>
            </div>

            {(training.repeats ?? 1) > 1 && (
              <SwitchRow
                id="training-same-split"
                label="Hold out the same rows in every run"
                hint="Then the seeds change only the starting weights, dropout and the order of the rows, and two designs can be compared run against run (pin the seed for both). Off, each seed holds out its own rows, which measures how much the result moves with the rows too. For neural networks on data without a split column."
                checked={training.sameSplit === true}
                onChange={(sameSplit) => setTraining({ sameSplit: sameSplit ? true : undefined })}
                disabled={off}
              />
            )}

            <SwitchRow
              id="training-seed-pin"
              label="Use the same seed every run"
              hint="Every run has a seed that decides its starting weights, dropout, the order of the rows and which rows are held out for validation (when the data does not say). A new one is drawn for each run and kept with it, so any run can be done again. Pin one to get the same run each time."
              checked={training.seed !== undefined}
              onChange={(pinned) => setTraining({ seed: pinned ? 42 : undefined })}
              disabled={off}
            />
            {training.seed !== undefined && (
              <label className="flex items-center justify-between gap-4 text-[12.5px] text-foreground/90">
                <span className="min-w-0">Seed</span>
                <CountInput value={training.seed} onChange={(seed) => setTraining({ seed })} disabled={off} className="h-7 w-[110px] shrink-0" />
              </label>
            )}

            <div className="space-y-3">
              <SwitchRow
                id="training-early-stopping"
                label="Early stopping"
                hint="Stop when the loss stops improving, instead of running every epoch."
                checked={training.earlyStoppingEnabled}
                onChange={(earlyStoppingEnabled) => setTraining({ earlyStoppingEnabled })}
                disabled={off}
              />
              {training.earlyStoppingEnabled && !off && (
                <label className="flex items-center gap-2 text-[12px] text-foreground/85">
                  Patience
                  <CountInput value={training.earlyStoppingPatience} onChange={(earlyStoppingPatience) => setTraining({ earlyStoppingPatience })} className="h-7 w-[72px]" />
                  <span className="text-muted-foreground">epochs with no improvement</span>
                </label>
              )}
            </div>

            <div className={cn("space-y-3", off && "opacity-50")}>
              <div className="flex flex-col gap-1.5">
                <MicroLabel>Checkpoints</MicroLabel>
                <span role="radiogroup" aria-label="Checkpoints" className="flex flex-wrap gap-1">
                  {CHECKPOINTS.map((option) => (
                    <Pill
                      key={option.value}
                      role="radio"
                      aria-checked={training.checkpointFrequency === option.value}
                      active={training.checkpointFrequency === option.value}
                      disabled={off}
                      onClick={() => setTraining({ checkpointFrequency: option.value })}
                    >
                      {option.label}
                    </Pill>
                  ))}
                </span>
              </div>
              <SwitchRow
                id="training-resume"
                label="Resume from the last checkpoint"
                hint="A warm start for this model name: weights are restored, the optimizer is not."
                checked={training.resume}
                onChange={(resume) => setTraining({ resume })}
                disabled={off}
              />
              {runtimeTarget === "browser" && !classical && <CheckpointSettings disabled={off} />}
            </div>
          </div>

          <div className="border-t border-border/70 bg-foreground/[0.02] px-5 py-4 md:border-l md:border-t-0">
            <MicroLabel>What the code will do</MicroLabel>
            <ol className="mt-3 space-y-2.5">
              {trainingPlan(training, dataset, runtimeTarget, classical, start).map((step, index) => (
                <li key={index} className="flex gap-2.5 text-[12.5px] leading-snug text-foreground/85">
                  <span aria-hidden className="mt-[1px] grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full bg-primary/[0.12] font-mono text-[10px] font-semibold text-primary">
                    {index + 1}
                  </span>
                  <span className="min-w-0">{step}</span>
                </li>
              ))}
            </ol>
            <HubButton variant="text" size="sm" className="mt-4" onClick={onShowCode}>
              See it in the generated code
            </HubButton>
          </div>
        </div>
        <Footer>
          {onTrainOnGpu && (
            <HubButton
              variant="outline"
              disabled={!!gpuBlockedNote}
              title={gpuBlockedNote ?? "Write this model and its data to the project folder and train it with PyTorch in DLWAY Desktop, on this computer's GPU"}
              onClick={() => {
                onOpenChange(false);
                onTrainOnGpu();
              }}
            >
              <Cpu aria-hidden className="mr-1.5 h-3.5 w-3.5" /> Train on this computer&apos;s GPU
            </HubButton>
          )}
          <span className="flex-1" />
          <HubButton variant="solid" onClick={() => onOpenChange(false)}>
            Done
          </HubButton>
        </Footer>
      </DialogContent>
    </Dialog>
  );
}

// ─── JSON ───────────────────────────────────────────────────────────────────

export type JsonMode = "export" | "import";

interface JsonDialogProps {
  mode: JsonMode | null;
  onModeChange: (mode: JsonMode | null) => void;
  /** The current model as JSON, read when the Export tab is shown. */
  exportJson: () => string;
  fileName: string;
  canImport: boolean;
  /** Loads a model; returns what is wrong with the text, or null once it is on the canvas. */
  onImport: (text: string) => string | null;
  /** Adds a model's layers to what is on the canvas, as a paste does; same return. */
  onAdd: (text: string) => string | null;
}

const TEXTAREA = "h-[320px] w-full resize-none rounded-[10px] border border-border bg-background px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-foreground outline-none focus:border-primary/60 focus:ring-2 focus:ring-primary/15";

export function JsonDialog({ mode, onModeChange, exportJson, fileName, canImport, onImport, onAdd }: JsonDialogProps) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const exported = mode === "export" ? exportJson() : "";

  const download = () => {
    const url = URL.createObjectURL(new Blob([exported], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
  };

  const load = (how: (text: string) => string | null) => {
    const problem = how(text);
    setError(problem);
    if (!problem) {
      setText("");
      onModeChange(null);
    }
  };

  return (
    <Dialog open={mode !== null} onOpenChange={(open) => !open && onModeChange(null)}>
      <DialogContent className={cn(SHELL, "max-w-[680px]")}>
        <Header title="Model JSON">The layers and connections on the canvas, as a file you can keep, share or load back.</Header>
        <div className="px-5 py-4">
          <Segmented<JsonMode>
            value={mode ?? "export"}
            onChange={(next) => {
              setError(null);
              onModeChange(next);
            }}
            options={[
              { value: "export", label: "Export" },
              { value: "import", label: "Import", disabled: !canImport, title: canImport ? undefined : "The canvas is read-only right now" },
            ]}
            className="mb-3 w-fit"
          />
          {mode === "import" ? (
            <>
              <textarea
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  setError(null);
                }}
                aria-label="Model JSON to import"
                aria-invalid={!!error}
                spellCheck={false}
                placeholder={'Paste a model here, or choose a file.\n\n{\n  "version": "1.0",\n  "nodes": [ … ],\n  "connections": [ … ]\n}'}
                className={cn(TEXTAREA, error && "border-hub-danger/60")}
              />
              {error ? (
                <p role="alert" className="mt-2 flex items-start gap-1.5 text-[12px] leading-snug text-foreground/90">
                  <AlertTriangle aria-hidden className="mt-[2px] h-3.5 w-3.5 shrink-0 text-hub-danger" />
                  {error}
                </p>
              ) : (
                <p className="mt-2 text-[11.5px] text-muted-foreground">Load model replaces what is on the canvas; Add to canvas keeps it and sets these layers down beside it. Undo takes either back.</p>
              )}
            </>
          ) : (
            <div className="relative">
              <textarea readOnly value={exported} aria-label="Model JSON" spellCheck={false} className={TEXTAREA} />
              <CopyButton text={exported} label="Copy JSON" className="absolute right-2.5 top-2.5" />
            </div>
          )}
        </div>
        <Footer>
          {mode === "import" ? (
            <>
              <input
                ref={file}
                type="file"
                accept=".json,application/json"
                aria-label="Choose a model JSON file"
                tabIndex={-1}
                className="sr-only"
                onChange={(event) => {
                  const chosen = event.target.files?.[0];
                  event.target.value = "";
                  if (!chosen) return;
                  void chosen.text().then((content) => {
                    setText(content);
                    setError(null);
                  });
                }}
              />
              <HubButton onClick={() => file.current?.click()}>
                <FileUp aria-hidden className="h-3 w-3" />
                Choose file
              </HubButton>
              <span className="flex-1" />
              <HubButton onClick={() => onModeChange(null)}>Cancel</HubButton>
              <HubButton disabled={!text.trim()} onClick={() => load(onAdd)} title="Keep what is on the canvas and add these layers to it">
                Add to canvas
              </HubButton>
              <HubButton variant="solid" disabled={!text.trim()} onClick={() => load(onImport)}>
                Load model
              </HubButton>
            </>
          ) : (
            <>
              <HubButton onClick={download}>
                <Download aria-hidden className="h-3 w-3" />
                Download {fileName}
              </HubButton>
              <span className="flex-1" />
              <HubButton variant="solid" onClick={() => onModeChange(null)}>
                Done
              </HubButton>
            </>
          )}
        </Footer>
      </DialogContent>
    </Dialog>
  );
}

// ─── Before training ────────────────────────────────────────────────────────

/** A run that needs more memory than it may use: the estimate, the budget, and what would help. */
export interface MemoryCheckInfo {
  memory: MemoryEstimate;
  budget: MemoryBudget;
  fixes: MemoryFix[];
  /** The fixes ticked to begin with: enough of them, from the largest saving down, to fit. */
  chosen: string[];
  /** What the run would need with these fixes applied together. */
  after: (fixes: MemoryFix[]) => MemoryEstimate;
}

interface PreTrainDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nodes: BuilderNodeData[];
  estimate: ModelEstimate | null;
  /** What the run needs at the current batch size. */
  memory: MemoryEstimate | null;
  /** Set when that is more than the budget. */
  memoryCheck: MemoryCheckInfo | null;
  problems: GraphProblem[];
  runtimeTarget: RuntimeTarget;
  /** Nothing is bound, so the run would not train on real data. */
  noDataset: boolean;
  canEdit: boolean;
  onApplyFix: (problem: GraphProblem, fix?: GraphFix) => void;
  onShowLayer: (id: string) => void;
  onShowProblems: () => void;
  onTrain: () => void;
  /** Makes the chosen memory fixes, as one edit, and trains. */
  onApplyAndTrain: (fixes: MemoryFix[]) => void;
  /** What the check of the data found (lib/dataHub/integrity): the findings that make results unreliable are listed here, and the person can go on regardless. */
  integrity?: IntegrityReport | null;
  onOpenDataHub?: () => void;
}

/** Asked before a run with something against it: a problem in the graph that a run would trip
 *  over, no dataset, more memory than the budget allows, or a model heavy enough that the runtime
 *  may not manage. A problem with a one-step repair can be repaired here, and memory fixes can be
 *  applied and the run started in one go; otherwise it shows where to look and leaves the choice. */
export function PreTrainDialog(props: PreTrainDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className={cn(SHELL, "max-w-[580px]")}>
        {/* Mounted while the dialog is open, so what is ticked starts afresh each time. */}
        <PreTrainBody {...props} />
      </DialogContent>
    </Dialog>
  );
}

function PreTrainBody({ onOpenChange, nodes, estimate, memory, memoryCheck, problems, runtimeTarget, noDataset, canEdit, onApplyFix, onShowLayer, onShowProblems, onTrain, onApplyAndTrain, integrity, onOpenDataHub }: PreTrainDialogProps) {
  const dataBlocking = integrity ? integrity.findings.filter((finding) => finding.severity === "blocking") : [];
  const errors = problems.filter((problem) => problem.severity === "error" || problem.fails);
  const cannotGenerate = errors.some((problem) => problem.id === "codegen");
  const heavy = (estimate?.warnings.length ?? 0) > 0;
  const over = memoryCheck !== null;
  const clear = errors.length === 0 && !heavy && !noDataset && !over && dataBlocking.length === 0;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const heaviest = estimate
    ? [...estimate.perLayerParams.entries()]
        .filter(([id, layer]) => layer.params > 0 && byId.has(id))
        .sort((a, b) => b[1].params - a[1].params)
        .slice(0, 3)
    : [];

  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(memoryCheck?.chosen ?? []));
  const picked = memoryCheck ? memoryCheck.fixes.filter((fix) => chosen.has(fix.id)) : [];
  const after = memoryCheck && picked.length > 0 ? memoryCheck.after(picked) : null;
  const fits = !!after && memoryCheck?.budget.bytes != null && after.totalBytes <= memoryCheck.budget.bytes;
  const where = runtimeTarget === "remote" ? "on the attached kernel" : "in this browser";
  const needed = memoryCheck ? `${formatBytes(memoryCheck.memory.totalBytes)} needed at batch ${memoryCheck.memory.batchSize} · ${budgetText(memoryCheck.budget)}` : "";

  return (
    <>
      <Header title={errors.length > 0 ? "This graph has problems" : noDataset ? "No dataset is bound" : over ? "Estimated memory exceeds the budget" : heavy ? "This is a heavy model" : dataBlocking.length > 0 ? "The data may make results look better than they are" : "Ready to train"}>
        {errors.length > 0
          ? "Training may fail or build something other than what the canvas shows."
          : noDataset
            ? "There is nothing real to train on yet."
            : over
              ? needed
              : heavy
                ? `It may be slow, or run out of memory, ${where}.`
                : dataBlocking.length > 0
                  ? `The check of the data scored ${integrity!.score} of 100. ${integrity!.headline}`
                  : "What was in the way has been repaired."}
      </Header>
      <div className={cn("max-h-[min(64vh,520px)] space-y-4 overflow-y-auto px-5 py-4", clear && "hidden")}>
        {noDataset && (
          <p className="flex items-start gap-2 text-[12.5px] leading-snug text-foreground/90">
            <AlertTriangle aria-hidden className="mt-[2px] h-3.5 w-3.5 shrink-0 text-hub-warn" />
            <span>
              {runtimeTarget === "remote"
                ? "Without a dataset the generated script stops with an error."
                : "Without a dataset the generated code trains on 500 random samples in two classes, a smoke test that only fits a model with a flat Input and a 2-unit output."}{" "}
              Choose a dataset in the header to train on real data.
            </span>
          </p>
        )}
        {errors.length > 0 && (
          <ul className="space-y-1.5">
            {errors.slice(0, 5).map((problem) => (
              <li key={problem.id} className="flex items-start gap-2 text-[12.5px] leading-snug text-foreground/90">
                <AlertTriangle aria-hidden className={cn("mt-[2px] h-3.5 w-3.5 shrink-0", problem.severity === "error" ? "text-hub-danger" : "text-hub-warn")} />
                <span className="min-w-0 flex-1">{problem.message}</span>
                {canEdit &&
                  fixesOf(problem)
                    .slice(0, 2)
                    .map((fix) => (
                      <HubButton key={fix.label} size="xs" variant="outline" onClick={() => onApplyFix(problem, fix)}>
                        {fix.label}
                      </HubButton>
                    ))}
                {problem.nodeId && (
                  <HubButton
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      onShowLayer(problem.nodeId!);
                      onOpenChange(false);
                    }}
                  >
                    Show layer
                  </HubButton>
                )}
              </li>
            ))}
            {errors.length > 5 && <li className="pl-[22px] text-[12px] text-muted-foreground">and {errors.length - 5} more</li>}
          </ul>
        )}

        {dataBlocking.length > 0 && (
          <section aria-label="Data" className="space-y-2">
            <MicroLabel>Data check · {integrity!.context.splitSource === "simulated" ? "on the split this run would make" : integrity!.context.splitSource === "column" ? "on the data's own split" : "no split"}</MicroLabel>
            <ul className="space-y-2">
              {dataBlocking.slice(0, 4).map((finding) => (
                <li key={finding.id} className="flex items-start gap-2 text-[12.5px] leading-snug text-foreground/90">
                  <AlertTriangle aria-hidden className="mt-[2px] h-3.5 w-3.5 shrink-0 text-hub-danger" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-foreground">{finding.title}</span>
                    <span className="block text-muted-foreground">{finding.why}</span>
                  </span>
                </li>
              ))}
              {dataBlocking.length > 4 && <li className="pl-[22px] text-[12px] text-muted-foreground">and {dataBlocking.length - 4} more</li>}
            </ul>
            <p className="text-[11.5px] leading-snug text-muted-foreground">Training is not stopped: you can go on, and the run records that you did. {onOpenDataHub && <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => { onOpenChange(false); onOpenDataHub(); }}>Fix it in the Data Hub</button>}</p>
          </section>
        )}

        {memoryCheck && (
          <section aria-label="Memory" className="space-y-3">
            {/* Under another headline, the memory finding still needs saying. */}
            {(errors.length > 0 || noDataset) && (
              <p className="flex items-start gap-2 text-[12.5px] leading-snug text-foreground/90">
                <AlertTriangle aria-hidden className="mt-[2px] h-3.5 w-3.5 shrink-0 text-hub-warn" />
                <span>Estimated memory exceeds the budget: {needed}.</span>
              </p>
            )}
            <MemoryBars memory={memoryCheck.memory} nodes={nodes} />
            <p className="text-[11.5px] leading-snug text-muted-foreground">
              {formatBytes(memoryCheck.memory.parameterBytes)} for parameters (weights, gradients, optimizer state) and {formatBytes(memoryCheck.memory.activationBytes)} for the activations kept for the backward pass, which
              grow with the batch. An estimate from the layers&apos; shapes. <MemoryBudgetControl runtime={runtimeTarget} budget={memoryCheck.budget} />
            </p>
            {memoryCheck.fixes.length > 0 ? (
              <div>
                <MicroLabel>Suggestions</MicroLabel>
                <div className="mt-1.5">
                  <MemoryFixes
                    fixes={memoryCheck.fixes}
                    nodes={nodes}
                    chosen={chosen}
                    disabled={!canEdit}
                    onToggle={(id) =>
                      setChosen((current) => {
                        const next = new Set(current);
                        if (next.has(id)) next.delete(id);
                        else next.add(id);
                        return next;
                      })
                    }
                  />
                </div>
                {after && (
                  <p className={cn("mt-2.5 font-mono text-[11.5px]", fits ? "text-hub-success" : "text-hub-warn")} aria-live="polite">
                    after fixes ~{formatBytes(after.totalBytes)} {fits ? "✓" : "· still over the budget"}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-[12px] leading-snug text-muted-foreground">No single change brings this far enough down. Fewer or narrower layers, or a smaller input, lower what a run needs.</p>
            )}
          </section>
        )}

        {heavy && estimate && (
          <>
            <ul className="space-y-1.5">
              {estimate.warnings.map((warning, index) => (
                <li key={index} className="flex items-start gap-2 text-[12.5px] leading-snug text-foreground/90">
                  <AlertTriangle aria-hidden className="mt-[2px] h-3.5 w-3.5 shrink-0 text-hub-warn" />
                  {warning}
                </li>
              ))}
            </ul>
            <dl className="grid grid-cols-2 gap-2">
              <div className="rounded-[9px] border border-border px-3 py-2">
                <dt>
                  <MicroLabel>Parameters</MicroLabel>
                </dt>
                <dd className="mt-0.5 font-mono text-sm text-foreground">{estimate.totalParams.toLocaleString()}</dd>
              </div>
              <div className="rounded-[9px] border border-border px-3 py-2">
                <dt>
                  <MicroLabel>Training memory</MicroLabel>
                </dt>
                <dd className="mt-0.5 font-mono text-sm text-foreground">~{formatBytes(memory ? memory.totalBytes : estimate.estimatedVRAMBytes)}</dd>
              </div>
            </dl>
            {heaviest.length > 0 && !memoryCheck && (
              <div>
                <MicroLabel>Where the weight is</MicroLabel>
                <ul className="mt-2 space-y-1">
                  {heaviest.map(([id, layer]) => {
                    const node = byId.get(id)!;
                    return (
                      <li key={id} className="flex items-center gap-2.5 rounded-lg border border-border px-2.5 py-1.5">
                        <LayerBadge type={node.type} size={22} />
                        <span className="min-w-0 flex-1 truncate text-[12.5px] text-foreground/90">{nodeTitle(node)}</span>
                        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                          {formatCompact(layer.params)} · {Math.round((layer.params / Math.max(1, estimate.totalParams)) * 100)}%
                        </span>
                        <HubButton
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            onShowLayer(id);
                            onOpenChange(false);
                          }}
                        >
                          Show layer
                        </HubButton>
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-2 text-[11.5px] leading-snug text-muted-foreground">Fewer units or filters in these layers, or a smaller batch size, lowers what a run needs.</p>
              </div>
            )}
          </>
        )}
      </div>
      <Footer>
        {errors.length > 0 && (
          <HubButton
            onClick={() => {
              onShowProblems();
              onOpenChange(false);
            }}
          >
            Review problems
          </HubButton>
        )}
        <span className="flex-1" />
        <HubButton onClick={() => onOpenChange(false)}>Cancel</HubButton>
        {/* Once everything raised here has been repaired, this is simply Train. */}
        <HubButton
          variant={clear ? "gradient" : "outline"}
          disabled={cannotGenerate}
          title={cannotGenerate ? "No training code can be generated from this graph" : undefined}
          onClick={() => {
            onOpenChange(false);
            onTrain();
          }}
        >
          {clear ? "Train" : "Train anyway"}
        </HubButton>
        {memoryCheck && picked.length > 0 && canEdit && (
          <HubButton
            variant="gradient"
            disabled={cannotGenerate}
            title="Make the ticked changes, as one edit you can undo, and start training"
            onClick={() => {
              onOpenChange(false);
              onApplyAndTrain(picked);
            }}
          >
            Apply &amp; train
          </HubButton>
        )}
      </Footer>
    </>
  );
}
