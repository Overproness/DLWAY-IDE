"use client";

// Corrects what a paper figure is taken to show — its family, experiment and metric identity.
// Saving writes a new specification revision; the figure's evidence and reported values are kept.

import { useId, useState, type ReactNode } from "react";
import type { Experiment, FigureSpec } from "@/lib/research/types";
import { FieldLabel, HubButton } from "../datahub/ui/hub";
import { Caution, SelectField, TextInput } from "./kit";
import { FIGURE_KINDS, figureKindLabel } from "./labels";

// Families with no verified mapping from run measurements to a chart.
const UNMAPPED: FigureSpec["kind"][] = ["ablation", "architecture", "unknown"];

export function FigureEditor({
  figure,
  experiments,
  busy,
  onSave,
  onCancel,
}: {
  figure: FigureSpec;
  experiments: Experiment[];
  busy: boolean;
  onSave: (figure: FigureSpec) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(figure);
  const id = useId();
  const field = (name: string, label: string, control: (fieldId: string) => ReactNode) => (
    <div className="min-w-0">
      <label htmlFor={`${id}-${name}`}>
        <FieldLabel>{label}</FieldLabel>
      </label>
      <div className="mt-1">{control(`${id}-${name}`)}</div>
    </div>
  );
  const setMetric = (changes: Partial<FigureSpec["metric"]>) => setDraft({ ...draft, metric: { ...draft.metric, ...changes } });
  const unmapped = UNMAPPED.includes(draft.kind);

  return (
    <div className="rounded-[10px] border border-border bg-background px-4 py-3.5">
      <div className="grid gap-x-4 gap-y-3 @2xl:grid-cols-2 @5xl:grid-cols-4">
        <div className="@2xl:col-span-2">
          {field("title", "Figure title", (fieldId) => (
            <TextInput id={fieldId} value={draft.title} maxLength={300} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
          ))}
        </div>
        {field("kind", "Figure kind", (fieldId) => (
          <SelectField id={fieldId} className="w-full" value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as FigureSpec["kind"] })}>
            {FIGURE_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {figureKindLabel(kind)}
              </option>
            ))}
          </SelectField>
        ))}
        {field("experiment", "Experiment", (fieldId) => (
          <SelectField id={fieldId} className="w-full" value={draft.experimentIds[0]} onChange={(event) => setDraft({ ...draft, experimentIds: [event.target.value] })}>
            {experiments.map((experiment) => (
              <option key={experiment.id} value={experiment.id}>
                {experiment.title || experiment.id}
              </option>
            ))}
          </SelectField>
        ))}
        {field("metric", "Metric name", (fieldId) => (
          <TextInput id={fieldId} className="font-mono text-[12px]" value={draft.metric.name} maxLength={80} onChange={(event) => setMetric({ name: event.target.value })} />
        ))}
        {field("split", "Metric split", (fieldId) => (
          <SelectField id={fieldId} className="w-full" value={draft.metric.split} onChange={(event) => setMetric({ split: event.target.value as FigureSpec["metric"]["split"] })}>
            {["train", "validation", "test"].map((option) => (
              <option key={option}>{option}</option>
            ))}
          </SelectField>
        ))}
        {field("unit", "Metric unit", (fieldId) => (
          <SelectField id={fieldId} className="w-full" value={draft.metric.unit} onChange={(event) => setMetric({ unit: event.target.value as FigureSpec["metric"]["unit"] })}>
            {["fraction", "percent", "count", "value"].map((option) => (
              <option key={option}>{option}</option>
            ))}
          </SelectField>
        ))}
        {field("averaging", "Metric averaging", (fieldId) => (
          <SelectField id={fieldId} className="w-full" value={draft.metric.averaging} onChange={(event) => setMetric({ averaging: event.target.value as FigureSpec["metric"]["averaging"] })}>
            {["none", "macro", "micro", "weighted"].map((option) => (
              <option key={option}>{option}</option>
            ))}
          </SelectField>
        ))}
        {draft.kind === "confusion_matrix" &&
          field("normalization", "Confusion normalization", (fieldId) => (
            <SelectField id={fieldId} className="w-full" value={draft.normalization} onChange={(event) => setDraft({ ...draft, normalization: event.target.value as FigureSpec["normalization"] })}>
              {["none", "row", "column", "all"].map((option) => (
                <option key={option}>{option}</option>
              ))}
            </SelectField>
          ))}
        {(draft.kind === "roc" || draft.kind === "pr") &&
          field("positive", "Positive class", (fieldId) => (
            <TextInput id={fieldId} className="font-mono text-[12px]" value={draft.positiveClass ?? ""} placeholder="Exactly as the class order names it" onChange={(event) => setDraft({ ...draft, positiveClass: event.target.value || null })} />
          ))}
      </div>
      {unmapped && <Caution className="mt-3">This figure family has no verified measurement mapping. It is kept as an intent and stays unsupported.</Caution>}
      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        <HubButton
          variant="solid"
          disabled={busy || !draft.title || !draft.metric.name}
          onClick={() => onSave({ ...draft, supported: !unmapped, diagnostic: unmapped ? "This figure family has no verified measurement mapping." : null })}
        >
          Save figure revision
        </HubButton>
        <HubButton onClick={onCancel}>Cancel edit</HubButton>
      </div>
      <p className="mt-2.5 text-[11.5px] leading-snug text-muted-foreground">
        This creates an immutable specification revision. Reconcile a completed run&apos;s figures to apply a compatible change; chart styling remains editable in Dashboard.
      </p>
    </div>
  );
}
