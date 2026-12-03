"use client";

// Dataset profile — design artboard 8a ("column list + inline distributions · deep stats on
// selection · every ⚠ links to Transform"), with its sibling tabs: Preview (a sample grid), Files
// (the version's asset list), Versions (artboard 12b, VersionsPanel) and Lineage (artboard 13a,
// LineageGraph). Profiles come from the JS/SQL dual-path profiler and are cached per immutable
// version (profileStore.ts); quality issues are qualityIssues.ts's four real checks, each with a
// real "View rows" query where one exists and "Fix in Transform" pre-seeding the fixing step.
//
// Scoped to single-file tabular datasets (anything DuckDB can read) — DataHub routes multi-file
// trees to the Structure Manager instead, and this screen says so plainly if reached anyway.
// "change type ▾" opens the schema editor, where type conversions are previewed and applied.

import { useEffect, useMemo, useState } from "react";
import { MoreHorizontal, Search } from "lucide-react";
import { getActiveProject } from "@/lib/project-store";
import { AddToPipelineMenu } from "@/components/studio/pipelines/AddToPipelineMenu";
import { stepForAsset, suggestedPipelineName } from "@/lib/pipelines/operations/addToPipeline";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { getCachedProfile } from "@/lib/dataHub/profile/profileStore";
import { ANALYSIS_REVISION, type QualityIssue } from "@/lib/dataHub/profile/qualityIssues";
import { seedStepsForIssue } from "@/lib/dataHub/profile/quickFix";
import type { StepSpec } from "@/lib/dataHub/transform/session";
import type { ColumnProfile } from "@/lib/dataHub/eda";
import { stdevOf } from "@/lib/dataHub/profile/stdev";
import { StdevBasisToggle, useStdevBasis } from "./StdevBasisToggle";
import { useDatasetProfile } from "./useDatasetProfile";
import { warmEngine } from "@/lib/dataHub/engine";
import { LOCAL_PROFILE_MAX_BYTES } from "@/lib/dataHub/profile/localTable";
import type { DatasetAsset, DatasetVersion } from "@/lib/dataHub/model/types";
import { dfToRecords, type DataFrame } from "@/lib/ml/preprocessing/types";
import { dataFrameSource } from "@/components/studio/grid/adapters/dataFrameSource";
import { DataGrid } from "@/components/studio/grid/DataGrid";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { VersionsPanel } from "./VersionsPanel";
import { DatasetOcrBanner } from "./DatasetOcrBanner";
import { LineageGraph } from "./LineageGraph";
import {
  Callout,
  CenterMessage,
  HubButton,
  HubScreen,
  HubTopBar,
  IconButton,
  LoadingMessage,
  SectionLabel,
  Spacer,
  StatBox,
  Tag,
  hubSelectClass,
} from "./ui/hub";
import { formatBytes, formatCompact, formatNumber, formatPercent, formatRelativeTime, formatShortDate } from "./ui/format";
import { MODALITY_BADGE, ORIGIN_LABEL, modalityOf, qualityFromProfiles, sizeHint } from "./ui/datasetMeta";
import { HuggingFaceProvenance } from "./HuggingFaceProvenance";
import { CloudBucketProvenance } from "./CloudBucketProvenance";
import { CloudDriveProvenance } from "./CloudDriveProvenance";
import { ConvertToMeasureDialog } from "./ConvertToMeasureDialog";
import { withColumnFormats } from "@/lib/dataHub/transform/columnFormats";
import { DatasetFieldsPanel } from "./DatasetFieldsPanel";
import { HealthView } from "./HealthView";
import { IntegrityPill } from "./IntegrityPill";
import type { SplitMode } from "@/lib/dataHub/transform/rowSplit";

export type ProfileTab = "preview" | "columns" | "health" | "files" | "versions" | "lineage";

const TABS: { id: ProfileTab; label: string }[] = [
  { id: "preview", label: "Preview" },
  { id: "columns", label: "Columns" },
  { id: "health", label: "Health" },
  { id: "files", label: "Files" },
  { id: "versions", label: "Versions" },
  { id: "lineage", label: "Lineage" },
];
const VIEW_ROWS_LIMIT = 200;


/** Up to 5 normalized bar heights for a column row's inline distribution. */
function sparklineBars(profile: ColumnProfile): number[] {
  const counts = profile.numeric
    ? profile.numeric.histogram.map((b) => b.count)
    : profile.categorical
      ? profile.categorical.topValues.map((v) => v.count)
      : [];
  if (counts.length === 0) return [];
  const step = Math.ceil(counts.length / 5);
  const sample = counts.length > 5 ? counts.filter((_, i) => i % step === 0).slice(0, 5) : counts;
  const max = Math.max(...sample, 1);
  return sample.map((c) => c / max);
}

function missingPercent(profile: ColumnProfile): number {
  return profile.count > 0 ? (profile.missing / profile.count) * 100 : 0;
}

