// Checks a dataset and its split for what makes results look better than they are (M8): copies of training rows in the test rows, a feature that is the answer, a group on both
// sides, a time order not kept. The same scan the Data Hub's Health tab and the Model Builder's Train dialog run (lib/dataHub/integrity). A blocking finding stops the run, so
// nothing trains on it, unless the step is set to warn. The data passes through unchanged (partitions stay partitions), so the step can sit before or after a Split.

import { getAsset } from "@/lib/project-store";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { integrityInputForVersion, keepScan, runScan, scanKey, DEEP_ROW_LIMIT, IN_PAGE_ROW_LIMIT, type StoredScan } from "@/lib/dataHub/integrity/versionScan";
import type { IntegrityFinding, IntegrityReport } from "@/lib/dataHub/integrity/types";
import { upsertStepAsset } from "../assets/commitProvenance";
import { frameToRecords, loadVersionFrame } from "../assets/loadVersionFrame";
import { scanLargeVersion } from "@/lib/dataHub/integrity/largeVersion";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { getDatasetRow } from "../assets/outputDataset";
import { checkIntegrityAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface CheckIntegrityAdapterConfig {
  projectId: string;
  /** The column the model will predict; left out, the one the Schema Editor marks as the target. */
  targetColumn?: string;
  /** What a blocking finding does: stop the pipeline here, or let it finish with a warning. */
  onViolation: "fail" | "warn";
  /** Look for near copies and shift between the parts as well. Left out: when the table is small enough for it to be quick. */
  deep?: boolean;
}

const SEVERITY = { blocking: "error", warning: "warn", info: "info" } as const;

/** One finding as a line of the validation report. */
const asCheck = (finding: IntegrityFinding) => ({
  name: finding.title,
  kind: finding.check,
  severity: SEVERITY[finding.severity],
  passed: finding.severity === "info",
  violations: finding.measure.affectedRows,
  detail: finding.why,
});

function checksOf(report: IntegrityReport) {
  if (report.findings.length > 0) return report.findings.map(asCheck);
  return [{ name: "Nothing found", kind: "integrity", severity: "info" as const, passed: true, violations: 0, detail: `${report.checked.length} checks ran on ${report.context.rows.toLocaleString()} rows.` }];
}

export const checkIntegrityAdapter: OperationAdapter<CheckIntegrityAdapterConfig> = {
  operationId: "data.checkIntegrity",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [{ name: "data", kind: "Dataset", required: true }],
  outputPorts: [
    { name: "data", kind: "Any", required: true },
    { name: "report", kind: "ValidationReport", required: true },
  ],
  passThrough: ["data"],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: { cancellation: false, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: CheckIntegrityAdapterConfig): Promise<ValidateResult> {
    const parsed = checkIntegrityAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<CheckIntegrityAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("checkIntegrityAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    const ref = ctx.inputs.data;
    const row = ref?.assetId ? await getDatasetRow(config.projectId, ref.assetId) : undefined;
    const target = config.targetColumn?.trim();
    // A table too large for the page is checked where it is, by DuckDB, instead of being read in (integrity/largeVersion.ts).
    const pinned = ref?.assetId && ref.versionId ? await resolveDatasetVersion(config.projectId, ref.assetId, { policy: "pinned", versionId: ref.versionId }) : null;
    let version: { id: string };
    let scan: StoredScan;
    if (pinned?.ok && (pinned.version.stats?.rowCount ?? 0) > IN_PAGE_ROW_LIMIT) {
      version = pinned.version;
      ctx.onProgress?.(null, `Checking ${(pinned.version.stats?.rowCount ?? 0).toLocaleString()} rows…`);
      try {
        scan = await scanLargeVersion(config.projectId, pinned.version, row?.mlSchema, config.deep === true, engine, target || undefined);
      } catch (error) {
        return fail(`The data could not be checked: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (target && !scan.rows?.headers.includes(target)) return fail(`The target column "${target}" isn't in the data.`);
    } else {
      const loaded = await loadVersionFrame({ projectId: config.projectId, ref, engine, tableName: `pipe-integrity-${ctx.runId}-${ctx.nodeId}`, label: 'The "data" input' });
      if (!loaded.ok) return fail(loaded.message);
      const { df } = loaded;
      version = loaded.version;
      if (df.rowCount > IN_PAGE_ROW_LIMIT) return fail(`The data has ${df.rowCount.toLocaleString()} rows, but its version does not say so. Open it in the Data Hub and check it there.`);
      const headers = df.columns.map((c) => c.name);
      const input = integrityInputForVersion(headers, frameToRecords(df), row?.mlSchema);
      if (target) {
        if (!headers.includes(target)) return fail(`The target column "${target}" isn't in the data.`);
        input.target = target;
      }
      const deep = config.deep ?? df.rowCount <= DEEP_ROW_LIMIT;
      ctx.onProgress?.(null, `Checking ${df.rowCount.toLocaleString()} rows…`);
      try {
        scan = { key: await scanKey(version.id, input, deep), report: await runScan(input, deep), at: Date.now() };
      } catch (error) {
        return fail(`The data could not be checked: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const report: IntegrityReport = scan.report;
    // Kept where the Data Hub's Health tab looks, so the same finding can be opened there with its rows and fixes.
    try {
      await keepScan(config.projectId, version.id, scan);
    } catch {
      ctx.onLog?.("warn", "The scan could not be kept for the Data Hub's Health tab; the report here is complete.");
    }

    const blocking = report.findings.filter((f) => f.severity === "blocking");
    const warnings = report.findings.filter((f) => f.severity === "warning");
    const summary = `${report.headline} Score ${report.score} of 100.${report.context.target ? "" : " No target column is set, so the checks about the target did not run."}`;
    const kept = upsertStepAsset(
      {
        type: "validationReport",
        name: `Data check: ${getAsset(ctx.inputs.data.assetId ?? "", config.projectId)?.name ?? row?.name ?? "dataset"}, ${report.score}`,
        status: "ready",
        module: "dataHub",
        inputs: [version.id].filter((id) => !!getAsset(id, config.projectId)),
        metadata: {
          source: "pipeline",
          check: "integrity",
          pipelineRunId: ctx.runId,
          nodeId: ctx.nodeId,
          passed: blocking.length === 0,
          onViolation: config.onViolation,
          summary,
          score: report.score,
          band: report.band,
          splitSource: report.context.splitSource,
          rows: report.context.rows,
          checks: checksOf(report),
          warnings: warnings.length,
          dataVersionId: version.id,
          validatedAt: Date.now(),
        },
      },
      config.projectId,
      { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      { keepOnFailure: true },
    );
    if (!kept) return fail("The report could not be recorded in the project.");

    const reportRef: ArtifactReference = { kind: "ValidationReport", projectId: config.projectId, assetId: kept.id, producedByOperationId: "data.checkIntegrity", completeness: "full", label: `Score ${report.score}` };
    const outputs: Record<string, ArtifactReference> = { data: ctx.inputs.data, report: reportRef };
    const found = (list: IntegrityFinding[]) => list.slice(0, 3).map((f) => f.title).join("; ");
    if (blocking.length > 0 && config.onViolation === "fail") {
      return { ok: false, outputs: {}, diagnostics: [summary], reason: `The data check found ${blocking.length} blocking problem${blocking.length === 1 ? "" : "s"}: ${found(blocking)}. Open the dataset's Health tab in Data Hub to see the rows and fix them.` };
    }
    const cautions = [...(blocking.length > 0 ? [`Blocking: ${found(blocking)}`] : []), ...(warnings.length > 0 ? [`Warnings: ${found(warnings)}`] : [])];
    return { ok: true, outputs, diagnostics: [summary], ...(cautions.length > 0 ? { warnings: cautions } : {}) };
  },
};
