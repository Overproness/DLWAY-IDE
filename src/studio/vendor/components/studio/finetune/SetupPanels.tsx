"use client";

// The setup half of the Fine-Tune screen: which model, which data, what settings, and what the checks
// say about the two together (lib/fineTune/plan.ts). Each card takes the controller and shows one part.

import { useState } from "react";
import { AlertTriangle, Boxes, Info, Lock, Sparkles } from "lucide-react";
import { describeHiddenDatasets } from "@/lib/fineTune/datasets";
import { FINE_TUNE_DEFAULTS, FINE_TUNE_MAX_ROWS } from "@/lib/fineTune/defaults";
import { openModelAsGraph, openModelDesign } from "@/lib/ml/modelSaving";
import { describeRecipe, recipeSettingsOf } from "@/lib/ml/fineTuneRecipes";
import { HF_TASK_OPTIONS } from "@/lib/ml/huggingFacePipeline";
import { cn } from "@/lib/utils";
import { HFModelBrowser } from "../deployment/HFModelBrowser";
import { HubButton, Segmented, Tag } from "../datahub/ui/hub";
import { Card, SectionHeader, SelectField, TextInput } from "../research/kit";
import { formatBytes, formatCompact } from "../datahub/ui/format";
import { loraTargetModules } from "../builder/hfFineTuneCodeGenerator";
import { RECOMMENDED_ENCODERS } from "@/lib/fineTune/head/encoderSupport";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { Finding } from "@/lib/fineTune/plan";
import type { FineTuneController } from "./useFineTune";

/** The tasks the exported script has a template for. */
export const SCRIPT_TASKS: { value: string; label: string; labelled: boolean }[] = [
  { value: "text-classification", label: "Text classification", labelled: true },
  { value: "text-generation", label: "Text generation (instruction tuning)", labelled: false },
  { value: "summarization", label: "Summarization", labelled: false },
  { value: "translation", label: "Translation", labelled: false },
];

