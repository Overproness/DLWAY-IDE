"use client";

// One run on the Fine-Tune screen: its progress as it happens (the epochs charted, a table of them),
// and — when it has finished or been stopped — how the tuned model compares with the base on the
// rows held out for validation, with the rows that were left out and what to do next.

import { Loader2 } from "lucide-react";
import { AddToPipelineMenu } from "@/components/studio/pipelines/AddToPipelineMenu";
import { browserModelPath } from "@/lib/ml/browserModels";
import { designOfModel, openDeploymentWith, openModelDesign } from "@/lib/ml/modelSaving";
import { stepForAsset, suggestedPipelineName } from "@/lib/pipelines/operations/addToPipeline";
import { getActiveProject } from "@/lib/project-store";
import { cn } from "@/lib/utils";
import { HubButton, ProgressBar, Tag } from "../datahub/ui/hub";
import { RunChart, formatMetric, type ChartSeries } from "../builder/RunChart";
import { Card, Facts, SectionHeader } from "../research/kit";
import type { EpochPoint } from "@/lib/fineTune/run";
import { KernelControls, KernelLog, KernelResultActions, KernelSpinner, RecoveryList, StepLoss, kernelFacts, loraProgress, loraResultDescription, type KernelHandlers } from "./KernelPanels";
import type { RunView } from "./runView";

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

/** What a head tune in progress is doing before it trains: downloading the encoder, then reading the rows with it. */
function headProgress(view: RunView): { text: string; pct: number } | null {
  const phase = view.phase;
  if (view.method !== "head" || !phase || phase.phase === "training") return null;
  if (phase.phase === "loading") {
    const file = phase.file ? phase.file.split("/").pop() : null;
    const pct = typeof phase.progress === "number" ? Math.round(phase.progress) : null;
    return { text: `Loading the encoder ${view.baseModelName}${file ? `: ${file}` : ""}${pct !== null ? ` ${pct}%` : ""}. The first time it is downloaded; the browser keeps it.`, pct: pct ?? 0 };
  }
  const known = phase.cached > 0 ? ` · ${phase.cached.toLocaleString()} already read this session` : "";
  const where = phase.device === "webgpu" ? " · on the graphics card" : "";
  return { text: `Reading the rows with the encoder: ${phase.done.toLocaleString()} of ${phase.total.toLocaleString()}${phase.rowsPerSecond > 0 ? ` · ${Math.round(phase.rowsPerSecond)} a second` : ""}${where}${known}`, pct: phase.total > 0 ? (phase.done / phase.total) * 100 : 0 };
}

/** What the tuned model is set against: a base model, or, for a head, always answering the most common class. */
const baseName = (view: RunView) =>
  view.method === "head" || (view.method === "lora" && view.classNames.length > 0) ? "always answering the most common class" : view.method === "lora" ? "the model before tuning" : "the base model";

function series(epochs: EpochPoint[], train: "loss" | "accuracy", validation: "valLoss" | "valAccuracy"): ChartSeries[] {
  const points = (key: "loss" | "accuracy" | "valLoss" | "valAccuracy") =>
    epochs.flatMap((epoch) => (epoch[key] === undefined ? [] : [{ epoch: epoch.epoch, value: epoch[key] as number }]));
  return [
    { key: "train", points: points(train) },
    { key: "validation", points: points(validation) },
  ];
}

// ─── Progress ───────────────────────────────────────────────────────────────

