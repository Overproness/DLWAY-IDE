"use client";

// The inspector: what the selected layer is set to, and what follows from it. It appears only
// while something is selected, so the canvas keeps the whole width the rest of the time.
//
// Fields come from layerRegistry.ts and are laid out by kind — numbers two to a row, a short list
// of choices as pills, a yes/no as a switch, a long list as a menu — with each field's own note
// under it. An Output layer's fields know about the bound dataset: the target is one of its
// columns, and choosing it sets the task and the loss that column calls for.

import { useState, type ReactNode } from "react";
import { AlertTriangle, Copy, CopyPlus, Lock, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { RECOMMENDED_ENCODERS } from "@/lib/fineTune/head/encoderSupport";
import { HFModelBrowser } from "../deployment/HFModelBrowser";
import { formatBytes, formatCompact } from "../datahub/ui/format";
import { HubButton, Pill, Toggle } from "../datahub/ui/hub";
import { SelectField, inputClass } from "../research/kit";
import { loraTargetModules } from "./hfFineTuneCodeGenerator";
import { isHubType } from "./hubGraph";
import { DEFAULT_LOSS_BY_TASK_TYPE, LOSS_OPTIONS_BY_TASK_TYPE, fedFeatureColumns, inferTaskType, isImageManifest } from "./datasetHints";
import { WEIGHTED_LAYER_TYPES, getLayerDef, type FieldDef } from "./layerRegistry";
import { formatShape, isAnnotation, nodeTitle } from "./nodeMeta";
import type { LayerEstimate } from "./resourceEstimator";
import type { BuilderNodeData, SharedDataset } from "./types";
import { LayerBadge, MOD_KEY, MicroLabel } from "./ui";
import type { HeadSummary, HubSummary } from "./useBuilderGraph";
import { compactShape, type GraphFix, type NodeShapes } from "./shapes";
import { fixesOf, type GraphProblem } from "./validation";
import type { NodeXray } from "@/lib/xray/view";
import type { XrayFinding } from "@/lib/xray/rules";
import { XraySection } from "./XrayViews";

type Config = BuilderNodeData["config"];

// ─── Fields ─────────────────────────────────────────────────────────────────

const fieldClass = cn(inputClass, "font-mono text-[12px]");

/** A labelled field. The note sits outside the <label>, so the control is named by its label
 *  alone. `group` is for a set of buttons: a <label> would hand a click on its text to the first
 *  of them. */
function Field({ label, hint, mono, wide, group, children }: { label: string; hint?: string; mono?: boolean; wide?: boolean; group?: boolean; children: ReactNode }) {
  const Tag = group ? "div" : "label";
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", wide && "col-span-2")}>
      <Tag className="flex min-w-0 flex-col gap-1.5">
        <MicroLabel>{label}</MicroLabel>
        {children}
      </Tag>
      {hint && <span className={cn("leading-snug", mono ? "font-mono text-[10px] text-muted-foreground/70" : "text-[11px] text-muted-foreground")}>{hint}</span>}
    </div>
  );
}

function clamp(field: FieldDef, value: number): number {
  if (field.min !== undefined && value < field.min) return field.min;
  if (field.max !== undefined && value > field.max) return field.max;
  return value;
}

/** A number being typed is text until it parses: "", "-" and "1e" are on the way to a number, not
 *  values to store. Each parsed number is applied at once, and clamped to the field's range when
 *  the box is left. */
function NumberInput({ field, value, disabled, onCommit }: { field: FieldDef; value: string | number; disabled: boolean; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      inputMode="decimal"
      min={field.min}
      max={field.max}
      step={field.step ?? "any"}
      disabled={disabled}
      value={draft ?? String(value)}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const parsed = Number(text);
        if (text.trim() !== "" && Number.isFinite(parsed)) onCommit(parsed);
      }}
      onBlur={() => {
        if (draft !== null && draft.trim() !== "" && Number.isFinite(Number(draft))) onCommit(clamp(field, Number(draft)));
        setDraft(null);
      }}
      className={fieldClass}
    />
  );
}

function isYesNo(field: FieldDef): boolean {
  const values = (field.options ?? []).map((option) => option.value).sort();
  return values.length === 2 && values[0] === "false" && values[1] === "true";
}

