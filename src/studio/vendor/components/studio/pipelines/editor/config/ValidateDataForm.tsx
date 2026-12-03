"use client";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { newConstraintId, type Constraint, type Severity } from "@/lib/dataHub/schema/constraints";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { ValidateDatasetAdapterConfig } from "@/lib/pipelines/adapters/validateDatasetAdapter";

function FieldLabel({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
      {children}
    </Label>
  );
}

const optionalNumber = (raw: string): number | undefined => (raw.trim() === "" || !Number.isFinite(Number(raw)) ? undefined : Number(raw));

export function ValidateDataForm({
  config,
  upstreamDatasetId,
  update,
}: {
  config: ValidateDatasetAdapterConfig;
  upstreamDatasetId: string | undefined;
  update: (config: ValidateDatasetAdapterConfig) => void;
}) {
  const id = useId();
  const savedCount = useDatasetStore((s) => (upstreamDatasetId ? s.datasets[upstreamDatasetId]?.constraints?.list.length : undefined));

  const setRule = (index: number, next: Constraint) => update({ ...config, extraConstraints: config.extraConstraints.map((c, i) => (i === index ? next : c)) });
  const changeKind = (index: number, kind: Constraint["kind"]) => {
    const rule = config.extraConstraints[index];
    const base = { id: rule.id, column: rule.column, severity: rule.severity };
    setRule(index, kind === "range" ? { ...base, kind, min: 0 } : kind === "in-list" ? { ...base, kind, values: [] } : kind === "length" ? { ...base, kind, max: 50 } : { ...base, kind });
  };

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Checks the connected dataset against rules. The dataset passes through unchanged, so this step can sit anywhere in a chain, and the report shows what was checked and how many rows broke each
        rule.
      </p>

      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" className="mt-0.5" checked={config.useDatasetConstraints} onChange={(e) => update({ ...config, useDatasetConstraints: e.target.checked })} />
        <span>
          Enforce the constraints saved on the dataset
          <span className="block text-[10px] text-muted-foreground">
            The range, unique and not-null rules from Data Hub&rsquo;s Schema Editor
            {typeof savedCount === "number" ? `: ${savedCount === 0 ? "none saved on this dataset yet" : `${savedCount} saved on this dataset`}` : ""}.
          </span>
        </span>
      </label>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-columns`}>Required columns</FieldLabel>
        <Input
          id={`${id}-columns`}
          value={config.requiredColumns.join(", ")}
          onChange={(e) => update({ ...config, requiredColumns: e.target.value.split(",").map((c) => c.trim()).filter(Boolean) })}
          placeholder="id, date, amount"
          className="h-8 text-xs"
        />
        <p className="text-[10px] text-muted-foreground">Comma-separated. A column that is missing fails the check.</p>
      </div>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-rows`}>Minimum rows</FieldLabel>
        <Input id={`${id}-rows`} type="number" min={1} value={config.minRows ?? ""} onChange={(e) => update({ ...config, minRows: optionalNumber(e.target.value) })} placeholder="no minimum" className="h-8 w-40 text-xs" />
      </div>

      <div className="space-y-1.5">
        <FieldLabel>Extra rules</FieldLabel>
        {config.extraConstraints.map((rule, index) => (
          <div key={rule.id} className="space-y-1 rounded-md border border-border bg-card/55 p-2">
            <div className="flex items-center gap-1.5">
              <select aria-label={`Rule type ${index + 1}`} className={`${hubSelectClass} w-32`} value={rule.kind} onChange={(e) => changeKind(index, e.target.value as Constraint["kind"])}>
                <option value="range">Value range</option>
                <option value="unique">Unique</option>
                <option value="not-null">Not empty</option>
                <option value="in-list">One of a list</option>
                <option value="length">Text length</option>
              </select>
              <Input aria-label={`Rule column ${index + 1}`} value={rule.column} onChange={(e) => setRule(index, { ...rule, column: e.target.value })} placeholder="column" className="h-8 min-w-0 flex-1 text-xs" />
              <button type="button" onClick={() => update({ ...config, extraConstraints: config.extraConstraints.filter((_, i) => i !== index) })} className="rounded px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-destructive" aria-label={`Remove rule ${index + 1}`}>
                Remove
              </button>
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              if broken
              <select aria-label={`Rule severity ${index + 1}`} className={`${hubSelectClass} w-40`} value={rule.severity ?? "error"} onChange={(e) => setRule(index, { ...rule, severity: e.target.value as Severity })}>
                <option value="error">is an error: stop the run</option>
                <option value="warn">is a warning: go on, with a note</option>
                <option value="info">is information: only raise a flag</option>
              </select>
            </div>
            {rule.kind === "in-list" && (
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                allowed
                <Input aria-label={`Allowed values ${index + 1}`} value={rule.values.join(", ")} onChange={(e) => setRule(index, { ...rule, values: e.target.value.split(",").map((v) => v.trim()).filter(Boolean) })} placeholder="East, West, North" className="h-7 min-w-0 flex-1 text-xs" />
                <label className="flex items-center gap-1"><input type="checkbox" checked={rule.ignoreCase ?? false} onChange={(e) => setRule(index, { ...rule, ignoreCase: e.target.checked })} /> any case</label>
              </div>
            )}
            {rule.kind === "length" && (
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                between
                <Input aria-label={`Length minimum ${index + 1}`} type="number" min={0} value={rule.min ?? ""} onChange={(e) => setRule(index, { ...rule, min: optionalNumber(e.target.value) })} placeholder="no min" className="h-7 w-20 text-xs" />
                and
                <Input aria-label={`Length maximum ${index + 1}`} type="number" min={0} value={rule.max ?? ""} onChange={(e) => setRule(index, { ...rule, max: optionalNumber(e.target.value) })} placeholder="no max" className="h-7 w-20 text-xs" />
                characters
              </div>
            )}
            {rule.kind === "range" && (
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                between
                <Input aria-label={`Rule minimum ${index + 1}`} type="number" step="any" value={rule.min ?? ""} onChange={(e) => setRule(index, { ...rule, min: optionalNumber(e.target.value) })} placeholder="min" className="h-7 w-24 text-xs" />
                and
                <Input aria-label={`Rule maximum ${index + 1}`} type="number" step="any" value={rule.max ?? ""} onChange={(e) => setRule(index, { ...rule, max: optionalNumber(e.target.value) })} placeholder="max" className="h-7 w-24 text-xs" />
              </div>
            )}
          </div>
        ))}
        <button type="button" onClick={() => update({ ...config, extraConstraints: [...config.extraConstraints, { id: newConstraintId(), kind: "not-null", column: "" }] })} className="rounded-md border border-dashed border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted/50">
          Add a rule
        </button>
      </div>

      <div className="space-y-2">
        <FieldLabel>When a rule is broken</FieldLabel>
        <RadioGroup value={config.onViolation} onValueChange={(onViolation) => update({ ...config, onViolation: onViolation as "fail" | "warn" })}>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="fail" id={`${id}-fail`} />
            <Label htmlFor={`${id}-fail`} className="text-xs font-normal">
              Stop here, steps after it don&rsquo;t run
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="warn" id={`${id}-warn`} />
            <Label htmlFor={`${id}-warn`} className="text-xs font-normal">
              Keep going, and finish the run with a warning
            </Label>
          </div>
        </RadioGroup>
      </div>

      <div className="space-y-2">
        <FieldLabel>What happens to the rows and the results</FieldLabel>
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" className="mt-0.5" aria-label="Put the rows that break a rule aside" checked={!!config.quarantine} onChange={(e) => update({ ...config, quarantine: e.target.checked ? {} : undefined })} />
          <span>
            Put the rows that break a rule aside
            <span className="block text-[10px] text-muted-foreground">They go to a dataset of their own, with the rules each broke, and only the rest go on. A rule about the table as a whole (a column missing, too few rows) still stops the run.</span>
          </span>
        </label>
        {config.quarantine && (
          <label className="ml-6 flex items-center gap-2 text-xs">
            <input type="checkbox" aria-label="Rules that only warn put rows aside too" checked={config.quarantine.includeWarnings === true} onChange={(e) => update({ ...config, quarantine: { includeWarnings: e.target.checked || undefined } })} />
            Rows that break a rule that only warns go aside too
          </label>
        )}
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" className="mt-0.5" aria-label="Keep the result of every rule of every run" checked={config.history === true} onChange={(e) => update({ ...config, history: e.target.checked || undefined })} />
          <span>
            Keep the result of every rule of every run in a table
            <span className="block text-[10px] text-muted-foreground">One row for each rule of each run — passed or failed, how many rows broke it — so the quality can be followed over time. A run that fails is in it too.</span>
          </span>
        </label>
      </div>
    </>
  );
}
