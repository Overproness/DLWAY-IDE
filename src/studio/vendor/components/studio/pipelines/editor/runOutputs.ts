// What a finished node produced, in words and numbers, read back from the project's assets — the
// run details show these instead of raw artifact ids.

import { getAsset } from "@/lib/project-store";
import type { ClassificationMetrics, RegressionMetrics } from "@/lib/ml/metrics";
import type { ConditionResult } from "@/lib/ml/qualityGate";
import { describePackage } from "@/lib/ml/deploymentPackages";
import { describeBundle, type ExportBundleFile } from "@/lib/ml/exportBundles";
import type { CheckResult } from "@/lib/pipelines/data/validateRules";
import type { StoredResultsSummary } from "@/lib/pipelines/adapters/refreshDashboardAdapter";
import type { ArtifactReference } from "@/lib/pipelines/types";

export type OutputView =
  | { type: "dataset"; title: string; detail: string; datasetId?: string }
  | { type: "model"; title: string; detail: string; assetId?: string }
  | { type: "decision"; title: string; approved: boolean; summary: string; results: ConditionResult[] }
  | { type: "package"; title: string; detail: string }
  | { type: "files"; title: string; detail: string; note?: string; files: ExportBundleFile[] }
  | { type: "validation"; title: string; passed: boolean; summary: string; checks: CheckResult[] }
  | { type: "report"; title: string; detail: string; note?: string; layoutChanged: boolean; results?: StoredResultsSummary }
  | { type: "metrics"; title: string; metrics: ClassificationMetrics | RegressionMetrics; partition?: string; excluded?: number }
  | { type: "other"; title: string; detail: string };

interface EpochSummary {
  loss?: number;
  accuracy?: number;
}

export function describeOutput(projectId: string, ref: ArtifactReference): OutputView {
  const asset = ref.assetId ? getAsset(ref.assetId, projectId) : null;
  const title = asset?.name ?? ref.assetId ?? ref.kind;

  if (ref.kind === "Dataset" || ref.kind === "DatasetPartitions" || ref.kind === "PredictionDataset") {
    const versionNumber = ref.versionId ? getAsset(ref.versionId, projectId)?.metadata?.versionNumber : undefined;
    const kind = ref.kind === "DatasetPartitions" ? "train / val / test partitions" : ref.kind === "PredictionDataset" ? "predictions" : "dataset";
    return { type: "dataset", title, detail: `${typeof versionNumber === "number" ? `v${versionNumber} · ` : ""}${kind}`, datasetId: ref.assetId };
  }

  if (ref.kind === "ModelArtifact") {
    const metadata = asset?.metadata ?? {};
    const final = metadata.metrics as EpochSummary | undefined;
    const parts: string[] = [];
    if (typeof metadata.epochs === "number") parts.push(`${metadata.epochs} epoch${metadata.epochs === 1 ? "" : "s"}`);
    if (typeof final?.loss === "number") parts.push(`loss ${final.loss.toFixed(4)}`);
    if (typeof final?.accuracy === "number") parts.push(`acc ${(final.accuracy * 100).toFixed(1)}%`);
    if (typeof metadata.targetColumn === "string") parts.push(`predicts ${metadata.targetColumn}`);
    return { type: "model", title, detail: parts.join(" · ") || "stored in this browser", assetId: ref.assetId };
  }

  if (ref.kind === "ValidationReport" && asset) {
    const m = asset.metadata ?? {};
    return { type: "validation", title, passed: m.passed === true, summary: typeof m.summary === "string" ? m.summary : "", checks: Array.isArray(m.checks) ? (m.checks as CheckResult[]) : [] };
  }

  if (ref.kind === "ReportSnapshot" && asset) {
    const m = asset.metadata ?? {};
    const binding = (m.bindings as { datasetName?: string; versionNumber?: number; rows?: number }[] | undefined)?.[0];
    const fields = (m.fieldCheck as { checked?: number } | undefined)?.checked ?? 0;
    const parts = [binding?.datasetName ? `${binding.datasetName}${binding.versionNumber ? ` v${binding.versionNumber}` : ""}` : "dataset", typeof binding?.rows === "number" ? `${binding.rows.toLocaleString()} rows` : "", `${fields} field${fields === 1 ? "" : "s"} checked across ${m.widgetCount ?? 0} widget${m.widgetCount === 1 ? "" : "s"}`];
    const results = m.computedResults as StoredResultsSummary | undefined;
    return { type: "report", title, detail: parts.filter(Boolean).join(" · "), note: typeof m.note === "string" ? m.note : undefined, layoutChanged: m.layoutChangedDuringRun === true, results: results && typeof results === "object" ? results : undefined };
  }

  if (ref.kind === "FileSet" && asset) {
    const bundle = describeBundle(asset);
    if (bundle) return { type: "files", title, detail: `${bundle.files.length} files · ${formatBytes(bundle.totalBytes)}`, note: bundle.note, files: bundle.files };
  }

  if (ref.kind === "DeploymentPackage" && asset) {
    const pkg = describePackage(asset);
    if (pkg) {
      const targetNames: Record<string, string> = { browserDemo: "browser demo", modelFile: "model file" };
      const parts = [pkg.targets.map((target) => targetNames[target] ?? target).join(" + "), formatBytes(pkg.totalBytes), `smoke check ${pkg.smokeCheck?.status ?? "not run"}`];
      if (pkg.gateSummary) parts.push("gate approved");
      return { type: "package", title, detail: parts.filter(Boolean).join(" · ") };
    }
  }

  if (ref.kind === "Decision" && asset) {
    const metadata = asset.metadata ?? {};
    return {
      type: "decision",
      title,
      approved: metadata.approved === true,
      summary: typeof metadata.summary === "string" ? metadata.summary : "",
      results: Array.isArray(metadata.results) ? (metadata.results as ConditionResult[]) : [],
    };
  }

  if (ref.kind === "MetricSet") {
    const metadata = asset?.metadata ?? {};
    const metrics = metadata.metrics as ClassificationMetrics | RegressionMetrics | undefined;
    if (metrics) {
      const rows = metadata.rows as { excludedMissingTarget?: number; excludedUnknownLabel?: number } | undefined;
      return {
        type: "metrics",
        title,
        metrics,
        partition: typeof metadata.partition === "string" ? metadata.partition : undefined,
        excluded: (rows?.excludedMissingTarget ?? 0) + (rows?.excludedUnknownLabel ?? 0),
      };
    }
  }

  return { type: "other", title, detail: ref.label ?? ref.kind };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatPercent(value: number | null): string {
  return value === null ? "-" : `${(value * 100).toFixed(1)}%`;
}

export function formatNumber(value: number | null | undefined, digits = 4): string {
  return value === null || value === undefined || Number.isNaN(value) ? "-" : value.toFixed(digits);
}

/** Wall-clock duration of a node, e.g. "2.4 s" — empty until it has both a start and an end. */
export function formatDuration(startedAt: number | undefined, endedAt: number | undefined): string {
  if (!startedAt || !endedAt || endedAt < startedAt) return "";
  const ms = endedAt - startedAt;
  return ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}
