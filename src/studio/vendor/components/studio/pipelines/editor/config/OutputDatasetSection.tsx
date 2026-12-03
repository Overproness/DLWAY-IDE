"use client";
import { useId } from "react";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DatasetOutputPolicy } from "@/lib/pipelines/types";

interface OutputDatasetSectionProps {
  value: DatasetOutputPolicy | undefined;
  onChange: (value: DatasetOutputPolicy) => void;
  /** Datasets this node reads — never offered as a target, since writing into an input makes the
   *  node re-read its own previous output on the next run. */
  excludeDatasetIds: string[];
  /** What a dedicated dataset is called when no name is given. */
  defaultNameHint: string;
}

/** Where a data-producing node publishes its result: a dataset of its own (created on the first
 *  run, one new version per run after that) or a new version of a dataset the user picks. */
export function OutputDatasetSection({ value, onChange, excludeDatasetIds, defaultNameHint }: OutputDatasetSectionProps) {
  const groupId = useId();
  const datasets = useDatasetStore((s) => s.datasets);
  const datasetOrder = useDatasetStore((s) => s.datasetOrder);
  const candidates = datasetOrder.map((id) => datasets[id]).filter((d) => d && !d.deletedAt && !excludeDatasetIds.includes(d.id));

  const policy: DatasetOutputPolicy = value ?? { mode: "dedicated" };

  return (
    <section className="space-y-2 border-t border-studio-border pt-3">
      <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Output</h4>
      <RadioGroup
        value={policy.mode}
        onValueChange={(mode) => {
          if (mode === "existing") {
            const first = candidates[0];
            if (first) onChange({ mode: "existing", datasetId: first.id });
          } else {
            onChange({ mode: "dedicated" });
          }
        }}
      >
        <div className="flex items-center gap-2">
          <RadioGroupItem value="dedicated" id={`${groupId}-dedicated`} />
          <Label htmlFor={`${groupId}-dedicated`} className="text-xs font-normal">
            A dataset for this step (recommended)
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <RadioGroupItem value="existing" id={`${groupId}-existing`} disabled={candidates.length === 0} />
          <Label htmlFor={`${groupId}-existing`} className="text-xs font-normal">
            Add a version to an existing dataset
          </Label>
        </div>
      </RadioGroup>

      {policy.mode === "dedicated" ? (
        <div className="space-y-1">
          <Input
            value={policy.name ?? ""}
            onChange={(e) => onChange({ mode: "dedicated", name: e.target.value || undefined })}
            placeholder={defaultNameHint}
            className="h-8 text-xs"
            aria-label="Output dataset name"
          />
          <p className="text-[10px] text-muted-foreground">
            Created on the first run and named then; every later run adds a version to it. The inputs are never modified.
          </p>
        </div>
      ) : (
        <select className={hubSelectClass} value={policy.datasetId} onChange={(e) => onChange({ mode: "existing", datasetId: e.target.value })}>
          {!candidates.some((d) => d.id === policy.datasetId) && <option value={policy.datasetId}>Unavailable dataset</option>}
          {candidates.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      )}
    </section>
  );
}