function issueCopy(issue: QualityIssue): { headline: string; detail: string } {
  switch (issue.kind) {
    case "outliers":
      return { headline: `${issue.count.toLocaleString()} value${issue.count === 1 ? "" : "s"} > 3σ`, detail: "likely data-entry errors" };
    case "outliers-iqr":
      return {
        headline: `${issue.count.toLocaleString()} value${issue.count === 1 ? "" : "s"} outside 1.5 × IQR`,
        detail: `normal range ${formatNumber(issue.lower)} to ${formatNumber(issue.upper)} (Q1 ${formatNumber(issue.q1)}, Q3 ${formatNumber(issue.q3)}); ${issue.below.toLocaleString()} below, ${issue.above.toLocaleString()} above. Nothing is removed unless you apply the fix.`,
      };
    case "constant-column":
      return { headline: "every non-null value is identical", detail: "carries no information for a model" };
    case "mixed-type":
      return { headline: `${issue.count.toLocaleString()} non-numeric value${issue.count === 1 ? "" : "s"}`, detail: "in an otherwise numeric column" };
    case "duplicate-rows":
      return { headline: `${issue.count.toLocaleString()} duplicate row${issue.count === 1 ? "" : "s"}`, detail: "exact copies of an earlier row" };
  }
}

function QualityRing({ value }: { value: number | null }) {
  return (
    <span
      className="grid h-11 w-11 shrink-0 place-items-center rounded-full"
      style={{
        background:
          value === null ? "hsl(var(--foreground) / 0.08)" : `conic-gradient(hsl(var(--primary)) 0 ${value}%, hsl(var(--foreground) / 0.08) ${value}% 100%)`,
      }}
    >
      <span className="grid h-[34px] w-[34px] place-items-center rounded-full bg-background font-display text-sm font-bold">{value ?? "-"}</span>
    </span>
  );
}

function StripTag({ children, warn }: { children: React.ReactNode; warn?: boolean }) {
  return <Tag tone={warn ? "warn" : "neutral"} className={cn("px-[11px] py-[3px] text-[11px]", !warn && "text-foreground/70")}>{children}</Tag>;
}