export function Field({ label, htmlFor, hint, children, className }: { label: string; htmlFor: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <label htmlFor={htmlFor} className="mb-1 block font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/85">
        {label}
      </label>
      {children}
      {hint && <p className="mt-1 text-[11px] leading-snug text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function NumberField({ id, label, value, onChange, min = 1, step, max, hint }: { id: string; label: string; value: number; onChange: (value: number) => void; min?: number; step?: number | "any"; max?: number; hint?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <TextInput
        id={id}
        type="number"
        min={min}
        max={max}
        step={step ?? 1}
        value={draft ?? String(value)}
        className="font-mono"
        onChange={(event) => {
          setDraft(event.target.value);
          const parsed = Number(event.target.value);
          if (event.target.value.trim() !== "" && Number.isFinite(parsed) && parsed >= min && (max === undefined || parsed <= max)) onChange(parsed);
        }}
        onBlur={() => setDraft(null)}
      />
    </Field>
  );
}

// ─── Base model ─────────────────────────────────────────────────────────────

export function BaseModelCard({ ft }: { ft: FineTuneController }) {
  const { artifactState, selectedPath } = ft;
  return (
    <Card className="space-y-3 p-4">
      <SectionHeader
        title="Base model"
        description="The model to continue from. A tabular model you trained here is continued in this browser. A Hugging Face encoder can have a head tuned on it here, or get a script to run elsewhere."
        right={
          <Segmented
            size="sm"
            value={ft.source}
            onChange={ft.setSource}
            options={[
              { value: "project", label: "My trained models" },
              { value: "huggingface", label: "Hugging Face Hub" },
            ]}
          />
        }
      />
      {ft.source === "project" ? (
        ft.savedModels.length === 0 ? (
          <p className="rounded-[10px] border border-dashed border-border px-4 py-5 text-[12.5px] leading-relaxed text-muted-foreground">
            No trained models in this project yet. Train one in the Model Builder, it is kept in this browser, and appears here, or open a project folder that already has models in it.
          </p>
        ) : (
          <ul aria-label="Trained models" className="grid gap-1.5 @2xl:grid-cols-2">
            {ft.savedModels.map((model) => {
              const chosen = model.path === selectedPath;
              return (
                <li key={model.path}>
                  <button
                    type="button"
                    aria-pressed={chosen}
                    onClick={() => ft.selectModel(model.path)}
                    className={cn("flex w-full items-center gap-3 rounded-[10px] border px-3 py-2 text-left transition-colors", chosen ? "border-primary/60 bg-primary/[0.07]" : "border-border hover:border-primary/40 hover:bg-foreground/[0.03]")}
                  >
                    <Boxes aria-hidden className="h-4 w-4 shrink-0 text-primary" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-medium text-foreground">{model.name}</span>
                      <span className="block truncate font-mono text-[10.5px] text-muted-foreground">
                        {model.modality.input} → {model.modality.output} · {model.storage === "browser" ? "this browser" : "project folder"}
                        {model.sizeBytes ? ` · ${formatBytes(model.sizeBytes)}` : ""} · {new Date(model.savedAt).toLocaleDateString()}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )
      ) : (
        <div className="space-y-2">
          <HFModelBrowser onSelect={(selection, pipelineTag) => ft.setHub({ selection, pipelineTag: pipelineTag ?? null })} />
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80">Checked encoders</span>
            {RECOMMENDED_ENCODERS.map((encoder) => (
              <button
                key={encoder.modelId}
                type="button"
                title={encoder.note}
                aria-pressed={ft.hub?.selection.modelId === encoder.modelId}
                onClick={() => {
                  const task = encoder.kind === "text" ? "feature-extraction" : "image-feature-extraction";
                  ft.setHub({ selection: { modelId: encoder.modelId, task }, pipelineTag: task });
                }}
                className={cn("rounded-full border px-2.5 py-[2px] font-mono text-[11px] transition-colors", ft.hub?.selection.modelId === encoder.modelId ? "border-primary/60 bg-primary/[0.1] text-foreground" : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground")}
              >
                {encoder.modelId}
              </button>
            ))}
          </div>
          {ft.hub && (
            <div className="space-y-1.5">
              <p className="flex flex-wrap items-center gap-2 text-[12.5px]">
                <Sparkles aria-hidden className="h-3.5 w-3.5 text-primary" />
                <span className="font-medium">{ft.hub.selection.modelId}</span>
                <Tag>{ft.hub.pipelineTag ?? "no task listed"}</Tag>
                {ft.hubDetail?.parameters ? <Tag title="Total parameters, as the Hub reports them">{formatCompact(ft.hubDetail.parameters)} parameters</Tag> : null}
                {ft.hubDetail?.license ? <Tag title="Licence">{ft.hubDetail.license}</Tag> : null}
                {ft.hubDetail?.modelType ? <Tag title="Architecture">{ft.hubDetail.modelType}</Tag> : null}
                {ft.hubDetail === undefined && <span className="text-[11.5px] text-muted-foreground">reading its details…</span>}
              </p>
              {ft.head.support && (
                <p className="flex items-start gap-2 text-[12px] leading-snug text-foreground/90">
                  <Info aria-hidden className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", ft.head.support.usable ? "text-hub-success" : "text-muted-foreground")} />
                  <span>
                    <span className="font-medium">{ft.head.support.usable ? "Can be an encoder here. " : "Cannot be an encoder here. "}</span>
                    {ft.head.support.reason}
                  </span>
                </p>
              )}
              {ft.hubDetail?.gated ? (
                <p className="flex items-start gap-2 text-[12px] leading-snug text-foreground/90">
                  <Lock aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-hub-warn" />
                  This model is gated: accept its terms on its Hugging Face page, and log in there (<code>huggingface-cli login</code>) on the machine that runs the script, or it cannot be downloaded.
                </p>
              ) : null}
            </div>
          )}
        </div>
      )}
      {ft.source === "project" && selectedPath && artifactState?.status === "loading" && <p className="text-[12px] text-muted-foreground">Reading the model…</p>}
      {ft.source === "project" && selectedPath && ft.design && (
        <p className="text-[12px] leading-snug text-muted-foreground">
          {ft.design.inherited ? "Tuned from a model trained from the model graph" : "Trained from the model graph"} <span className="font-medium text-foreground/90">{ft.design.graphName}</span>
          {ft.design.changedSince ? ", which has been edited since" : ""}.{" "}
          <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => openModelDesign(selectedPath)}>
            Open its design
          </button>
          {" · "}
          <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => openModelAsGraph(selectedPath)} title="Open the design with this model as its starting weights, to freeze layers or replace the head on the canvas">
            Tune it as a graph
          </button>
        </p>
      )}
      {ft.source === "project" && selectedPath && artifactState?.status === "missing" && (
        <div className="flex items-center gap-3 rounded-[9px] border border-hub-warn/40 bg-hub-warn/[0.06] px-3 py-2 text-[12.5px]">
          <AlertTriangle aria-hidden className="h-4 w-4 shrink-0 text-hub-warn" />
          <span className="flex-1">The model could not be read. If it is in a project folder, the folder may need reconnecting first.</span>
          <HubButton size="sm" variant="outline" onClick={ft.rereadModel}>
            Try again
          </HubButton>
        </div>
      )}
    </Card>
  );
}

// ─── Dataset ────────────────────────────────────────────────────────────────

export function DatasetCard({ ft }: { ft: FineTuneController }) {
  const hidden = describeHiddenDatasets(ft.hidden);
  // A folder added through the Data Hub's wizard is kept as a dataset of files (for the Structure manager) and has no rows, so it is not
  // offered here; someone choosing a picture encoder with only such folders is told why, and what makes a table of the pictures instead.
  const datasets = useDatasetStore((state) => state.datasets);
  const folders = ft.head.support?.usable && ft.head.support.kind === "image" ? Object.values(datasets).filter((dataset) => dataset.kind === "manifest" && !dataset.deletedAt).map((dataset) => dataset.name) : [];
  const facts = ft.plan.facts;
  const needsTarget = ft.source === "project" && !!facts && !facts.multi && !facts.heads[0]?.targetColumn.length && !!ft.dataset;
  return (
    <Card className="space-y-3 p-4">
      <SectionHeader title="Dataset" description="Rows to fine-tune on. Only tables held in memory are offered." />
      {ft.usable.length === 0 && ft.large.length === 0 ? (
        <p className="rounded-[10px] border border-dashed border-border px-4 py-5 text-[12.5px] leading-relaxed text-muted-foreground">
          No table is loaded. Import one in the Data Hub{hidden ? ` (${hidden.charAt(0).toLowerCase()}${hidden.slice(1)})` : ""}.
          {folders.length > 0 && (
            <>
              {" "}
              {folders.map((name) => `“${name}”`).join(", ")} {folders.length === 1 ? "is a folder" : "are folders"} of files, kept for the Structure manager, with no rows to read. To tune on its pictures, open its Structure manager, go to the Manifest tab and press <strong>Make a table for training</strong>; dropping the folder on the Data Hub&apos;s library page instead reads every picture into one table too.
            </>
          )}
        </p>
      ) : (
        <div className="grid gap-3 @xl:grid-cols-2">
          <Field label="Dataset" htmlFor="ft-dataset">
            <SelectField id="ft-dataset" className="w-full" value={ft.datasetId ?? ""} onChange={(event) => ft.setDatasetId(event.target.value || null)}>
              <option value="">Choose a dataset…</option>
              {ft.usable.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.name} · {source.records.length.toLocaleString()} rows
                </option>
              ))}
              {ft.large.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.name}
                  {source.rows ? ` · ${source.rows.toLocaleString()} rows` : ""} · loads on demand
                </option>
              ))}
            </SelectField>
            {ft.largeLoad?.status === "loading" && <p className="mt-1 text-[11px] text-muted-foreground">Reading the rows… (up to {FINE_TUNE_MAX_ROWS.toLocaleString()})</p>}
            {ft.largeLoad?.status === "failed" && <p role="alert" className="mt-1 text-[11px] leading-snug text-hub-danger">{ft.largeLoad.message}</p>}
          </Field>
          {(needsTarget || (ft.source === "project" && ft.targetColumn)) && ft.dataset && (
            <Field label="Column to predict" htmlFor="ft-target" hint={needsTarget ? "This model does not record what it predicts." : undefined}>
              <SelectField id="ft-target" className="w-full" value={ft.targetColumn ?? ""} onChange={(event) => ft.setTargetChoice(event.target.value || null)}>
                <option value="">Choose a column…</option>
                {ft.dataset.headers.map((header) => (
                  <option key={header} value={header}>
                    {header}
                  </option>
                ))}
              </SelectField>
            </Field>
          )}
        </div>
      )}
      {(ft.usable.length > 0 || ft.large.length > 0) && hidden && <p className="text-[11.5px] leading-snug text-muted-foreground">{hidden}</p>}
    </Card>
  );
}