export function ProgressPanel({ view, waiting, onStop, kernel }: { view: RunView; waiting: string | null; onStop: () => void; kernel?: KernelHandlers }) {
  const last = view.epochs[view.epochs.length - 1];
  const total = last?.totalEpochs ?? view.hyperparams?.epochs ?? 0;
  const running = view.status === "running";
  const hasAccuracy = view.epochs.some((epoch) => epoch.accuracy !== undefined);
  const progress = running ? headProgress(view) : null;
  // A run on a kernel says what it is doing in its own words, and is stopped by asking.
  const lora = running && view.method === "lora" && kernel ? loraProgress(view) : null;
  return (
    <Card className="space-y-4 p-4">
      <SectionHeader
        title={running ? (lora ? lora.title : progress ? (view.phase?.phase === "loading" ? "Loading the encoder" : "Reading the rows") : "Training") : "Epochs"}
        right={
          running ? (
            lora && kernel ? (
              <KernelControls view={view} onStop={onStop} handlers={kernel} />
            ) : (
              <HubButton variant="danger" size="sm" onClick={onStop} title="Stop the run. With validation rows, the best epoch so far is kept.">
                Stop
              </HubButton>
            )
          ) : undefined
        }
        description={
          running
            ? lora
              ? lora.description
              : waiting
              ? waiting
              : progress
                ? progress.text
                : last
                  ? `Epoch ${last.epoch} of ${total}${view.base ? ` · ${baseName(view)} starts at loss ${formatMetric(view.base.loss)}${view.base.accuracy !== undefined ? `, ${percent(view.base.accuracy)}` : ""} on the validation rows` : ""}`
                  : "Starting the TF.js worker…"
            : undefined
        }
      />
      {running && <ProgressBar pct={lora ? lora.pct : progress ? progress.pct : total > 0 ? ((last?.epoch ?? 0) / total) * 100 : 0} />}
      {view.epochs.length > 0 && (
        <div className={cn("grid gap-4", hasAccuracy && "@3xl:grid-cols-2")}>
          <div>
            <p className="mb-1 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80">Loss</p>
            <RunChart metric="loss" series={series(view.epochs, "loss", "valLoss")} height={180} />
          </div>
          {hasAccuracy && (
            <div>
              <p className="mb-1 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80">Accuracy</p>
              <RunChart metric="accuracy" series={series(view.epochs, "accuracy", "valAccuracy")} height={180} />
            </div>
          )}
        </div>
      )}
      {view.epochs.length > 0 && (
        <div className="max-h-[220px] overflow-auto rounded-[9px] border border-border">
          <table className="w-full border-collapse text-[12px]">
            <thead className="sticky top-0 bg-background">
              <tr className="text-left font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80">
                {["Epoch", "Loss", "Val loss", "Accuracy", "Val accuracy"].map((heading) => (
                  <th key={heading} scope="col" className="border-b border-border/70 px-3 py-1.5 font-normal">
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="font-mono tabular-nums">
              {[...view.epochs].reverse().map((epoch) => (
                <tr key={epoch.epoch} className={cn("border-b border-border/40", view.result?.bestEpoch === epoch.epoch && "bg-hub-success/[0.07]")}>
                  <td className="px-3 py-1">
                    {epoch.epoch}
                    {view.result?.bestEpoch === epoch.epoch && <span className="ml-1.5 text-[10px] text-hub-success">best</span>}
                  </td>
                  <td className="px-3 py-1">{epoch.loss === undefined ? "-" : formatMetric(epoch.loss)}</td>
                  <td className="px-3 py-1">{epoch.valLoss === undefined ? "-" : formatMetric(epoch.valLoss)}</td>
                  <td className="px-3 py-1">{epoch.accuracy === undefined ? "-" : percent(epoch.accuracy)}</td>
                  <td className="px-3 py-1">{epoch.valAccuracy === undefined ? "-" : percent(epoch.valAccuracy)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {running && view.epochs.length === 0 && !progress && !lora && (
        <p className="flex items-center gap-2 text-[12px] text-muted-foreground">
          <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> The first epoch is on its way.
        </p>
      )}
      {view.method === "lora" && (
        <>
          <StepLoss view={view} />
          <RecoveryList view={view} />
          {lora && <KernelSpinner view={view} />}
          <KernelLog view={view} />
        </>
      )}
    </Card>
  );
}

// ─── Result ─────────────────────────────────────────────────────────────────

function Confusion({ matrix, classNames, caption }: { matrix: number[][]; classNames: string[]; caption: string }) {
  const largest = Math.max(1, ...matrix.flat());
  return (
    <figure className="min-w-0">
      <figcaption className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80">{caption}</figcaption>
      <div className="overflow-x-auto">
        <table aria-label={caption} className="border-collapse text-[11px]">
          <thead>
            <tr>
              <th className="px-1.5 py-1 text-right font-normal text-muted-foreground/70" />
              {classNames.map((name) => (
                <th key={name} scope="col" className="max-w-[72px] truncate px-1.5 py-1 text-center font-mono font-normal text-muted-foreground" title={name}>
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.map((row, actual) => (
              <tr key={classNames[actual] ?? actual}>
                <th scope="row" className="max-w-[88px] truncate px-1.5 py-1 text-right font-mono font-normal text-muted-foreground" title={classNames[actual]}>
                  {classNames[actual] ?? actual}
                </th>
                {row.map((count, predicted) => (
                  <td
                    key={predicted}
                    style={{ backgroundColor: count > 0 ? `hsl(var(--primary) / ${(0.12 + 0.55 * (count / largest)).toFixed(2)})` : undefined }}
                    className={cn("h-8 min-w-8 border border-border/60 px-1.5 text-center font-mono tabular-nums", actual === predicted ? "font-semibold text-foreground" : "text-foreground/80", count === 0 && "text-muted-foreground/50")}
                  >
                    {count}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

function Compare({ label, base, tuned, format, better, baseName }: { label: string; base: number | undefined; tuned: number | undefined; format: (value: number) => string; better: "higher" | "lower"; baseName: string }) {
  if (base === undefined || tuned === undefined) return null;
  const improved = better === "higher" ? tuned > base : tuned < base;
  const same = tuned === base;
  return (
    <div className="rounded-[10px] border border-border px-3.5 py-3">
      <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80">{label}</p>
      <p className="mt-1.5 flex items-baseline gap-2 font-mono tabular-nums">
        <span className="text-[13px] text-muted-foreground">{format(base)}</span>
        <span aria-hidden className="text-muted-foreground/60">→</span>
        <span className={cn("text-[20px] font-semibold", same ? "text-foreground" : improved ? "text-hub-success" : "text-hub-danger")}>{format(tuned)}</span>
      </p>
      <p className="mt-1 text-[11px] text-muted-foreground">{same ? "unchanged" : improved ? `better than ${baseName}` : `worse than ${baseName}`}</p>
    </div>
  );
}

export function ResultPanel({ view, onTuneAgain, onSaveRecipe, kernel }: { view: RunView; onTuneAgain: (modelAssetId: string) => void; onSaveRecipe?: () => void; kernel?: KernelHandlers }) {
  const projectId = getActiveProject()?.id;
  const result = view.result;
  const kept = view.tunedModelAssetId;
  const head = view.method === "head";
  const lora = view.method === "lora";
  const leftOut = (view.rows?.droppedMissingTarget ?? 0) + (view.rows?.droppedUnseenLabel ?? 0) + (view.rows?.droppedBlankInput ?? 0) + (view.rows?.droppedUnreadable ?? 0);
  const compared = !!result?.base && !!result.tuned;

  return (
    <Card tone={view.status === "failed" ? "danger" : undefined} className="space-y-4 p-4">
      <SectionHeader
        title={view.status === "failed" ? "The run failed" : view.status === "stopped" ? "Stopped" : "Result"}
        description={
          lora
            ? loraResultDescription(view)
            : view.status === "failed"
            ? view.error
            : kept
              ? `“${view.title}” was saved as a new model${view.status === "stopped" ? " (the best epoch so far)" : ""}. ${head ? `The encoder “${view.baseModelName}” was only read, never changed.` : `“${view.baseModelName}” is unchanged.`}`
              : view.status === "stopped"
                ? "Nothing was kept: with no validation rows there is no way to say which epoch was best."
                : undefined
        }
        right={
          <>
            {result?.bestEpoch ? <Tag tone="success" filled>best epoch {result.bestEpoch}</Tag> : null}
            {view.epochs.length > 0 && view.epochs.length < (view.hyperparams?.epochs ?? 0) && view.status === "done" && <Tag tone="accent">stopped early</Tag>}
          </>
        }
      />

      {view.warnings.map((warning) => (
        <p key={warning} className="flex items-start gap-2 rounded-[9px] border border-hub-warn/40 bg-hub-warn/[0.06] px-3 py-2 text-[12px] leading-snug">
          <span aria-hidden className="mt-[1px] text-hub-warn">!</span>
          <span>{warning}</span>
        </p>
      ))}

      {compared ? (
        <>
          <div className="grid gap-3 @xl:grid-cols-2">
            <Compare label="Validation loss" base={result!.base!.loss} tuned={result!.tuned!.loss} format={formatMetric} better="lower" baseName={baseName(view)} />
            <Compare label="Validation accuracy" base={result!.base!.accuracy} tuned={result!.tuned!.accuracy} format={percent} better="higher" baseName={baseName(view)} />
          </div>
          {result!.tunedConfusion && result!.baseConfusion && view.classNames.length > 0 && (
            <div className="grid gap-5 @3xl:grid-cols-2">
              <Confusion matrix={result!.baseConfusion} classNames={view.classNames} caption={head || (lora && view.classNames.length > 0) ? "Always the most common class, on the validation rows" : "Base model on the validation rows"} />
              <Confusion matrix={result!.tunedConfusion} classNames={view.classNames} caption="Tuned model on the validation rows" />
            </div>
          )}
        </>
      ) : (
        view.status !== "failed" &&
        view.epochs.length > 0 && <p className="text-[12.5px] text-muted-foreground">There were no validation rows, so the tuned model was not compared with {baseName(view)}.</p>
      )}

      <Facts
        items={[
          ...(view.rows ? [{ label: "Rows", value: `${view.rows.train.toLocaleString()} to train, ${view.rows.val.toLocaleString()} to validate${view.rows.split === "held-out" ? " (held out at random from every class)" : view.rows.split === "given" ? " (as the data’s split column says)" : ""}` }] : []),
          ...(head && view.encoder ? [{ label: "Encoder", value: `${view.encoder.modelId} · ${view.encoder.dimension} numbers per ${view.encoder.kind === "text" ? "text" : "picture"} · ${view.encoder.dtype === "q8" ? "quantized (q8)" : view.encoder.dtype}${view.encoderDevice === "webgpu" ? " · read on the graphics card" : ""}`, mono: false }] : []),
          ...(leftOut > 0 ? [{ label: "Left out", value: `${leftOut.toLocaleString()} row${leftOut === 1 ? "" : "s"} with no usable ${head ? (view.encoder?.kind === "image" ? "picture or label" : "text or label") : "target"}` }] : []),
          ...kernelFacts(view),
          ...(view.hyperparams ? [{ label: "Settings", value: `${view.hyperparams.epochs} epochs max · batch ${view.hyperparams.batchSize} · learning rate ${view.hyperparams.learningRate} · ${lora ? `LoRA rank ${view.hyperparams.loraR}, alpha ${view.hyperparams.loraAlpha}, dropout ${view.hyperparams.loraDropout}` : head ? (view.hyperparams.hidden ? `a hidden layer of ${view.hyperparams.hidden}` : "a linear probe") : view.hyperparams.trainableLayers ? `last ${view.hyperparams.trainableLayers} layers trained` : "all layers trained"}${view.earlyStopPatience ? ` · stops after ${view.earlyStopPatience} epochs without improvement` : ""}`, mono: false }] : []),
        ]}
      />

      <div className="flex flex-wrap items-center gap-2 border-t border-border/70 pt-3">
        {lora && kernel && <KernelResultActions view={view} handlers={kernel} />}
        {kept && (
          <>
            <HubButton variant="gradient" size="sm" onClick={() => openDeploymentWith(browserModelPath(kept))} title="Deploy this model: Deployment opens with a page already built">
              Deploy
            </HubButton>
            {!head && (
              <HubButton size="sm" variant="outline" onClick={() => onTuneAgain(kept)}>
                Tune this model again
              </HubButton>
            )}
            {!head && designOfModel(browserModelPath(kept)) && (
              <HubButton size="sm" variant="outline" onClick={() => openModelDesign(browserModelPath(kept))} title="Open the model graph this model began from">
                Open its design
              </HubButton>
            )}
            {projectId && (
              <AddToPipelineMenu
                projectId={projectId}
                what="this model"
                suggestedName={suggestedPipelineName(view.title)}
                unavailable="This model can’t be used as a pipeline step yet."
                className="inline-flex h-[28px] items-center gap-1.5 rounded-lg border border-border bg-foreground/[0.04] px-2.5 text-xs font-semibold text-foreground transition-colors hover:bg-foreground/[0.08]"
                step={() => stepForAsset(projectId, "modelArtifact", kept)}
              />
            )}
          </>
        )}
        {onSaveRecipe && (
          <HubButton size="sm" variant="ghost" onClick={onSaveRecipe} title="Keep these settings under a name, to use again here or in a pipeline step">
            Save settings as a recipe
          </HubButton>
        )}
      </div>
    </Card>
  );
}
