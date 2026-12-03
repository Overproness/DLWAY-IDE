"use client";
import { useId } from "react";
import { Label } from "@/components/ui/label";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { loadDashboardDocument } from "@/lib/dashboard-store";
import { getAsset } from "@/lib/project-store";
import { collectDashboardFieldRefs, dashboardDatasetIds } from "@/lib/pipelines/report/dashboardBindings";
import type { RefreshDashboardAdapterConfig } from "@/lib/pipelines/adapters/refreshDashboardAdapter";

export function RefreshDashboardForm({
  config,
  upstreamDatasetId,
  update,
}: {
  config: RefreshDashboardAdapterConfig;
  upstreamDatasetId: string | undefined;
  update: (config: RefreshDashboardAdapterConfig) => void;
}) {
  const id = useId();
  const doc = loadDashboardDocument(config.projectId);
  if (!doc) {
    return <p className="text-xs text-muted-foreground">This project has no saved dashboard yet. Build one in the Dashboard view, it is saved automatically, then come back to refresh it from a pipeline.</p>;
  }

  const ids = dashboardDatasetIds(config.projectId);
  const nameOf = (datasetId: string) => getAsset(datasetId, config.projectId)?.name ?? datasetId;
  const refs = config.datasetId ? collectDashboardFieldRefs(doc, config.datasetId) : null;
  const sameAsInput = !!upstreamDatasetId && upstreamDatasetId === config.datasetId;

  return (
    <>
      <p className="text-xs text-muted-foreground">
        The data connected to this step becomes the next version of the dataset the dashboard reads, after every field the dashboard uses is confirmed to be in it. If a field is missing, or a measure
        arrives as text, nothing is published and the step fails, so the dashboard is never refreshed onto data it can&rsquo;t draw.
      </p>

      <div className="space-y-1">
        <Label htmlFor={`${id}-dataset`} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Dashboard dataset
        </Label>
        <select id={`${id}-dataset`} className={`${hubSelectClass} w-full`} value={config.datasetId} onChange={(e) => update({ ...config, datasetId: e.target.value })}>
          <option value="">Choose a dataset…</option>
          {ids.map((datasetId) => (
            <option key={datasetId} value={datasetId}>
              {nameOf(datasetId)}
            </option>
          ))}
          {config.datasetId && !ids.includes(config.datasetId) && <option value={config.datasetId}>{nameOf(config.datasetId)} (not used by any widget)</option>}
        </select>
        {ids.length === 0 && <p className="text-[11px] text-destructive">No widget of the dashboard has a dataset yet.</p>}
      </div>

      {refs && (
        <div className="rounded-md border border-border bg-card/55 p-2.5 text-[11px]">
          <p className="font-medium">
            {refs.widgetCount} widget{refs.widgetCount === 1 ? "" : "s"} · {refs.columns.length} column{refs.columns.length === 1 ? "" : "s"} checked
          </p>
          <p className="mt-0.5 leading-snug text-muted-foreground">{refs.columns.map((c) => c.column).join(", ") || "No columns are read yet."}</p>
        </div>
      )}

      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" className="mt-0.5" checked={config.pinDashboard === true} onChange={(e) => update({ ...config, pinDashboard: e.target.checked || undefined })} />
        <span>
          Keep the dashboard on this version
          <span className="block text-[10px] text-muted-foreground">
            After the refresh the dashboard is pinned to the version it just fed, so newer versions of the dataset don&rsquo;t change what it shows until the next refresh. You can follow the newest again from the Dashboard.
          </span>
        </span>
      </label>

      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" className="mt-0.5" checked={config.includeDatabaseCharts !== false} onChange={(e) => update({ ...config, includeDatabaseCharts: e.target.checked ? undefined : false })} />
        <span>
          Keep the results of charts that read a database table
          <span className="block text-[10px] text-muted-foreground">
            A chart on a table kept in a database is drawn from the totals the database gives. At the end of the run those questions are asked again, as you, and the answers are kept with the refresh. A chart
            that needs every row of each bar (a formula measure, a value that is not summarized) is listed as not kept. If the database does not answer, the refresh still stands.
          </span>
        </span>
      </label>

      <p className="text-[10px] text-muted-foreground">
        {sameAsInput
          ? "The connected data is already that dataset (an earlier step wrote its new version there), so it is checked and recorded, not copied again."
          : "The connected data is added to the dashboard's dataset as a new version; its earlier versions stay in Data Hub."}{" "}
        The refresh is recorded with the dataset version, the fields checked and the layout it ran under. Unless you keep the dashboard on this version, it shows the dataset&rsquo;s newest version.
      </p>
    </>
  );
}
