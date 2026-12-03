"use client";

import { useEffect, useState } from "react";
import { Waypoints } from "lucide-react";
import { loadDashboardDocument } from "@/lib/dashboard-store";
import { getActiveProjectId, getProjectAssets, subscribeProject, type ProjectAsset } from "@/lib/project-store";
import { dashboardLayoutHash } from "@/lib/pipelines/report/dashboardBindings";
import { mergeResults } from "@/lib/pipelines/report/databaseResults";
import { computeLiveResultsWithoutPage } from "@/lib/pipelines/report/liveResults";
import type { DashboardChartResults } from "@/lib/pipelines/report/chartResults";
import type { StoredResultsSummary } from "@/lib/pipelines/adapters/refreshDashboardAdapter";
import { StoredChartResults } from "./StoredChartResults";

interface Binding {
  slotDatasetId?: string;
  datasetName?: string;
  versionNumber?: number;
  rows?: number;
}

function latestSnapshot(projectId: string): ProjectAsset | undefined {
  return getProjectAssets(projectId)
    .filter((a) => a.type === "reportSnapshot")
    .sort((a, b) => (b.metadata.generatedAt as number ?? b.updatedAt) - (a.metadata.generatedAt as number ?? a.updatedAt))[0];
}

/**
 * What the dashboard draws now, for the comparison with a refresh's stored tables: the page's own figures for the refreshed dataset when it has loaded it (those include edits not saved
 * yet), otherwise the data is read here; and the charts that read a database table, which the page never holds, are asked of the database. So the comparison works from any page.
 */
async function liveStoredResults(projectId: string, slotDatasetId: string, fromPage?: (datasetId: string) => DashboardChartResults | null): Promise<{ results: DashboardChartResults | null; notes: string[] }> {
  const doc = loadDashboardDocument(projectId);
  const loaded = fromPage?.(slotDatasetId) ?? null;
  if (!doc) return { results: loaded, notes: [] };
  const rest = await computeLiveResultsWithoutPage(projectId, doc, slotDatasetId, { includeSlot: !loaded });
  const results = loaded && rest.results ? mergeResults(loaded, rest.results) : (loaded ?? rest.results);
  return { results, notes: rest.notes };
}

/** One line above the dashboard when a pipeline has refreshed it: when, from which dataset version,
 *  and whether the layout has been edited since. Renders nothing for a dashboard no pipeline has touched. */
export function PipelineRefreshBanner({ liveResults }: { /** The tables the dashboard computes now for a dataset, from the data it has loaded — null when that dataset isn't loaded. */ liveResults?: (datasetId: string) => DashboardChartResults | null }) {
  const [snapshot, setSnapshot] = useState<ProjectAsset | undefined>(undefined);
  const [layoutMoved, setLayoutMoved] = useState(false);
  const [projectId, setProjectId] = useState("");

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      const projectId = getActiveProjectId();
      const latest = projectId ? latestSnapshot(projectId) : undefined;
      let moved = false;
      if (projectId && latest) {
        const doc = loadDashboardDocument(projectId);
        moved = !!doc && (await dashboardLayoutHash(doc)) !== latest.metadata.layoutHash;
      }
      if (!cancelled) {
        setSnapshot(latest);
        setLayoutMoved(moved);
        setProjectId(projectId ?? "");
      }
    };
    void refresh();
    const unsubscribe = subscribeProject(() => void refresh());
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  if (!snapshot) return null;
  const binding = (snapshot.metadata.bindings as Binding[] | undefined)?.[0];
  const when = typeof snapshot.metadata.generatedAt === "number" ? new Date(snapshot.metadata.generatedAt).toLocaleString() : "";
  const fields = (snapshot.metadata.fieldCheck as { checked?: number } | undefined)?.checked;
  const stored = snapshot.metadata.computedResults as StoredResultsSummary | undefined;
  const slotDatasetId = binding?.slotDatasetId;
  const stillPinned = snapshot.metadata.stillPinnedTo as { versionNumber?: number; heldBy?: "person" | "pipeline" } | undefined;
  const released = snapshot.metadata.releasedPin as { versionNumber?: number } | undefined;

  return (
    <div className="flex flex-shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-studio-border bg-studio-panel px-3 py-1 text-[11px] text-muted-foreground" data-testid="pipeline-refresh-banner">
      <Waypoints className="h-3 w-3 shrink-0" />
      <span>
        Refreshed by a pipeline{when ? ` on ${when}` : ""} from <span className="text-foreground">{binding?.datasetName ?? "a dataset"}</span>
        {binding?.versionNumber ? ` v${binding.versionNumber}` : ""}
        {typeof binding?.rows === "number" ? ` · ${binding.rows.toLocaleString()} rows` : ""}
        {typeof fields === "number" ? ` · ${fields} field${fields === 1 ? "" : "s"} checked` : ""}
      </span>
      {snapshot.metadata.pinnedDashboard === true && <span>· pinned to that version</span>}
      {stillPinned && <span className="font-medium text-hub-warn">The dashboard is still pinned to {stillPinned.versionNumber ? `v${stillPinned.versionNumber}` : "an earlier version"}{stillPinned.heldBy === "person" ? " (set by hand)" : stillPinned.heldBy === "pipeline" ? " (set by another pipeline step)" : ""}, so it isn&rsquo;t drawing this refresh.</span>}
      {released && <span>· was pinned to {released.versionNumber ? `v${released.versionNumber}` : "an earlier version"} by this step; now follows the newest version</span>}
      {layoutMoved && <span className="font-medium text-hub-warn">The layout has been edited since this refresh.</span>}
      {stored && typeof stored === "object" && (
        <div className="basis-full">
          <StoredChartResults projectId={projectId} summary={stored} live={slotDatasetId ? () => liveStoredResults(projectId, slotDatasetId, liveResults) : undefined} />
        </div>
      )}
    </div>
  );
}