export function ProfileView({
  datasetId,
  initialTab = "preview",
  onClose,
  onOpenTransform,
  onOpenSchema,
  onOpenStructure,
  onOpenSplit,
}: {
  datasetId: string;
  initialTab?: ProfileTab;
  onClose: () => void;
  onOpenTransform: (datasetId: string, seedSteps?: StepSpec[]) => void;
  onOpenSchema: (datasetId: string) => void;
  onOpenStructure: (datasetId: string) => void;
  onOpenSplit: (datasetId: string, prefill: { mode: SplitMode; column?: string; identicalOn?: string[] }) => void;
}) {
  const dataset = useDatasetStore((s) => s.datasets[datasetId]);
  const version = useDatasetStore((s) => (dataset ? s.versions[dataset.currentVersionId] : undefined));
  const loadVersionHistory = useDatasetStore((s) => s.loadVersionHistory);
  const listAllAssets = useDatasetStore((s) => s.listAllAssets);

  const [activeTab, setActiveTab] = useState<ProfileTab>(initialTab);
  const [leftSlot, setLeftSlot] = useState<HTMLDivElement | null>(null);
  const [rightSlot, setRightSlot] = useState<HTMLDivElement | null>(null);
  const { result, preview, loading, profiling: reprofiling, stage, error, runProfile, readIssueRows, retryPreview } = useDatasetProfile(getActiveProject()?.id, version, activeTab === "preview" || activeTab === "columns");
  const profiles = result?.profiles ?? null;
  const profiledAt = result?.computedAt ?? null;
  const qualityIssues = useMemo(() => result?.analysis?.qualityIssues ?? [], [result]);
  const correlations = useMemo(() => result?.analysis?.correlations ?? [], [result]);
  const [versionHistory, setVersionHistory] = useState<DatasetVersion[]>([]);
  const [previousQuality, setPreviousQuality] = useState<{ value: number; versionNumber: number } | null>(null);
  const [assets, setAssets] = useState<{ treeId: string; list: DatasetAsset[] } | null>(null);
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<"missing" | "name" | "issues">("missing");
  const [selectedColumn, setSelectedColumn] = useState<string | null>(null);
  // The column whose "Convert to measure" dialog is open.
  const [convertColumn, setConvertColumn] = useState<string | null>(null);
  const [lineageColumn, setLineageColumn] = useState<string | null>(null);
  const [rowsView, setRowsView] = useState<{ title: string; sql: string; issue: QualityIssue; profile: ColumnProfile | null } | null>(null);
  const [rowsResult, setRowsResult] = useState<{ sql: string; df?: DataFrame; error?: string } | null>(null);

  const versionId = version?.id;

  // Version history, and the previous version's cached quality for the "▲ +5 since v2" delta.
  useEffect(() => {
    if (!versionId) return;
    let cancelled = false;
    void loadVersionHistory(datasetId).then(async (history) => {
      if (cancelled) return;
      setVersionHistory(history);
      const current = history.find((v) => v.id === versionId);
      if (!current) return;
      const previous =
        history.find((v) => v.id === current.parentVersionId) ??
        [...history].filter((v) => v.versionNumber < current.versionNumber).sort((a, b) => b.versionNumber - a.versionNumber)[0];
      if (!previous?.primaryAssetPath) return;
      const cached = await getCachedProfile(previous.id, previous.primaryAssetPath).catch(() => null);
      const value = cached ? qualityFromProfiles(cached.profiles) : null;
      if (!cancelled && value !== null) setPreviousQuality({ value, versionNumber: previous.versionNumber });
    });
    return () => {
      cancelled = true;
    };
  }, [datasetId, versionId, loadVersionHistory]);

  useEffect(() => {
    if (activeTab !== "files" || !version || assets?.treeId === version.treeId) return;
    let cancelled = false;
    const treeId = version.treeId;
    void listAllAssets(treeId).then((list) => {
      if (!cancelled) setAssets({ treeId, list });
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, version, assets, listAllAssets]);

  useEffect(() => {
    if (!rowsView) return;
    let cancelled = false;
    const sql = rowsView.sql;
    readIssueRows(rowsView.issue, rowsView.profile)
      .then((df) => {
        if (!cancelled) setRowsResult({ sql, df });
      })
      .catch((err: unknown) => {
        if (!cancelled) setRowsResult({ sql, error: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [rowsView, readIssueRows]);

  const columnsWithIssues = useMemo(() => new Set(qualityIssues.flatMap((q) => ("column" in q ? [q.column] : []))), [qualityIssues]);

  const filteredSortedProfiles = useMemo(() => {
    if (!profiles) return [];
    const q = search.trim().toLowerCase();
    const list = q ? profiles.filter((p) => p.header.toLowerCase().includes(q)) : [...profiles];
    if (sortKey === "missing") list.sort((a, b) => missingPercent(b) - missingPercent(a));
    else if (sortKey === "issues") list.sort((a, b) => Number(columnsWithIssues.has(b.header)) - Number(columnsWithIssues.has(a.header)) || missingPercent(b) - missingPercent(a));
    else list.sort((a, b) => a.header.localeCompare(b.header));
    return list;
  }, [profiles, search, sortKey, columnsWithIssues]);

  const selectedProfile = useMemo(() => {
    if (!profiles || profiles.length === 0) return null;
    return profiles.find((p) => p.header === selectedColumn) ?? filteredSortedProfiles[0] ?? profiles[0];
  }, [profiles, selectedColumn, filteredSortedProfiles]);

  const stdevBasis = useStdevBasis();
  const sampleOrPopulationStd = selectedProfile?.numeric ? stdevOf(selectedProfile.numeric, stdevBasis) : null;

  const selectedIssues = useMemo(
    () => (selectedProfile ? qualityIssues.filter((q) => "column" in q && q.column === selectedProfile.header) : []),
    [selectedProfile, qualityIssues],
  );
  const duplicateRowsIssue = qualityIssues.find((q) => q.kind === "duplicate-rows") ?? null;

  const selectedCorrelations = useMemo(() => {
    if (!selectedProfile) return [];
    return correlations
      .filter((p) => (p.a === selectedProfile.header || p.b === selectedProfile.header) && Math.abs(p.r) >= 0.1)
      .map((p) => ({ other: p.a === selectedProfile.header ? p.b : p.a, r: p.r }))
      .slice(0, 6);
  }, [selectedProfile, correlations]);

  const qualityPct = useMemo(() => (profiles ? qualityFromProfiles(profiles) : null), [profiles]);
  const outlierColumnCount = new Set(qualityIssues.filter((q) => q.kind === "outliers" || q.kind === "outliers-iqr").map((q) => (q as { column: string }).column)).size;
  const otherIssueCount = qualityIssues.filter((q) => q.kind !== "outliers" && q.kind !== "outliers-iqr").length;
  const analysisIsStale = !!result?.analysis && result.analysis.revision !== ANALYSIS_REVISION;

  // The rows loaded for the preview, for the dialogs that show bins and groups on real values.
  const fieldRows = useMemo(() => (preview ? dfToRecords(preview) : []), [preview]);
  // The formats saved with this version (a currency, a percentage) show on the preview rows as they do in Transform and on dashboards.
  const previewSource = useMemo(() => (preview && versionId ? dataFrameSource(`profile-preview-${versionId}`, withColumnFormats(preview, version?.columnFormats)) : null), [preview, versionId, version?.columnFormats]);
  const shownRows = rowsView && rowsResult?.sql === rowsView.sql ? rowsResult : null;
  const rowsSource = useMemo(() => (shownRows?.df ? dataFrameSource(`profile-rows-${shownRows.sql}`, shownRows.df) : null), [shownRows]);

  const openRows = (issue: QualityIssue, profile: ColumnProfile | null) => {
    if (issue.kind === "constant-column") return;
    const sql = JSON.stringify([versionId, issue, profile?.header]);
    const copy = issueCopy(issue);
    setRowsView({ title: "column" in issue ? `${issue.column} · ${copy.headline}` : copy.headline, sql, issue, profile });
  };

  const requestProfile = (force = false) => {
    setActiveTab("columns");
    void runProfile(force);
  };

  if (!dataset || !version) return null;

  const modality = modalityOf(dataset, version);
  const tabCrumb = activeTab === "versions" ? "Versions" : activeTab === "lineage" ? "Lineage" : null;
  const showSummary = !tabCrumb;
  const rowCount = version.stats.rowCount ?? profiles?.[0]?.count ?? null;
  const liveDatabase = !!version.databaseRef && version.databaseRef.mode !== "snapshot";
  const sortedHistory = [...versionHistory].sort((a, b) => b.versionNumber - a.versionNumber);
  const qualityDelta = qualityPct !== null && previousQuality ? qualityPct - previousQuality.value : null;

  return (
    <HubScreen>
      <HubTopBar
        crumbs={[
          { label: "DataHub", onClick: onClose },
          { label: dataset.name, strong: true, badge: MODALITY_BADGE[modality], onClick: tabCrumb ? () => setActiveTab("columns") : undefined },
          ...(tabCrumb ? [{ label: tabCrumb }] : []),
        ]}
        onClose={onClose}
      >
        {!tabCrumb && (
          <Tag className="px-2 text-foreground/65">
            {ORIGIN_LABEL[dataset.origin]} · v{version.versionNumber}
          </Tag>
        )}
        {!tabCrumb && version.hfRef && <HuggingFaceProvenance hfRef={version.hfRef} />}
        {!tabCrumb && version.bucketRef && <CloudBucketProvenance datasetId={dataset.id} versionId={version.id} bucketRef={version.bucketRef} />}
        {!tabCrumb && version.driveRef && <CloudDriveProvenance datasetId={dataset.id} versionId={version.id} driveRef={version.driveRef} />}
        {!tabCrumb && <IntegrityPill versionId={version.id} onClick={() => setActiveTab("health")} />}
        {!tabCrumb && version.kaggleRef && (
          <span className="ml-1.5" title={`Kaggle licence for ${version.kaggleRef.ownerSlug}/${version.kaggleRef.datasetSlug} at import time`}>
            <Tag className="px-2 text-foreground/65">{version.kaggleRef.licenseName ?? "Licence not listed"}</Tag>
          </span>
        )}
        <div ref={setLeftSlot} className="ml-3 flex items-center gap-2 empty:hidden" />
        <Spacer />
        <div ref={setRightSlot} className="flex items-center gap-2 empty:hidden" />
        {!tabCrumb && (
          <>
            <HubButton variant="ghost" onClick={() => onOpenStructure(dataset.id)} title={dataset.kind === "tabular" ? "Split the rows into train, validation and test" : "Files, roles and splits"}>
              {dataset.kind === "tabular" ? "Splits" : "Structure"}
            </HubButton>
            {getActiveProject()?.id && (
              <AddToPipelineMenu projectId={getActiveProject()!.id!} what="this dataset" label="Add to pipeline" suggestedName={suggestedPipelineName(dataset.name)} step={() => stepForAsset(getActiveProject()!.id!, "dataSource", dataset.id)} />
            )}
            <HubButton variant="outline" disabled={reprofiling} onPointerEnter={() => { if (version.stats.totalBytes > LOCAL_PROFILE_MAX_BYTES) void warmEngine().catch(() => {}); }} onClick={() => requestProfile(!!profiles)}>
              {reprofiling ? "Profiling…" : profiles ? "Re-profile" : "Profile dataset"}
            </HubButton>
            <HubButton variant="gradient" onClick={() => onOpenTransform(dataset.id)}>
              Open in Transform
            </HubButton>
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton aria-label="More actions">
              <MoreHorizontal className="h-3.5 w-3.5" />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52 text-xs">
            <DropdownMenuItem onSelect={() => onOpenSchema(dataset.id)}>Edit schema &amp; ML roles</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => requestProfile(true)} disabled={reprofiling}>
              {profiles ? "Re-profile" : "Profile dataset"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {TABS.map((t) => (
              <DropdownMenuItem key={t.id} onSelect={() => setActiveTab(t.id)}>
                {t.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </HubTopBar>

      {showSummary && (
        <div className="flex flex-wrap items-center gap-3.5 border-b border-border/70 px-[18px] py-[13px]">
          <QualityRing value={qualityPct} />
          <span className="flex flex-col gap-px">
            <span className="text-[11px] text-muted-foreground">quality</span>
            {qualityDelta !== null ? (
              <span className={cn("text-[11px]", qualityDelta >= 0 ? "text-hub-success" : "text-hub-danger")}>
                {qualityDelta === 0 ? "± 0" : qualityDelta > 0 ? `▲ +${qualityDelta}` : `▼ ${qualityDelta}`} since v{previousQuality!.versionNumber}
              </span>
            ) : (
              <span className="text-[11px] text-muted-foreground/60">{stage ?? (profiles ? "non-missing cells" : "not profiled")}</span>
            )}
          </span>
          <span className="h-[30px] w-px bg-border" />
          {rowCount !== null && <StripTag>{formatCompact(rowCount)} {liveDatabase ? "preview rows" : "rows"}</StripTag>}
          <StripTag>{version.stats.columnCount ?? profiles?.length ?? "-"} columns</StripTag>
          <span title={sizeHint(version)}>
            <StripTag>{formatBytes(version.stats.totalBytes)}</StripTag>
          </span>
          {qualityPct !== null && qualityPct < 100 && <StripTag warn>{formatPercent(100 - qualityPct)} missing</StripTag>}
          {outlierColumnCount > 0 && <StripTag warn>{outlierColumnCount} outlier col{outlierColumnCount === 1 ? "" : "s"}</StripTag>}
          {otherIssueCount > 0 && <StripTag warn>{otherIssueCount} other issue{otherIssueCount === 1 ? "" : "s"}</StripTag>}
          <Spacer />
          <span className="text-[11.5px] text-muted-foreground">
            v{version.versionNumber} ·{" "}
            {version.recipeRef ? (
              <>
                produced by a <span className="text-primary">transform recipe</span>
              </>
            ) : (
              `${version.createdBy === "import" ? "imported" : version.createdBy} ${formatShortDate(version.createdAt)}`
            )}{" "}
            ·{" "}
            <button type="button" onClick={() => setActiveTab("versions")} className="border-b border-muted-foreground/40 hover:text-foreground">
              history
            </button>
          </span>
        </div>
      )}

      <div className="flex shrink-0 flex-wrap items-center gap-x-5 border-b border-border/70 px-[18px]">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={cn(
              "-mb-px border-b-2 py-2.5 text-[12.5px] transition-colors",
              activeTab === t.id ? "border-primary font-semibold text-primary" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
        <Spacer />
        {profiledAt && showSummary && (
          <span className="py-1 font-mono text-[11px] text-muted-foreground/80">
            profiled {formatRelativeTime(profiledAt)} ·{" "}
            <button type="button" onClick={() => requestProfile(true)} disabled={reprofiling} className="text-primary hover:underline disabled:opacity-50">
              {reprofiling ? "re-profiling…" : "re-profile"}
            </button>
          </span>
        )}
      </div>

      {error && (
        <div className="border-b border-border/70 px-[18px] py-3">
          <Callout tone="warn" actions={<HubButton variant="outline" size="sm" onClick={() => error.kind === "preview" ? retryPreview() : void runProfile(true)}>Retry</HubButton>}>
            {error.message}
          </Callout>
        </div>
      )}

      {/* kept mounted while the preview reloads or another tab is shown, so a run and its result are not lost */}
      {getActiveProject()?.id && <DatasetOcrBanner key={datasetId} projectId={getActiveProject()!.id!} datasetId={datasetId} version={version} className={activeTab === "preview" ? "mx-[18px] my-2" : "hidden"} />}

      {activeTab === "health" ? (
        getActiveProject()?.id ? (
          <HealthView key={version.id} projectId={getActiveProject()!.id!} datasetId={datasetId} version={version} onOpenTransform={onOpenTransform} onOpenSplit={onOpenSplit} />
        ) : null
      ) : activeTab === "versions" ? (
        <VersionsPanel datasetId={datasetId} actionsSlot={rightSlot} onOpenColumns={() => setActiveTab("columns")} />
      ) : activeTab === "lineage" ? (
        <LineageGraph key={lineageColumn ?? ""} datasetId={datasetId} currentVersionId={version.id} initialColumn={lineageColumn} controlsSlot={leftSlot} />
      ) : activeTab === "files" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-[18px] py-4">
          <div className="flex items-center gap-2">
            <SectionLabel>
              Files · v{version.versionNumber} · {version.stats.fileCount.toLocaleString()}
            </SectionLabel>
            <Spacer />
            <HubButton variant="outline" size="sm" onClick={() => onOpenStructure(dataset.id)}>
              Open structure manager →
            </HubButton>
          </div>
          {!assets || assets.treeId !== version.treeId ? (
            <LoadingMessage>Listing files…</LoadingMessage>
          ) : (
            <div className="overflow-hidden rounded-[11px] border border-border bg-card/55">
              <div className="grid grid-cols-[minmax(0,2.5fr)_.7fr_.6fr_.6fr_.6fr] gap-2.5 border-b border-border px-3.5 py-[7px] font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80">
                <span>path</span>
                <span>role</span>
                <span>format</span>
                <span>size</span>
                <span>rows</span>
              </div>
              {assets.list
                .filter((a) => a.kind === "file")
                .map((a) => (
                  <div key={a.path} className="grid grid-cols-[minmax(0,2.5fr)_.7fr_.6fr_.6fr_.6fr] gap-2.5 border-b border-border/55 px-3.5 py-1.5 font-mono text-[11.5px] last:border-b-0 hover:bg-foreground/[0.03]">
                    <span className="truncate text-foreground/90" title={a.path}>
                      {a.path}
                      {a.path === version.primaryAssetPath && <span className="ml-2 text-primary">primary</span>}
                    </span>
                    <span className="text-primary">{a.role}</span>
                    <span className="text-foreground/65">{a.formatId || "-"}</span>
                    <span className="text-foreground/65">{formatBytes(a.blob?.size ?? 0)}</span>
                    <span className="text-foreground/65">{a.rowCount != null ? formatCompact(a.rowCount) : "-"}</span>
                  </div>
                ))}
            </div>
          )}
        </div>
      ) : loading ? (
        <LoadingMessage>Loading preview…</LoadingMessage>
      ) : activeTab === "preview" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">{previewSource && <DataGrid source={previewSource} />}</div>
          <div className="flex items-center gap-3 border-t border-border/70 px-[18px] py-2 font-mono text-[11px] text-muted-foreground">
            first {preview?.rowCount.toLocaleString() ?? "-"} rows{rowCount !== null ? ` of ${rowCount.toLocaleString()}` : ""} · read-only sample
            <Spacer />
            <HubButton variant="text" onClick={() => onOpenTransform(dataset.id)}>
              Edit in Transform →
            </HubButton>
          </div>
        </div>
      ) : !profiles ? (
        <CenterMessage>
          <div className="flex flex-col items-center gap-3">
            <span>Full profiling is optional. Analyze column statistics, data quality and correlations when you are ready.</span>
            <HubButton variant="gradient" disabled={reprofiling} onClick={() => void runProfile()}>{stage ?? "Profile dataset"}</HubButton>
          </div>
        </CenterMessage>
      ) : (
        <>
          {version.databaseRef?.snapshotTruncated && (
            <div className="shrink-0 border-b border-border/70 px-[18px] py-2.5"><Callout tone="warn">This snapshot contains the first 25,000 source rows. It is a partial copy.</Callout></div>
          )}
          {liveDatabase && (
            <div className="shrink-0 border-b border-border/70 px-[18px] py-2.5">
              <Callout tone="neutral">This profile describes the saved preview{version.databaseRef?.rowCountEstimate != null ? ` of approximately ${version.databaseRef.rowCountEstimate.toLocaleString()} source rows` : ""}. Import a snapshot in Connections to profile or transform a complete copy.</Callout>
            </div>
          )}
          {analysisIsStale && (
            <div className="shrink-0 border-b border-border/70 px-[18px] py-2.5">
              <Callout tone="neutral" actions={<HubButton variant="outline" size="sm" disabled={reprofiling} onClick={() => requestProfile(true)}>Re-profile</HubButton>}>
                This profile was saved before IQR outlier detection was added. Re-profile to check every numeric column against the 1.5 × IQR rule.
              </Callout>
            </div>
          )}
          {duplicateRowsIssue && (
            <div className="shrink-0 border-b border-border/70 px-[18px] py-2.5">
              <Callout
                tone="warn"
                actions={
                  <>
                    <HubButton variant="outline" size="sm" onClick={() => openRows(duplicateRowsIssue, null)}>
                      View rows
                    </HubButton>
                    <HubButton variant="solid" size="sm" onClick={() => onOpenTransform(dataset.id, seedStepsForIssue(duplicateRowsIssue, undefined))}>
                      Fix in Transform
                    </HubButton>
                  </>
                }
              >
                <span className="font-semibold">{issueCopy(duplicateRowsIssue).headline}</span>: {issueCopy(duplicateRowsIssue).detail}
              </Callout>
            </div>
          )}
          <div className="flex min-h-0 flex-1 items-stretch overflow-hidden">
            <div className="flex min-w-0 flex-[1.25] flex-col gap-1.5 overflow-y-auto border-r border-border/70 px-4 py-3.5">
              <div className="mb-1 flex items-center gap-2.5">
                <label className="flex flex-1 items-center gap-2 rounded-lg border border-border bg-foreground/[0.03] px-[11px] py-[5px]">
                  <Search className="h-3 w-3 text-muted-foreground" />
                  <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="filter columns…" className="w-full bg-transparent text-[11.5px] outline-none placeholder:text-muted-foreground" />
                </label>
                <select value={sortKey} onChange={(e) => setSortKey(e.target.value as typeof sortKey)} className={cn(hubSelectClass, "border-transparent bg-transparent text-[11px] text-muted-foreground")}>
                  <option value="missing">sort: missing</option>
                  <option value="issues">sort: issues</option>
                  <option value="name">sort: name</option>
                </select>
              </div>
              <div className="grid grid-cols-[minmax(0,1.3fr)_.6fr_.55fr_.9fr] gap-2.5 px-3 py-1 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80">
                <span>column</span>
                <span>type</span>
                <span>missing</span>
                <span>distribution</span>
              </div>
              {filteredSortedProfiles.map((p) => {
                const pct = missingPercent(p);
                const bars = sparklineBars(p);
                const hasIssue = columnsWithIssues.has(p.header);
                const selected = selectedProfile?.header === p.header;
                return (
                  <button
                    key={p.header}
                    type="button"
                    onClick={() => setSelectedColumn(p.header)}
                    className={cn(
                      "grid grid-cols-[minmax(0,1.3fr)_.6fr_.55fr_.9fr] items-center gap-2.5 rounded-[9px] border px-3 py-[7px] text-left transition-colors",
                      selected ? "border-primary/50 bg-primary/[0.07]" : "border-transparent hover:bg-foreground/[0.04]",
                    )}
                  >
                    <span className="truncate font-mono text-[12.5px] font-semibold" title={p.header}>
                      {p.header}
                    </span>
                    <span className="truncate font-mono text-[10.5px] text-primary">{p.kind}</span>
                    <span className={cn("font-mono text-[11px]", pct >= 5 || hasIssue ? "text-hub-warn" : "text-muted-foreground")}>
                      {formatPercent(pct)}
                      {hasIssue && " !"}
                    </span>
                    <span className="flex h-[18px] items-end gap-0.5">
                      {bars.length === 0 ? (
                        <span className="font-mono text-[10.5px] text-muted-foreground/70">free text</span>
                      ) : (
                        bars.map((h, i) => <span key={i} className={cn("w-2 rounded-t-[2px]", selected ? "bg-primary/75" : "bg-primary/35")} style={{ height: `${Math.max(h * 100, 8)}%` }} />)
                      )}
                    </span>
                  </button>
                );
              })}
              {filteredSortedProfiles.length === 0 && <span className="px-3 py-4 text-center text-[11px] text-muted-foreground">No columns match.</span>}
            </div>

            {/* Nothing in this column may shrink: it scrolls, and a flex child squeezed to fit a short window took the chart's whole height (the bars are a percentage of it). */}
            <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-[18px] py-3.5 [&>*]:shrink-0">
              {selectedProfile && (
                <>
                  <div className="flex items-baseline gap-2.5">
                    <span className="truncate font-mono text-base font-semibold">{selectedProfile.header}</span>
                    <Tag tone="accent">{selectedProfile.kind}</Tag>
                    <Spacer />
                    <HubButton
                      variant="ghost"
                      size="sm"
                      title="Where this column came from and what was built from it"
                      onClick={() => {
                        setLineageColumn(selectedProfile.header);
                        setActiveTab("lineage");
                      }}
                    >
                      trace lineage
                    </HubButton>
                    <HubButton variant="outline" size="sm" onClick={() => onOpenSchema(dataset.id)} title="Preview and apply a type conversion in the schema editor">
                      change type ▾
                    </HubButton>
                  </div>

                  {(selectedProfile.numeric || selectedProfile.categorical) && (
                    <>
                      <div className="flex h-[120px] items-end gap-[5px] rounded-[11px] border border-border bg-card/55 px-4 pb-3 pt-3.5">
                        {(selectedProfile.numeric
                          ? selectedProfile.numeric.histogram
                          : selectedProfile.categorical!.topValues.map((v) => ({ bucket: v.value, count: v.count }))
                        ).map((b, i, arr) => {
                          const max = Math.max(...arr.map((x) => x.count), 1);
                          return <span key={i} title={`${b.bucket}: ${b.count.toLocaleString()}`} className="flex-1 rounded-t-[3px] bg-primary/75" style={{ height: `${Math.max((b.count / max) * 100, 3)}%` }} />;
                        })}
                      </div>
                      {selectedProfile.numeric ? (
                        <div className="-mt-2 flex justify-between px-1 font-mono text-[10px] text-muted-foreground/80">
                          {[0, 1 / 3, 2 / 3, 1].map((t) => {
                            const { min, max } = selectedProfile.numeric!;
                            return <span key={t}>{formatNumber(min + (max - min) * t)}</span>;
                          })}
                        </div>
                      ) : (
                        <div className="-mt-2 flex justify-between gap-2 px-1 font-mono text-[10px] text-muted-foreground/80">
                          {selectedProfile.categorical!.topValues.slice(0, 4).map((v) => (
                            <span key={String(v.value)} className="truncate">
                              {String(v.value)}
                            </span>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  <div className="grid grid-cols-3 gap-2">
                    {selectedProfile.numeric ? (
                      <>
                        <StatBox label="min" value={formatNumber(selectedProfile.numeric.min)} />
                        <StatBox label="median" value={formatNumber(selectedProfile.numeric.median)} />
                        <StatBox label="max" value={formatNumber(selectedProfile.numeric.max)} />
                        <StatBox label="mean" value={formatNumber(selectedProfile.numeric.mean)} />
                        <StatBox label={stdevBasis === "sample" ? "std (sample)" : "std"} value={sampleOrPopulationStd === null ? "n/a" : formatNumber(sampleOrPopulationStd)} />
                        <StatBox label="unique" value={selectedProfile.distinct.toLocaleString()} />
                        <StatBox label="nulls" value={selectedProfile.missing.toLocaleString()} />
                        <StdevBasisToggle className="col-span-3" />
                      </>
                    ) : (
                      <>
                        <StatBox label="count" value={selectedProfile.count.toLocaleString()} />
                        <StatBox label="unique" value={selectedProfile.distinct.toLocaleString()} />
                        <StatBox label="nulls" value={selectedProfile.missing.toLocaleString()} />
                      </>
                    )}
                  </div>

                  {selectedIssues.map((issue) => {
                    const copy = issueCopy(issue);
                    const canViewRows = issue.kind !== "constant-column";
                    return (
                      <Callout
                        key={issue.kind}
                        tone="warn"
                        actions={
                          <>
                            {canViewRows && (
                              <HubButton variant="outline" size="sm" onClick={() => openRows(issue, selectedProfile)}>
                                View rows
                              </HubButton>
                            )}
                            <HubButton variant="solid" size="sm" onClick={() => onOpenTransform(dataset.id, seedStepsForIssue(issue, selectedProfile))}>
                              {issue.kind === "outliers-iqr" ? "Review removal in Transform" : "Fix in Transform"}
                            </HubButton>
                          </>
                        }
                      >
                        <span className="font-semibold">{copy.headline}</span>: {copy.detail}
                      </Callout>
                    );
                  })}

                  {selectedProfile.numeric && selectedProfile.distinct === 1 && selectedProfile.missing === 0 && selectedProfile.count > 1 && (
                    <>
                      <Callout
                        tone="accent"
                        actions={
                          <HubButton variant="outline" size="sm" onClick={() => setConvertColumn(selectedProfile.header)}>
                            Convert to measure…
                          </HubButton>
                        }
                      >
                        <span className="font-semibold">Same number on every row</span>: a total or a rate saved as a column is a measure. A measure follows the rows in view.
                      </Callout>
                      <ConvertToMeasureDialog
                        datasetId={dataset.id}
                        column={selectedProfile.header}
                        value={selectedProfile.numeric.min}
                        columns={(profiles ?? []).map((p) => p.header)}
                        open={convertColumn === selectedProfile.header}
                        onOpenChange={(open) => !open && setConvertColumn(null)}
                      />
                    </>
                  )}

                  {selectedProfile.numeric && selectedCorrelations.length > 0 && (
                    <>
                      <SectionLabel className="mt-1.5">Correlated columns</SectionLabel>
                      <div className="flex flex-col gap-1.5">
                        {selectedCorrelations.map(({ other, r }) => (
                          <div key={other} className="flex items-center gap-2.5">
                            <span className="w-32 shrink-0 truncate font-mono text-[11px]">{other}</span>
                            <div className="relative h-1.5 flex-1 rounded-full bg-foreground/[0.07]">
                              <div
                                className={cn("absolute top-0 h-1.5 rounded-full", r >= 0 ? "bg-primary/75" : "bg-hub-warn/75")}
                                style={{ left: r >= 0 ? "50%" : `${50 - Math.abs(r) * 50}%`, width: `${Math.abs(r) * 50}%` }}
                              />
                              <div className="absolute left-1/2 top-[-2px] h-2.5 w-px bg-border" />
                            </div>
                            <span className={cn("w-12 shrink-0 text-right font-mono text-[11px]", Math.abs(r) >= 0.7 && "font-semibold text-foreground")}>
                              {r >= 0 ? "+" : ""}
                              {r.toFixed(2)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </>
                  )}

                  <DatasetFieldsPanel
                    datasetId={dataset.id}
                    columns={(profiles ?? []).map((p) => ({ name: p.header, kind: p.kind, ...(p.numeric ? { min: p.numeric.min, max: p.numeric.max } : {}) }))}
                    rows={fieldRows}
                  />

                  {sortedHistory.length > 0 && (
                    <>
                      <SectionLabel className="mt-1.5">Versions</SectionLabel>
                      <div className="flex flex-col gap-1.5">
                        {sortedHistory.slice(0, 4).map((v) => {
                          const current = v.id === version.id;
                          return (
                            <button
                              key={v.id}
                              type="button"
                              onClick={() => setActiveTab("versions")}
                              className={cn(
                                "flex items-center gap-2.5 rounded-[9px] border px-3 py-2 text-left transition-colors",
                                current ? "border-primary/50 bg-primary/[0.07]" : "border-border hover:bg-foreground/[0.03]",
                              )}
                            >
                              <span className={cn("h-[7px] w-[7px] shrink-0 rounded-full", current ? "bg-primary" : "border border-muted-foreground/50")} />
                              <span className={cn("font-mono text-[11.5px]", current ? "font-semibold" : "text-foreground/70")}>v{v.versionNumber}</span>
                              <span className={cn("truncate text-xs", current ? "text-foreground/90" : "text-muted-foreground")}>
                                {v.label ?? (v.recipeRef ? "transform recipe" : v.createdBy === "import" ? "original upload" : v.createdBy)}
                              </span>
                              <Spacer />
                              <span className="font-mono text-[10.5px] text-muted-foreground">{formatShortDate(v.createdAt)}</span>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}

      <Dialog open={!!rowsView} onOpenChange={(open) => !open && setRowsView(null)}>
        <DialogContent className="flex h-[72vh] max-w-5xl flex-col gap-3">
          <DialogHeader>
            <DialogTitle className="font-display text-base">{rowsView?.title}</DialogTitle>
          </DialogHeader>
          {!shownRows ? (
            <LoadingMessage>Querying rows…</LoadingMessage>
          ) : shownRows.error ? (
            <CenterMessage className="text-hub-danger">{shownRows.error}</CenterMessage>
          ) : (
            <div className="min-h-0 flex-1 overflow-hidden rounded-lg border border-border">{rowsSource && <DataGrid source={rowsSource} />}</div>
          )}
          <span className="font-mono text-[11px] text-muted-foreground">
            up to {VIEW_ROWS_LIMIT} matching rows{shownRows?.df ? ` · ${shownRows.df.rowCount.toLocaleString()} shown` : ""}
          </span>
        </DialogContent>
      </Dialog>
    </HubScreen>
  );
}