/** A list short enough to read at a glance is shown whole, as pills. */
function fitsAsPills(options: NonNullable<FieldDef["options"]>): boolean {
  return options.length <= 9 && options.reduce((total, option) => total + option.label.length, 0) <= 62;
}

function ChoiceField({ field, value, options, disabled, onChange }: { field: FieldDef; value: string; options: NonNullable<FieldDef["options"]>; disabled: boolean; onChange: (value: string) => void }) {
  if (fitsAsPills(options)) {
    return (
      <div role="radiogroup" aria-label={field.label} className="flex flex-wrap gap-1">
        {options.map((option) => (
          <Pill key={option.value} size="sm" role="radio" aria-checked={option.value === value} active={option.value === value} disabled={disabled} onClick={() => onChange(option.value)}>
            {option.label}
          </Pill>
        ))}
      </div>
    );
  }
  return (
    <SelectField aria-label={field.label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      {!options.some((option) => option.value === value) && <option value={value}>{value || "Choose…"}</option>}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </SelectField>
  );
}

/** What the Hub says about the chosen model, under its id: size, licence, architecture, and whether it is gated. */
function HubFacts({ hub }: { hub: HubSummary }) {
  const detail = hub.info?.detail;
  if (hub.info === undefined) return <p className="text-[11px] text-muted-foreground">Reading what the Hub says about it…</p>;
  if (!detail) return <p className="text-[11px] leading-snug text-muted-foreground">The Hub did not answer for this model, check its id. The script is written without its architecture&apos;s attention layers.</p>;
  const facts = [detail.parameters ? formatCompact(detail.parameters) + " parameters" : null, detail.license, detail.modelType].filter(Boolean);
  return (
    <div className="space-y-1">
      <p className="font-mono text-[10.5px] text-muted-foreground">{facts.join(" · ") || "no details listed"}</p>
      {detail.gated ? <p className="text-[11px] leading-snug text-hub-warn">Gated: accept its terms on its Hugging Face page, and log in there on the machine that runs the script.</p> : null}
    </div>
  );
}

interface FieldsProps {
  node: BuilderNodeData;
  dataset: SharedDataset | null;
  hub: HubSummary | null;
  /** The head on an encoder's summary, when the graph is one: what it reads decides which encoders are offered. */
  head: HeadSummary | null;
  /** Target columns other Output heads already use. */
  claimedTargets: string[];
  disabled: boolean;
  onUpdate: (id: string, patch: Config) => void;
}

function Fields({ node, dataset, hub, head, claimedTargets, disabled, onUpdate }: FieldsProps) {
  const def = getLayerDef(node.type);
  const [searching, setSearching] = useState(false);
  if (!def || def.fields.length === 0) return null;
  const set = (patch: Config) => onUpdate(node.id, patch);
  const isOutput = node.type === "output";

  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-4">
      {def.fields.map((field) => {
        const value = node.config[field.key] ?? field.default;

        // In a Hugging Face graph the Output only names the labels; the task and the loss are the script's.
        if (hub && isOutput && field.key !== "targetColumn") return null;

        if ((node.type === "hf_text" || node.type === "hf_image") && field.key === "column") {
          const headers = dataset?.headers ?? [];
          return (
            <Field key={field.key} label={field.label} wide hint={headers.length ? field.description : "Bind a dataset to choose from its columns."}>
              {headers.length ? (
                <SelectField aria-label={field.label} value={String(value)} disabled={disabled} onChange={(event) => set({ column: event.target.value })}>
                  {!headers.includes(String(value)) && <option value={String(value)}>{String(value) || "Choose a column"}</option>}
                  {headers.map((header) => (
                    <option key={header} value={header}>
                      {header}
                    </option>
                  ))}
                </SelectField>
              ) : (
                <input type="text" value={String(value)} disabled={disabled} placeholder="Column name" onChange={(event) => set({ column: event.target.value })} className={fieldClass} />
              )}
            </Field>
          );
        }

        if (node.type === "hf_pretrained" && field.key === "modelId") {
          return (
            <div key={field.key} className="col-span-2 space-y-2">
              <Field label={field.label} wide hint={field.description}>
                <input type="text" aria-label={field.label} value={String(value)} disabled={disabled} spellCheck={false} placeholder={head ? (head.input === "image" ? "e.g. Xenova/dinov2-small" : "e.g. Xenova/all-MiniLM-L6-v2") : "e.g. distilbert/distilbert-base-uncased"} onChange={(event) => set({ modelId: event.target.value })} className={fieldClass} />
              </Field>
              {head && (
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`Checked ${head.input === "image" ? "picture" : "text"} encoders`}>
                  <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80">Checked</span>
                  {RECOMMENDED_ENCODERS.filter((encoder) => encoder.kind === head.input).map((encoder) => (
                    <button
                      key={encoder.modelId}
                      type="button"
                      title={encoder.note}
                      disabled={disabled}
                      aria-pressed={String(value).trim() === encoder.modelId}
                      onClick={() => set({ modelId: encoder.modelId })}
                      className={cn("rounded-full border px-2 py-[1px] font-mono text-[10.5px] transition-colors disabled:opacity-50", String(value).trim() === encoder.modelId ? "border-primary/60 bg-primary/[0.1] text-foreground" : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground")}
                    >
                      {encoder.modelId}
                    </button>
                  ))}
                </div>
              )}
              {hub && String(value).trim() && <HubFacts hub={hub} />}
              <HubButton size="xs" variant="outline" disabled={disabled} onClick={() => setSearching((open) => !open)} aria-expanded={searching}>
                {searching ? "Close the search" : "Search the Hub"}
              </HubButton>
              {searching && (
                <div className="rounded-lg border border-border p-2">
                  <HFModelBrowser
                    onSelect={(selection) => {
                      set({ modelId: selection.modelId });
                      setSearching(false);
                    }}
                  />
                </div>
              )}
            </div>
          );
        }

        if (node.type === "hf_lora" && field.key === "targetModules") {
          const fallback = loraTargetModules(hub?.info?.detail?.modelType);
          return (
            <Field key={field.key} label={field.label} wide hint={fallback ? "Left empty: " + fallback.join(", ") + " (this architecture's attention layers)." : field.description}>
              <input type="text" aria-label={field.label} value={String(value)} disabled={disabled} spellCheck={false} placeholder={fallback ? fallback.join(", ") : "q_proj, v_proj"} onChange={(event) => set({ targetModules: event.target.value })} className={fieldClass} />
            </Field>
          );
        }

        if (isOutput && field.key === "targetColumn") {
          const headers = dataset?.headers ?? [];
          const taken = new Set(claimedTargets.filter((column) => column !== value));
          // Choosing the target sets the task that column looks like, and that task's loss. A head
          // still carrying its default name, or its previous target's, is named after the column.
          const choose = (column: string) => {
            const taskType = inferTaskType(dataset, column);
            const name = String(node.config.name ?? "");
            const unnamed = !name || name === "output" || name === String(value);
            set({ targetColumn: column, taskType, lossFn: DEFAULT_LOSS_BY_TASK_TYPE[taskType], ...(unnamed ? { name: column } : null) });
          };
          return (
            <Field key={field.key} label={field.label} wide hint={headers.length ? "Choosing a column sets the task type and loss it calls for." : "Bind a dataset to choose from its columns."}>
              {headers.length ? (
                <SelectField aria-label={field.label} value={String(value)} disabled={disabled} onChange={(event) => choose(event.target.value)}>
                  {!headers.includes(String(value)) && <option value={String(value)}>{String(value) || "Choose a column"}</option>}
                  {headers
                    .filter((header) => !taken.has(header))
                    .map((header) => (
                      <option key={header} value={header}>
                        {header}
                      </option>
                    ))}
                </SelectField>
              ) : (
                <input type="text" value={String(value)} disabled={disabled} placeholder="Column name" onChange={(event) => set({ targetColumn: event.target.value })} className={fieldClass} />
              )}
            </Field>
          );
        }

        if (field.type === "select") {
          const options = field.options ?? [];
          if (isYesNo(field)) {
            return (
              <div key={field.key} className="col-span-2 flex items-center justify-between gap-3">
                <span className="min-w-0">
                  <span className="block text-[12.5px] text-foreground/90">{field.label}</span>
                  {field.description && <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{field.description}</span>}
                </span>
                <Toggle label={field.label} checked={String(value) === "true"} disabled={disabled} onChange={(checked) => set({ [field.key]: checked ? "true" : "false" })} />
              </div>
            );
          }
          // An Output head's loss choices are the ones its task type can use; changing the task
          // moves the loss to that task's default.
          const shown = isOutput && field.key === "lossFn" ? options.filter((option) => (LOSS_OPTIONS_BY_TASK_TYPE[String(node.config.taskType ?? "classification")] ?? []).includes(option.value)) : options;
          const change = (next: string) => (isOutput && field.key === "taskType" ? set({ taskType: next, lossFn: DEFAULT_LOSS_BY_TASK_TYPE[next] }) : set({ [field.key]: next }));
          return (
            <Field key={field.key} label={field.label} hint={field.description} wide group={fitsAsPills(shown)}>
              <ChoiceField field={field} value={String(value)} options={shown} disabled={disabled} onChange={change} />
            </Field>
          );
        }

        if (field.type === "slider") {
          const numeric = Number(value);
          return (
            <Field key={field.key} label={field.label} hint={field.description} wide>
              <span className="flex items-center gap-2.5">
                <input
                  type="range"
                  aria-label={field.label}
                  min={field.min ?? 0}
                  max={field.max ?? 1}
                  step={field.step ?? 0.05}
                  value={Number.isFinite(numeric) ? numeric : 0}
                  disabled={disabled}
                  onChange={(event) => set({ [field.key]: Number(event.target.value) })}
                  className="h-1 min-w-0 flex-1 cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
                />
                <span className="w-10 shrink-0 text-right font-mono text-[12px] tabular-nums text-foreground/90">{Number.isFinite(numeric) ? numeric.toFixed(2) : "-"}</span>
              </span>
            </Field>
          );
        }

        if (field.type === "number") {
          const range = field.min !== undefined && field.max !== undefined ? `${field.min} - ${field.max.toLocaleString()}` : undefined;
          return (
            <Field key={field.key} label={field.label} hint={field.description ?? range} mono={!field.description} wide={!!field.description}>
              <NumberInput key={node.id} field={field} value={value} disabled={disabled} onCommit={(next) => set({ [field.key]: next })} />
            </Field>
          );
        }

        return (
          <Field key={field.key} label={field.label} hint={field.description} wide>
            <input type="text" value={String(value)} disabled={disabled} spellCheck={false} onChange={(event) => set({ [field.key]: event.target.value })} className={fieldClass} />
          </Field>
        );
      })}
    </div>
  );
}

// ─── What follows from the settings ─────────────────────────────────────────

function Fact({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3" title={title}>
      <dt className="font-mono text-[11px] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-right font-mono text-[11.5px] text-foreground/90">{children}</dd>
    </div>
  );
}

interface InspectorProps {
  nodes: BuilderNodeData[];
  selected: string[];
  /** The selected layer's input shape (its first input's output), when known. */
  inputShape: number[] | null;
  estimate: LayerEstimate | null;
  reached: boolean;
  problems: GraphProblem[];
  dataset: SharedDataset | null;
  /** The Hugging Face graph's summary, when the graph is one. */
  hub: HubSummary | null;
  /** The head on an encoder's summary, when the graph is one. */
  head?: HeadSummary | null;
  disabled: boolean;
  /** Why editing is off, said under the header. */
  disabledReason: string | null;
  onUpdate: (id: string, patch: Config) => void;
  onRemove: (ids: string[]) => void;
  onDuplicate: () => void;
  /** Puts the selected layers on the clipboard, as JSON. */
  onCopy: () => void;
  /** Freezes this layer and every one above it. */
  onFreezeAbove: (id: string) => void;
  /** Every layer trains again. */
  onUnfreeze: () => void;
  /** How many layers are frozen in the whole model. */
  frozenCount: number;
  onClose: () => void;
  onApplyFix: (problem: GraphProblem, fix?: GraphFix) => void;
  /** What the shape engine says of this layer: every input it gets, what it makes, how the browser builds it. Absent when it does not check this graph. */
  shapes?: NodeShapes | null;
  /** What the last run's X-ray measured at the selected layer (M10), and what it found there. */
  xray?: { layer: NodeXray; findings: XrayFinding[] } | null;
}

const ICON_BUTTON = "grid h-7 w-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.07] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40";

export function Inspector({ nodes, selected, inputShape, estimate, reached, problems, dataset, hub, head, disabled, disabledReason, onUpdate, onRemove, onDuplicate, onCopy, onFreezeAbove, onUnfreeze, frozenCount, onClose, onApplyFix, shapes, xray }: InspectorProps) {
  const chosen = nodes.filter((node) => selected.includes(node.id));
  if (chosen.length === 0) return null;

  const actions = (
    <span className="flex shrink-0 items-center gap-0.5">
      <button type="button" className={ICON_BUTTON} onClick={onCopy} title={`Copy as JSON (${MOD_KEY} C), paste it here or in another project with ${MOD_KEY} V`} aria-label="Copy as JSON">
        <Copy className="h-3.5 w-3.5" />
      </button>
      <button type="button" className={ICON_BUTTON} disabled={disabled} onClick={onDuplicate} title={`Duplicate (${MOD_KEY} D)`} aria-label="Duplicate">
        <CopyPlus className="h-3.5 w-3.5" />
      </button>
      <button type="button" className={cn(ICON_BUTTON, "hover:!text-hub-danger")} disabled={disabled} onClick={() => onRemove(selected)} title="Delete (Delete)" aria-label="Delete">
        <Trash2 className="h-3.5 w-3.5" />
      </button>
      <button type="button" className={ICON_BUTTON} onClick={onClose} title="Close (clears the selection)" aria-label="Close the inspector">
        <X className="h-3.5 w-3.5" />
      </button>
    </span>
  );

  if (chosen.length > 1) {
    return (
      <aside aria-label="Selection" className="flex w-[320px] shrink-0 flex-col border-l border-border/70 bg-card/40">
        <header className="flex items-center gap-2.5 px-4 pb-3 pt-4">
          <h2 className="min-w-0 flex-1 truncate font-display text-[15px] font-semibold tracking-tight text-foreground">{chosen.length} selected</h2>
          {actions}
        </header>
        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-4 pb-4">
          {chosen.map((node) => (
            <li key={node.id} className="flex items-center gap-2.5 rounded-lg border border-border px-2.5 py-1.5">
              <LayerBadge type={node.type} size={22} />
              <span className="truncate text-[12.5px] text-foreground/90">{nodeTitle(node)}</span>
            </li>
          ))}
        </ul>
        <p className="border-t border-border/70 px-4 py-3 text-[11.5px] leading-snug text-muted-foreground">
          A copy takes these layers and the connections between them, as JSON. Paste it here or in another project with {MOD_KEY} V.
        </p>
      </aside>
    );
  }

  const node = chosen[0];
  const def = getLayerDef(node.type);
  const annotation = isAnnotation(node.type);
  const claimedTargets = nodes.filter((other) => other.type === "output" && other.id !== node.id).map((other) => String(other.config.targetColumn ?? "")).filter(Boolean);
  const fed = node.type === "input" && dataset && !isImageManifest(dataset) ? fedFeatureColumns(dataset, nodes).length : null;

  return (
    <aside aria-label={`${nodeTitle(node)} properties`} className="flex w-[320px] shrink-0 flex-col border-l border-border/70 bg-card/40">
      <header className="flex items-start gap-3 px-4 pb-3 pt-4">
        <LayerBadge type={node.type} size={34} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-display text-[15px] font-semibold leading-tight tracking-tight text-foreground">{nodeTitle(node)}</h2>
          <p className="mt-1 truncate font-mono text-[10.5px] text-muted-foreground">{def ? def.category : `unknown type “${node.type}”`}</p>
        </div>
        {actions}
      </header>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 pb-5">
        {def && <p className="text-[12px] leading-snug text-muted-foreground">{def.description}</p>}

        {disabledReason && <p className="rounded-lg border border-border bg-foreground/[0.03] px-2.5 py-2 text-[11.5px] leading-snug text-muted-foreground">{disabledReason}</p>}

        {problems.map((problem) => (
          <div
            key={problem.id}
            className={cn("flex items-start gap-2 rounded-lg border px-2.5 py-2", problem.severity === "error" ? "border-hub-danger/45 bg-hub-danger/[0.06]" : "border-hub-warn/40 bg-hub-warn/[0.06]")}
          >
            <AlertTriangle aria-hidden className={cn("mt-[2px] h-3.5 w-3.5 shrink-0", problem.severity === "error" ? "text-hub-danger" : "text-hub-warn")} />
            <div className="min-w-0 flex-1">
              <p className="text-[12px] leading-snug text-foreground/90">{problem.message}</p>
              {!disabled && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {fixesOf(problem)
                    .slice(0, 3)
                    .map((fix) => (
                      <HubButton key={fix.label} size="xs" variant="outline" onClick={() => onApplyFix(problem, fix)}>
                        {fix.label}
                      </HubButton>
                    ))}
                </div>
              )}
            </div>
          </div>
        ))}

        <Fields node={node} dataset={dataset} hub={hub} head={head ?? null} claimedTargets={claimedTargets} disabled={disabled} onUpdate={onUpdate} />

        {def && def.fields.length === 0 && <p className="text-[12px] text-muted-foreground">Nothing to configure.</p>}

        {WEIGHTED_LAYER_TYPES.has(node.type) && (
          <section aria-label="Frozen layers" className="space-y-2 border-t border-border/70 pt-4">
            <MicroLabel>Frozen layers</MicroLabel>
            <p className="text-[11.5px] leading-snug text-muted-foreground">
              A frozen layer keeps its weights while the model trains. Freeze the layers a model was already trained on, and train only what comes after.
            </p>
            <div className="flex flex-wrap gap-1.5">
              <HubButton size="xs" variant="outline" disabled={disabled} onClick={() => onFreezeAbove(node.id)} title="Freeze this layer and every layer above it">
                <Lock aria-hidden className="h-3 w-3" />
                Freeze everything above here
              </HubButton>
              {frozenCount > 0 && (
                <HubButton size="xs" variant="ghost" disabled={disabled} onClick={onUnfreeze}>
                  Train everything again ({frozenCount} frozen)
                </HubButton>
              )}
            </div>
          </section>
        )}

        {def && !annotation && !isHubType(node.type) && (
          <section aria-label="Inferred" className="border-t border-border/70 pt-4">
            <MicroLabel>Inferred</MicroLabel>
            {reached && estimate ? (
              <dl className="mt-2.5 space-y-1.5">
                {def.inputs > 0 && !shapes && (
                  <Fact label="in → out">
                    {formatShape(inputShape)} <span className="text-muted-foreground">→</span> <span className="text-primary">{formatShape(estimate.outputShape)}</span>
                  </Fact>
                )}
                {def.inputs > 0 && shapes && (
                  <>
                    {shapes.inputs.map((input, index) => (
                      <Fact key={index} label={shapes.inputs.length > 1 ? `in ${index + 1}` : "in"}>
                        {input ? compactShape(input) : <span className="text-muted-foreground">?</span>}
                      </Fact>
                    ))}
                    <Fact label="out">{shapes.output ? <span className="text-primary">{compactShape(shapes.output)}</span> : <span className="text-muted-foreground" title="Depends on an earlier problem, or this layer's own">?</span>}</Fact>
                  </>
                )}
                {shapes?.derived &&
                  Object.entries(shapes.derived)
                    .filter(([key]) => key !== "resolved")
                    .map(([key, value]) => (
                      <Fact key={key} label={key.replace(/_/g, " ")} title="Taken from the layer before it; the browser ignores a number typed here">
                        {String(value)} <span className="text-muted-foreground">(from input)</span>
                      </Fact>
                    ))}
                {shapes?.build === "skipped" && <Fact label="browser">leaves this layer out</Fact>}
                {shapes?.build === "placeholder" && <Fact label="browser">builds a stand-in</Fact>}
                {def.inputs === 0 && (
                  <Fact label="out">
                    <span className="text-primary">{formatShape(estimate.outputShape)}</span>
                  </Fact>
                )}
                {fed !== null && <Fact label="dataset feeds">{fed.toLocaleString()} features</Fact>}
                <Fact label="params">{estimate.params.toLocaleString()}</Fact>
                {estimate.params > 0 && (
                  <Fact label="memory" title="Parameters × 4 bytes × 3: weights, gradients and optimizer state. Activations are not counted.">
                    ~{formatBytes(estimate.params * 12)}
                  </Fact>
                )}
              </dl>
            ) : (
              <p className="mt-2 text-[11.5px] leading-snug text-muted-foreground">No Input layer reaches this one yet, so its shape and parameter count are unknown.</p>
            )}
          </section>
        )}

        {xray && <XraySection xray={xray.layer} findings={xray.findings} />}
      </div>
    </aside>
  );
}
