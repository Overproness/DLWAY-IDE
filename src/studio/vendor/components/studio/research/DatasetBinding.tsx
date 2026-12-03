"use client";

// Picks a Data Hub dataset to bind for full runs. Binding copies the complete bytes of one pinned
// version into the project, so a later edit in Data Hub cannot change what a run trained on.

import { useState } from "react";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { HubButton } from "../datahub/ui/hub";
import { SelectField } from "./kit";

export function DatasetBinding({ busy, onBind, pictures }: { busy: boolean; onBind: (datasetId: string, versionId: string) => void; pictures?: boolean }) {
  const datasets = useDatasetStore((state) => state.datasets);
  const versions = useDatasetStore((state) => state.versions);
  const [selected, setSelected] = useState("");
  // Research's own measurement datasets are results, never training data.
  const eligible = Object.values(datasets).filter((dataset) => (dataset.kind === "tabular" || (pictures && dataset.kind === "manifest")) && !dataset.deletedAt && !dataset.id.startsWith("research-data-"));
  const dataset = datasets[selected];
  const versionId = dataset ? dataset.pinnedVersionId || dataset.currentVersionId : "";
  const version = versions[versionId];

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <SelectField aria-label="Data Hub dataset" className="min-w-[220px] flex-1" value={selected} onChange={(event) => setSelected(event.target.value)}>
          <option value="">{eligible.length ? (pictures ? "Select a table of pictures…" : "Select a complete dataset…") : pictures ? "No table of pictures in this project" : "No tabular dataset in this project"}</option>
          {eligible.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </SelectField>
        <HubButton disabled={busy || !dataset} onClick={() => dataset && onBind(dataset.id, versionId)}>
          Bind immutable version
        </HubButton>
      </div>
      {dataset && (
        <p className="mt-1.5 text-[11.5px] leading-snug text-muted-foreground">
          Pins {version ? `v${version.versionNumber}` : "the current version"}
          {version?.stats.rowCount != null ? ` · ${version.stats.rowCount.toLocaleString()} rows` : ""} <span className="font-mono">({versionId})</span>.{" "}
          {pictures ? "Each picture is read at the model's input size and its pixels are copied into the editable project. It needs media_ref and label columns (a picture table)." : "Its complete CSV, TSV or JSON bytes are copied into the editable project."}
        </p>
      )}
    </div>
  );
}
