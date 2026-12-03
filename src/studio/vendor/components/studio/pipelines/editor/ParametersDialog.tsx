"use client";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Callout, HubButton, hubInputClass, hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { MAX_PARAMETERS, validateParameterDefinitions } from "@/lib/pipelines/parameters";
import type { ParameterType, PipelineParameter } from "@/lib/pipelines/types";

/** A parameter as the form holds it: every number as the text typed, so a half-typed value never turns into NaN mid-edit. */
interface Row {
  name: string;
  type: ParameterType;
  defaultText: string;
  optionsText: string;
  minText: string;
  maxText: string;
  integer: boolean;
  label?: string;
  description?: string;
  group?: string;
  showParam?: string;
  showEquals?: string;
}

const TYPE_LABELS: Record<ParameterType, string> = { number: "Number", string: "Text", boolean: "True / false", enum: "One of…" };
const TYPE_DEFAULT_TEXT: Record<ParameterType, string> = { number: "0", string: "", boolean: "false", enum: "" };

function toRow(p: PipelineParameter): Row {
  return {
    name: p.name,
    type: p.type,
    defaultText: String(p.default),
    optionsText: (p.options ?? []).join(", "),
    minText: p.min === undefined ? "" : String(p.min),
    maxText: p.max === undefined ? "" : String(p.max),
    integer: !!p.integer,
    label: p.label,
    description: p.description,
    group: p.group,
    showParam: p.showWhen?.parameter,
    showEquals: p.showWhen === undefined ? undefined : String(p.showWhen.equals),
  };
}

/** The value a "show only when" compares with, as the type it reads best as: true/false and numbers are not text. */
const showValue = (text: string): string | number | boolean => (text === "true" ? true : text === "false" ? false : text.trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : text);

const parseNumber = (text: string): number => (text.trim() === "" ? NaN : Number(text));

function toParameter(row: Row, index: number): PipelineParameter {
  const base = {
    name: row.name.trim(),
    order: index,
    ...(row.label ? { label: row.label } : {}),
    ...(row.description ? { description: row.description } : {}),
    ...(row.group?.trim() ? { group: row.group.trim() } : {}),
    ...(row.showParam ? { showWhen: { parameter: row.showParam, equals: showValue(row.showEquals ?? "") } } : {}),
  };
  switch (row.type) {
    case "number":
      return {
        ...base,
        type: "number",
        default: parseNumber(row.defaultText),
        ...(row.minText.trim() !== "" ? { min: parseNumber(row.minText) } : {}),
        ...(row.maxText.trim() !== "" ? { max: parseNumber(row.maxText) } : {}),
        ...(row.integer ? { integer: true } : {}),
      };
    case "boolean":
      return { ...base, type: "boolean", default: row.defaultText === "true" };
    case "enum":
      return { ...base, type: "enum", default: row.defaultText, options: row.optionsText.split(",").map((o) => o.trim()).filter(Boolean) };
    default:
      return { ...base, type: "string", default: row.defaultText };
  }
}

const newRow = (n: number): Row => ({ name: `param${n}`, type: "number", defaultText: "0", optionsText: "", minText: "", maxText: "", integer: false });

