"use client";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { CheckIntegrityAdapterConfig } from "@/lib/pipelines/adapters/checkIntegrityAdapter";

export function CheckIntegrityForm({ config, upstreamDatasetId, update }: { config: CheckIntegrityAdapterConfig; upstreamDatasetId: string | undefined; update: (config: CheckIntegrityAdapterConfig) => void }) {
  const id = useId();
  const target = useDatasetStore((s) => (upstreamDatasetId ? s.datasets[upstreamDatasetId]?.mlSchema?.roles.find((r) => r.role === "target")?.name : undefined));

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Looks for what makes results look better than they are: copies of training rows among the test rows, a column that gives the answer away, the same person or group on both sides, test rows older than training rows, labels that disagree. These are the checks of Data Hub&rsquo;s Health tab. The data passes through unchanged, so the step works before or after a Split.
      </p>

      <div className="space-y-1">
        <Label htmlFor={`${id}-target`} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Column to predict</Label>
        <Input id={`${id}-target`} value={config.targetColumn ?? ""} onChange={(e) => update({ ...config, targetColumn: e.target.value || undefined })} placeholder={target ? `${target} (the dataset's target)` : "the dataset's target, if one is set"} className="h-8 text-xs" />
        <p className="text-[10px] text-muted-foreground">Roles saved in the Schema Editor (target, group, id, time, ignore) are used.</p>
      </div>

      <div className="space-y-2">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">When a blocking problem is found</p>
        <RadioGroup value={config.onViolation} onValueChange={(onViolation) => update({ ...config, onViolation: onViolation as "fail" | "warn" })}>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="fail" id={`${id}-fail`} />
            <Label htmlFor={`${id}-fail`} className="text-xs font-normal">Stop here, steps after it don&rsquo;t run</Label>
          </div>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="warn" id={`${id}-warn`} />
            <Label htmlFor={`${id}-warn`} className="text-xs font-normal">Keep going, and finish the run with a warning</Label>
          </div>
        </RadioGroup>
      </div>

      <label className="flex items-center gap-2 text-xs">
        Near copies and differences between the parts
        <select aria-label="Near copies and differences between the parts" className={`${hubSelectClass} w-44`} value={config.deep === undefined ? "auto" : config.deep ? "yes" : "no"} onChange={(e) => update({ ...config, deep: e.target.value === "auto" ? undefined : e.target.value === "yes" })}>
          <option value="auto">when quick (small tables)</option>
          <option value="yes">always look</option>
          <option value="no">do not look</option>
        </select>
      </label>
    </>
  );
}
