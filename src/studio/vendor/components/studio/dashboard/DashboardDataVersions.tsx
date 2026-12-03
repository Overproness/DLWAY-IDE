"use client";

import { useEffect, useState } from "react";
import { Pin } from "lucide-react";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import type { DatasetPins } from "@/lib/dashboard-store";
import { getActiveProjectId } from "@/lib/project-store";
import { AddToPipelineMenu } from "@/components/studio/pipelines/AddToPipelineMenu";
import { refreshDashboardStep, suggestedPipelineName } from "@/lib/pipelines/operations/addToPipeline";

const FOLLOW = "";

/** One line under the dashboard's toolbar: which version of each dataset it draws from, and a way to hold it on one. Follows the
 *  newest by default; a pin keeps what is shown the same until it is followed again or a pipeline refreshes it. */
export function DashboardDataVersions({
  datasetIds,
  pins,
  setPin,
}: {
  datasetIds: string[];
  pins: DatasetPins;
  setPin: (datasetId: string, versionId: string | null) => void;
}) {
  const [histories, setHistories] = useState<Record<string, DatasetVersion[]>>({});
  const datasets = useDatasetStore((s) => s.datasets);
  const key = datasetIds.join("|");
  const versionCounts = datasetIds.map((id) => datasets[id]?.versionCount ?? 0).join(",");

  useEffect(() => {
    let cancelled = false;
    for (const id of key.split("|").filter(Boolean)) {
      void useDatasetStore
        .getState()
        .loadVersionHistory(id)
        .then((history) => {
          if (!cancelled) setHistories((prev) => ({ ...prev, [id]: history }));
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
    // The store's version count changes when a version is added (an upload, a transform, a pipeline), so the list follows it.
  }, [key, versionCounts]);

  const rows = datasetIds.filter((id) => datasets[id]);
  if (rows.length === 0) return null;

  return (
    <div className="flex flex-shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-studio-border bg-studio-panel px-3 py-1 text-[11px] text-muted-foreground" data-testid="dashboard-data-versions">
      <span className="font-semibold uppercase tracking-wider">Data version</span>
      {rows.map((id) => {
        const dataset = datasets[id];
        // A version with no data (the empty first version a new dataset starts with) is nothing to draw, so it isn't offered.
        const history = (histories[id] ?? []).filter((v) => v.status === "ready" && !!v.primaryAssetPath);
        const newestNumber = history.find((v) => v.id === dataset.currentVersionId)?.versionNumber;
        const pin = pins[id];
        const pinned = pin ? history.find((v) => v.id === pin) : undefined;
        const gone = !!pin && history.length > 0 && !pinned;
        return (
          <label key={id} className="flex items-center gap-1.5">
            <span className="text-foreground">{dataset.name}</span>
            {history.length <= 1 && !pinned ? (
              // One version is the only thing there is to show, so there is nothing to choose between.
              <span className="font-mono text-[11px] text-foreground/80">
                {newestNumber ? `v${newestNumber}` : "no data yet"}
                {history[0] && typeof history[0].stats.rowCount === "number" ? ` · ${history[0].stats.rowCount.toLocaleString()} rows` : ""}
              </span>
            ) : (
              <select
                aria-label={`Version of ${dataset.name} the dashboard shows`}
                className={`${hubSelectClass} h-6 max-w-[17rem] py-0 text-[11px]`}
                value={pinned ? pin : FOLLOW}
                onChange={(e) => setPin(id, e.target.value === FOLLOW ? null : e.target.value)}
              >
                <option value={FOLLOW}>Always the newest{newestNumber ? ` (now v${newestNumber})` : ""}</option>
                <optgroup label="Hold at one version">
                  {history.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.versionNumber} · {typeof v.stats.rowCount === "number" ? `${v.stats.rowCount.toLocaleString()} rows · ` : ""}
                      {new Date(v.createdAt).toLocaleDateString()}
                    </option>
                  ))}
                </optgroup>
              </select>
            )}
            {pinned && (
              <span className="flex items-center gap-1 text-hub-warn">
                <Pin className="h-3 w-3" />
                pinned to v{pinned.versionNumber}
                {newestNumber && newestNumber > pinned.versionNumber ? ` · v${newestNumber} available` : ""}
              </span>
            )}
            {gone && <span className="text-hub-danger">its pinned version is gone, showing the newest</span>}
            {getActiveProjectId() && (
              <AddToPipelineMenu
                projectId={getActiveProjectId()!}
                what={`a refresh of this dashboard from ${dataset.name}`}
                suggestedName={`${suggestedPipelineName(dataset.name).replace(/ pipeline$/, "")} dashboard refresh`}
                step={() => refreshDashboardStep(getActiveProjectId()!, id)}
                className="inline-flex items-center rounded border border-border p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              />
            )}
          </label>
        );
      })}
    </div>
  );
}