// ─── The path, and the checks ───────────────────────────────────────────────

export function MethodCallout({ ft }: { ft: FineTuneController }) {
  const { plan } = ft;
  if (plan.method === "undecided") return null;
  const tone = plan.method === "unsupported" ? "border-hub-warn/40 bg-hub-warn/[0.06]" : "border-border bg-foreground/[0.03]";
  return (
    <div className={cn("flex items-start gap-2.5 rounded-[10px] border px-3.5 py-2.5", tone)}>
      {plan.method === "unsupported" ? <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-hub-warn" /> : <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-primary" />}
      <p className="text-[12.5px] leading-relaxed text-foreground/90">
        <span className="mr-2 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">{plan.method === "continue" ? "Runs in this browser" : plan.method === "export-script" ? "Exported, not run" : "Not possible yet"}</span>
        {plan.reason}
      </p>
    </div>
  );
}

const SEVERITY_MARK = { blocking: "text-hub-danger", warning: "text-hub-warn", info: "text-muted-foreground" } as const;

export function ChecksCard({ ft }: { ft: FineTuneController }) {
  return <FindingsCard findings={ft.plan.findings} />;
}

export function FindingsCard({ findings }: { findings: Finding[] }) {
  if (findings.length === 0) return null;
  const ordered = [...findings].sort((a, b) => ["blocking", "warning", "info"].indexOf(a.severity) - ["blocking", "warning", "info"].indexOf(b.severity));
  const blocking = findings.filter((f) => f.severity === "blocking").length;
  return (
    <Card tone={blocking > 0 ? "danger" : undefined} className="space-y-2.5 p-4">
      <SectionHeader title="Checks" count={blocking > 0 ? `${blocking} to fix before it can run` : "ready"} />
      <ul aria-label="Checks" className="space-y-1.5">
        {ordered.map((finding) => (
          <li key={finding.id} className="flex items-start gap-2.5 text-[12.5px] leading-snug">
            <span aria-hidden className={cn("mt-[1px] w-[14px] shrink-0 text-center", SEVERITY_MARK[finding.severity])}>
              {finding.severity === "info" ? "·" : "!"}
            </span>
            <span className={cn("min-w-0 flex-1", finding.severity === "info" ? "text-muted-foreground" : "text-foreground/90")}>
              <span className="sr-only">{finding.severity === "blocking" ? "Must fix: " : finding.severity === "warning" ? "Warning: " : ""}</span>
              {finding.message}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ─── Settings ───────────────────────────────────────────────────────────────

export function SettingsCard({ ft }: { ft: FineTuneController }) {
  const [recipeName, setRecipeName] = useState("");
  const [saving, setSaving] = useState(false);
  const { settings } = ft;
  const sameAsDefaults = settings.epochs === FINE_TUNE_DEFAULTS.epochs && settings.batchSize === FINE_TUNE_DEFAULTS.batchSize && settings.learningRate === FINE_TUNE_DEFAULTS.learningRate && settings.trainableLayers === FINE_TUNE_DEFAULTS.trainableLayers && settings.earlyStopPatience === FINE_TUNE_DEFAULTS.earlyStopPatience;
  return (
    <Card className="space-y-4 p-4">
      <SectionHeader
        title="Settings"
        right={
          <>
            {ft.recipes.length > 0 && (
              <SelectField size="sm" aria-label="Start from a saved recipe" value="" onChange={(event) => event.target.value && ft.applyRecipe(event.target.value)}>
                <option value="">Use a recipe…</option>
                {ft.recipes.map((asset) => {
                  const recipe = recipeSettingsOf(asset);
                  return (
                    <option key={asset.id} value={asset.id} disabled={!recipe}>
                      {asset.name}
                      {recipe ? `: ${describeRecipe(recipe)}` : ", unusable"}
                    </option>
                  );
                })}
              </SelectField>
            )}
            <HubButton size="sm" variant="ghost" onClick={() => setSaving((open) => !open)} aria-expanded={saving}>
              Save as a recipe
            </HubButton>
          </>
        }
      />
      {saving && (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (ft.saveRecipe(recipeName)) {
              setRecipeName("");
              setSaving(false);
            }
          }}
        >
          <TextInput aria-label="Recipe name" value={recipeName} onChange={(event) => setRecipeName(event.target.value)} placeholder="A name for these settings" className="max-w-[260px]" autoFocus />
          <HubButton size="sm" variant="solid" type="submit" disabled={!recipeName.trim()}>
            Save
          </HubButton>
        </form>
      )}
      <div className="grid gap-3 @xl:grid-cols-3">
        <NumberField id="ft-epochs" label="Epochs (at most)" value={settings.epochs} onChange={ft.setEpochs} max={1000} />
        <NumberField id="ft-batch" label="Batch size" value={settings.batchSize} onChange={ft.setBatchSize} max={4096} />
        <NumberField id="ft-lr" label="Learning rate" value={settings.learningRate} onChange={ft.setLearningRate} min={1e-9} max={1} step="any" hint="Gentler than training from scratch." />
        <NumberField id="ft-layers" label="Layers to train" value={settings.trainableLayers} onChange={ft.setTrainableLayers} min={0} max={100} hint="0 trains every layer; N trains only the last N and freezes the rest." />
        <NumberField id="ft-patience" label="Stop after" value={settings.earlyStopPatience} onChange={ft.setEarlyStopPatience} min={0} max={50} hint="Epochs without improvement on validation; 0 never stops early. The best epoch is the one kept." />
        <Field label="Name of the tuned model" htmlFor="ft-name">
          <TextInput id="ft-name" value={ft.outputName} onChange={(event) => ft.setCustomName(event.target.value)} />
        </Field>
      </div>
      {!sameAsDefaults && (
        <button type="button" className="text-[11.5px] text-primary underline-offset-2 hover:underline" onClick={() => {
          ft.setEpochs(FINE_TUNE_DEFAULTS.epochs);
          ft.setBatchSize(FINE_TUNE_DEFAULTS.batchSize);
          ft.setLearningRate(FINE_TUNE_DEFAULTS.learningRate);
          ft.setTrainableLayers(FINE_TUNE_DEFAULTS.trainableLayers);
          ft.setEarlyStopPatience(FINE_TUNE_DEFAULTS.earlyStopPatience);
        }}>
          Back to the defaults
        </button>
      )}
    </Card>
  );
}

// ─── A Hugging Face script's own settings ───────────────────────────────────

export function HubSettingsCard({ ft, task, textColumn, labelColumn }: { ft: FineTuneController; task: string; textColumn: string | null; labelColumn: string | null }) {
  const headers = ft.dataset?.headers ?? [];
  const labelled = SCRIPT_TASKS.find((entry) => entry.value === task)?.labelled ?? true;
  const { hubScript, setHubScript } = ft;
  const listed = ft.hub?.pipelineTag;
  const known = SCRIPT_TASKS.some((entry) => entry.value === listed) || HF_TASK_OPTIONS.some((entry) => entry.value === listed && SCRIPT_TASKS.some((t) => t.value === entry.value));
  return (
    <Card className="space-y-4 p-4">
      <SectionHeader title="Script settings" description="What the generated finetune.py is told to do." />
      {ft.hub && !known && (
        <p className="flex items-start gap-2 rounded-[9px] border border-hub-warn/40 bg-hub-warn/[0.06] px-3 py-2 text-[12px] leading-snug">
          <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-hub-warn" />
          The Hub lists this model for “{listed ?? "no task"}”, which the script has no template for. Choose the text task you want to tune it for; check the model and head in the script before running it.
        </p>
      )}
      <div className="grid gap-3 @xl:grid-cols-3">
        <Field label="Task" htmlFor="ft-task">
          <SelectField id="ft-task" className="w-full" value={task} onChange={(event) => setHubScript({ ...hubScript, task: event.target.value, labelColumn: undefined })}>
            {SCRIPT_TASKS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </SelectField>
        </Field>
        <Field label="Text column" htmlFor="ft-text">
          <SelectField id="ft-text" className="w-full" value={textColumn ?? ""} onChange={(event) => setHubScript({ ...hubScript, textColumn: event.target.value || null })}>
            {headers.map((header) => (
              <option key={header} value={header}>
                {header}
              </option>
            ))}
          </SelectField>
        </Field>
        {labelled && (
          <Field label="Label column" htmlFor="ft-label" hint={labelColumn ? undefined : "Choose the column that holds the classes."}>
            <SelectField id="ft-label" className="w-full" value={labelColumn ?? ""} onChange={(event) => setHubScript({ ...hubScript, labelColumn: event.target.value || null })}>
              <option value="">None</option>
              {headers.map((header) => (
                <option key={header} value={header}>
                  {header}
                </option>
              ))}
            </SelectField>
          </Field>
        )}
        <NumberField id="ft-lora-r" label="LoRA rank (r)" value={hubScript.loraR} onChange={(loraR) => setHubScript({ ...hubScript, loraR })} max={512} />
        <NumberField id="ft-lora-alpha" label="LoRA alpha" value={hubScript.loraAlpha} onChange={(loraAlpha) => setHubScript({ ...hubScript, loraAlpha })} max={1024} />
        <NumberField id="ft-lora-dropout" label="LoRA dropout" value={hubScript.loraDropout} onChange={(loraDropout) => setHubScript({ ...hubScript, loraDropout })} min={0} max={1} step={0.01} />
        <NumberField id="ft-hub-epochs" label="Epochs" value={hubScript.epochs} onChange={(epochs) => setHubScript({ ...hubScript, epochs })} max={1000} />
        <NumberField id="ft-hub-batch" label="Batch size" value={hubScript.batchSize} onChange={(batchSize) => setHubScript({ ...hubScript, batchSize })} max={4096} />
        <NumberField id="ft-hub-lr" label="Learning rate" value={hubScript.learningRate} onChange={(learningRate) => setHubScript({ ...hubScript, learningRate })} min={1e-9} max={1} step="any" />
        <Field label="Output folder" htmlFor="ft-hub-name">
          <TextInput id="ft-hub-name" value={ft.outputName} onChange={(event) => ft.setCustomName(event.target.value)} />
        </Field>
      </div>
      <p className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
        <Lock aria-hidden className="h-3 w-3" />
        {ft.hubDetail?.modelType && loraTargetModules(ft.hubDetail.modelType)
          ? `LoRA adapts the ${loraTargetModules(ft.hubDetail.modelType)!.join(" and ")} layers of this ${ft.hubDetail.modelType} model. `
          : "LoRA is left to adapt PEFT's default layers for this model; the script says how to name them if it stops. "}
        The script validates on a split column of “train” / “val” if the data has one, and on 10% otherwise.
      </p>
    </Card>
  );
}