function ParametersForm({ parameters, onApply, onCancel }: { parameters: PipelineParameter[]; onApply: (parameters: PipelineParameter[]) => void; onCancel: () => void }) {
  // Opened from "Add" on a pipeline with no parameters: start with one row ready to fill in.
  const [rows, setRows] = useState<Row[]>(() => (parameters.length === 0 ? [newRow(1)] : parameters.map(toRow)));
  const problems = validateParameterDefinitions(rows.map((row, i) => toParameter(row, i)));
  const set = (i: number, patch: Partial<Row>) => setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <>
      <div className="max-h-[50vh] space-y-2 overflow-y-auto pr-1">
        {rows.length === 0 && <p className="text-xs text-muted-foreground">No parameters yet.</p>}
        {rows.map((row, i) => {
          const options = row.optionsText.split(",").map((o) => o.trim()).filter(Boolean);
          return (
            <div key={i} className="grid grid-cols-[1.1fr_0.9fr_1fr_1.6fr_auto] items-center gap-2">
              <input aria-label={`Parameter name ${i + 1}`} className={hubInputClass} value={row.name} onChange={(e) => set(i, { name: e.target.value })} placeholder="name" />
              <select
                aria-label={`Parameter type ${i + 1}`}
                className={hubSelectClass}
                value={row.type}
                onChange={(e) => {
                  const type = e.target.value as ParameterType;
                  set(i, { type, defaultText: TYPE_DEFAULT_TEXT[type] });
                }}
              >
                {(Object.keys(TYPE_LABELS) as ParameterType[]).map((type) => (
                  <option key={type} value={type}>
                    {TYPE_LABELS[type]}
                  </option>
                ))}
              </select>

              {row.type === "boolean" ? (
                <select aria-label={`Parameter default ${i + 1}`} className={hubSelectClass} value={row.defaultText} onChange={(e) => set(i, { defaultText: e.target.value })}>
                  <option value="false">false</option>
                  <option value="true">true</option>
                </select>
              ) : row.type === "enum" && options.length > 0 ? (
                <select aria-label={`Parameter default ${i + 1}`} className={hubSelectClass} value={row.defaultText} onChange={(e) => set(i, { defaultText: e.target.value })}>
                  <option value="">choose…</option>
                  {options.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  aria-label={`Parameter default ${i + 1}`}
                  className={hubInputClass}
                  value={row.defaultText}
                  inputMode={row.type === "number" ? "decimal" : undefined}
                  onChange={(e) => set(i, { defaultText: e.target.value })}
                  placeholder="default"
                />
              )}

              {row.type === "enum" ? (
                <input aria-label={`Parameter options ${i + 1}`} className={hubInputClass} value={row.optionsText} onChange={(e) => set(i, { optionsText: e.target.value })} placeholder="options, separated, by commas" />
              ) : row.type === "number" ? (
                <div className="flex items-center gap-1.5">
                  <input aria-label={`Parameter minimum ${i + 1}`} className={hubInputClass} value={row.minText} inputMode="decimal" onChange={(e) => set(i, { minText: e.target.value })} placeholder="min" />
                  <input aria-label={`Parameter maximum ${i + 1}`} className={hubInputClass} value={row.maxText} inputMode="decimal" onChange={(e) => set(i, { maxText: e.target.value })} placeholder="max" />
                  <label className="flex items-center gap-1 whitespace-nowrap text-[11px] text-muted-foreground">
                    <input type="checkbox" aria-label={`Parameter whole numbers ${i + 1}`} checked={row.integer} onChange={(e) => set(i, { integer: e.target.checked })} /> whole
                  </label>
                </div>
              ) : (
                <span />
              )}

              <button type="button" aria-label={`Remove parameter ${i + 1}`} className="rounded-md p-1.5 text-muted-foreground hover:bg-foreground/[0.08] hover:text-destructive" onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}>
                <Trash2 className="h-3.5 w-3.5" />
              </button>
              <details className="col-span-full -mt-1 mb-1">
                <summary className="cursor-pointer text-[10px] text-muted-foreground">Dialog: label, help, heading, show only when{row.group || row.showParam || row.label || row.description ? " (set)" : ""}</summary>
                <div className="mt-1 grid grid-cols-2 gap-2">
                  <input aria-label={`Parameter label ${i + 1}`} className={hubInputClass} value={row.label ?? ""} onChange={(e) => set(i, { label: e.target.value || undefined })} placeholder="label" />
                  <input aria-label={`Parameter heading ${i + 1}`} className={hubInputClass} value={row.group ?? ""} onChange={(e) => set(i, { group: e.target.value || undefined })} placeholder="heading it sits under" />
                  <input aria-label={`Parameter help ${i + 1}`} className={`${hubInputClass} col-span-2`} value={row.description ?? ""} onChange={(e) => set(i, { description: e.target.value || undefined })} placeholder="help text shown under the field" />
                  <select aria-label={`Parameter shown when ${i + 1}`} className={hubSelectClass} value={row.showParam ?? ""} onChange={(e) => set(i, { showParam: e.target.value || undefined, showEquals: e.target.value ? (row.showEquals ?? "") : undefined })}>
                    <option value="">always shown</option>
                    {rows.slice(0, i).filter((r) => r.name.trim() !== "").map((r) => (
                      <option key={r.name} value={r.name.trim()}>
                        shown only when {r.name.trim()} is…
                      </option>
                    ))}
                  </select>
                  {row.showParam && <input aria-label={`Parameter shown value ${i + 1}`} className={hubInputClass} value={row.showEquals ?? ""} onChange={(e) => set(i, { showEquals: e.target.value })} placeholder="this value" />}
                </div>
              </details>
            </div>
          );
        })}
      </div>

      <div>
        <HubButton variant="outline" size="sm" disabled={rows.length >= MAX_PARAMETERS} onClick={() => setRows((prev) => [...prev, newRow(prev.length + 1)])}>
          <Plus className="h-3 w-3" /> Add parameter
        </HubButton>
      </div>

      {problems.length > 0 && (
        <Callout tone="danger">
          <ul className="space-y-1">
            {problems.map((problem, i) => (
              <li key={i}>{problem}</li>
            ))}
          </ul>
        </Callout>
      )}

      <div className="flex justify-end gap-2">
        <HubButton variant="outline" size="md" onClick={onCancel}>
          Cancel
        </HubButton>
        <HubButton variant="gradient" size="md" disabled={problems.length > 0} onClick={() => onApply(rows.map((row, i) => toParameter(row, i)))}>
          Apply
        </HubButton>
      </div>
    </>
  );
}

/** Where a pipeline's parameters are defined. Applying changes the working copy; it is saved and published like any other edit. */
export function ParametersDialog({ open, onOpenChange, parameters, onApply }: { open: boolean; onOpenChange: (open: boolean) => void; parameters: PipelineParameter[]; onApply: (parameters: PipelineParameter[]) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>Parameters</DialogTitle>
          <DialogDescription>
            Named values a run can change without editing the pipeline. Open a step (double-click it) to make one of its settings take its value from a parameter. When you run, leave a parameter blank to use its default.
          </DialogDescription>
        </DialogHeader>
        <ParametersForm
          parameters={parameters}
          onCancel={() => onOpenChange(false)}
          onApply={(next) => {
            onApply(next);
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
