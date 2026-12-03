"use client";
import { useEffect, useId, useState } from "react";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import type { DatasetVersionPolicy } from "@/lib/pipelines/assets/resolveDatasetVersion";

interface DatasetVersionPickerProps {
  datasetId: string;
  policy: DatasetVersionPolicy;
  onChange: (policy: DatasetVersionPolicy) => void;
}

/** Latest-at-run-time or a pinned version, for one dataset a node reads. Mount it with
 *  `key={datasetId}` so the loaded version list never outlives the dataset it belongs to. */
export function DatasetVersionPicker({ datasetId, policy, onChange }: DatasetVersionPickerProps) {
  const groupId = useId();
  const [versions, setVersions] = useState<DatasetVersion[]>([]);

  useEffect(() => {
    let cancelled = false;
    useDatasetStore
      .getState()
      .loadVersionHistory(datasetId)
      .then((v) => {
        if (!cancelled) setVersions(v);
      });
    return () => {
      cancelled = true;
    };
  }, [datasetId]);

  return (
    <div className="space-y-2">
      <RadioGroup
        value={policy.policy}
        onValueChange={(value) => onChange(value === "pinned" ? { policy: "pinned", versionId: versions[0]?.id ?? "" } : { policy: "latestReady" })}
      >
        <div className="flex items-center gap-2">
          <RadioGroupItem value="latestReady" id={`${groupId}-latest`} />
          <Label htmlFor={`${groupId}-latest`} className="text-xs font-normal">
            Latest version at run time
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <RadioGroupItem value="pinned" id={`${groupId}-pinned`} />
          <Label htmlFor={`${groupId}-pinned`} className="text-xs font-normal">
            Pin to a specific version
          </Label>
        </div>
      </RadioGroup>

      {policy.policy === "pinned" && (
        <select className={hubSelectClass} value={policy.versionId} onChange={(e) => onChange({ policy: "pinned", versionId: e.target.value })}>
          {versions.length === 0 && <option value="">Loading versions…</option>}
          {versions.map((v) => (
            <option key={v.id} value={v.id}>
              v{v.versionNumber}
              {v.label ? `: ${v.label}` : ""}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
