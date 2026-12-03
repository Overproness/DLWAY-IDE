// Checks a dataset against rules and records a validation report. The dataset's own saved constraints
// (Schema Editor: range, unique, not-null) can be enforced, plus required columns, a minimum row
// count and extra rules written on the step. A broken rule either fails the step — so nothing
// downstream runs on data that broke it — or, when set to warn, lets the run finish "with warnings".
// The dataset passes through unchanged, so the step can sit in the middle of a chain.

import { getAsset, getProjectAssets } from "@/lib/project-store";
import { upsertStepAsset } from "../assets/commitProvenance";
import type { Constraint, Severity } from "@/lib/dataHub/schema/constraints";
import type { DataHubCell } from "@/lib/dataHub/types";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { getDatasetRow } from "../assets/outputDataset";
import { evaluateRules, routeRows, summarizeOutcome, type RuleSet } from "../data/validateRules";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { resolveOutputDataset } from "../assets/outputDataset";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { validateDatasetAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface ValidateDatasetAdapterConfig {
  projectId: string;
  /** Enforce the constraints saved on the dataset in the Schema Editor. */
  useDatasetConstraints: boolean;
  requiredColumns: string[];
  minRows?: number;
  /** Extra rules written on this step. */
  extraConstraints: Constraint[];
  /** What a broken rule does: stop the pipeline here, or let it finish with a warning. */
  onViolation: "fail" | "warn";
  requiredSeverity?: Severity;
  minRowsSeverity?: Severity;
  freshness?: { column: string; maxAgeDays: number; asOf?: string; severity?: Severity };
  volume?: { tolerance: number; lookback: number; minHistory?: number; severity?: Severity };
  /** Rows that break a row-level rule go to a dataset of their own; the rest go on. Table-level rules still stop the run. */
  quarantine?: { includeWarnings?: boolean };
  /** Keep the result of every rule of every run in a table of its own (one row per rule per run), a run that fails included: the data quality over time. */
  history?: boolean;
}

/** The results of every rule of every run of this step as a table, oldest run first: the reports the step left behind, one row for each check of each. */
export function ruleHistoryFrame(projectId: string, nodeId: string): DataFrame {
  const reports = getProjectAssets(projectId)
    .filter((a) => a.type === "validationReport" && a.metadata?.nodeId === nodeId && Array.isArray(a.metadata?.checks))
    .sort((a, b) => Number(a.metadata?.validatedAt ?? 0) - Number(b.metadata?.validatedAt ?? 0));
  const rows = reports.flatMap((report) =>
    (report.metadata.checks as { name: string; kind: string; column?: string; severity: string; passed: boolean; violations: number; detail: string }[]).map((c) => ({
      run_id: String(report.metadata.pipelineRunId ?? ""),
      validated_at: Number(report.metadata.validatedAt ?? 0),
      rule: c.name,
      kind: c.kind,
      column: c.column ?? null,
      severity: c.severity,
      status: c.passed ? "passed" : "failed",
      violations: c.violations,
      rows_checked: Number(report.metadata.rows ?? 0),
      data_version: String(report.metadata.dataVersionId ?? ""),
      detail: c.detail,
    })),
  );
  const column = (name: string, type: "string" | "int64" | "datetime"): DataFrame["columns"][number] => ({ name, type, values: rows.map((r) => (r as Record<string, string | number | null>)[name]) });
  return {
    rowCount: rows.length,
    columns: [column("run_id", "string"), column("validated_at", "datetime"), column("rule", "string"), column("kind", "string"), column("column", "string"), column("severity", "string"), column("status", "string"), column("violations", "int64"), column("rows_checked", "int64"), column("data_version", "string"), column("detail", "string")],
  };
}

export const validateDatasetAdapter: OperationAdapter<ValidateDatasetAdapterConfig> = {
  operationId: "data.validateDataset",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [{ name: "data", kind: "Dataset", required: true }],
  outputPorts: [
    { name: "data", kind: "Dataset", required: true },
    { name: "report", kind: "ValidationReport", required: true },
    { name: "quarantine", kind: "Dataset", required: false },
    { name: "history", kind: "Dataset", required: false },
  ],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    deterministicCaching: true,
    fitApplyModes: false,
  },

  async validate(config: ValidateDatasetAdapterConfig): Promise<ValidateResult> {
    const parsed = validateDatasetAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const c = parsed.data;
    if (!c.useDatasetConstraints && c.requiredColumns.length === 0 && c.minRows === undefined && c.extraConstraints.length === 0 && !c.freshness && !c.volume) {
      return { ok: false, issues: [{ severity: "error", message: "This step has nothing to check, turn on the dataset's constraints or add a rule." }] };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<ValidateDatasetAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("validateDatasetAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    const loaded = await loadVersionFrame({
      projectId: config.projectId,
      ref: ctx.inputs.data,
      engine,
      tableName: `pipe-validate-${ctx.runId}-${ctx.nodeId}`,
      label: 'The "data" input',
    });
    if (!loaded.ok) return fail(loaded.message);
    const { df, version } = loaded;
    if (df.rowCount > ML_MAX_ROWS) return fail(`The data has ${df.rowCount.toLocaleString()} rows; validating it in the browser is limited to ${ML_MAX_ROWS.toLocaleString()}.`);

    const saved = config.useDatasetConstraints ? ((await getDatasetRow(config.projectId, ctx.inputs.data.assetId!))?.constraints?.list ?? []) : [];
    const headers = df.columns.map((c) => c.name);
    const rows: DataHubCell[][] = Array.from({ length: df.rowCount }, (_, r) => df.columns.map((c) => c.values[r] as DataHubCell));
    // The row counts of this step's earlier runs, for the volume rule: the reports it left behind, most recent last, not counting this run's own.
    const previous = config.volume
      ? getProjectAssets(config.projectId)
          .filter((a) => a.type === "validationReport" && a.metadata?.nodeId === ctx.nodeId && a.metadata?.pipelineRunId !== ctx.runId && typeof a.metadata?.rows === "number")
          .sort((a, b) => Number(a.metadata?.validatedAt ?? 0) - Number(b.metadata?.validatedAt ?? 0))
          .slice(-config.volume.lookback)
          .map((a) => Number(a.metadata?.rows))
      : [];
    const ruleSet: RuleSet = {
      requiredColumns: config.requiredColumns,
      minRows: config.minRows,
      constraints: [...saved, ...config.extraConstraints],
      requiredSeverity: config.requiredSeverity,
      minRowsSeverity: config.minRowsSeverity,
      freshness: config.freshness,
      volume: config.volume ? { previous, tolerance: config.volume.tolerance, minHistory: config.volume.minHistory, severity: config.volume.severity } : undefined,
    };
    const outcome = evaluateRules(headers, rows, ruleSet);
    if (outcome.checks.length === 0) return fail("There is nothing to check: the dataset has no saved constraints and this step adds no rules.");

    // Quarantine: the rows that break a row-level rule are put aside, so those rules no longer stop the run.
    const rowLevelKinds = new Set(["range", "unique", "not-null", "in-list", "length"]);
    const routed = config.quarantine ? routeRows(headers, rows, ruleSet, { severities: config.quarantine.includeWarnings ? ["error", "warn"] : ["error"] }) : null;
    const blocking = routed ? outcome.failed.filter((c) => !rowLevelKinds.has(c.kind)) : outcome.failed;
    let goingOn: DataFrame = df;
    let quarantineRef: ArtifactReference | undefined;
    let dataRef: ArtifactReference = ctx.inputs.data;
    if (routed && routed.quarantined.length > 0 && blocking.length === 0) {
      const take = (rowsToTake: number[]): DataFrame => ({ rowCount: rowsToTake.length, columns: df.columns.map((c) => ({ ...c, values: rowsToTake.map((r) => c.values[r]) })) });
      goingOn = take(routed.passing);
      const aside = take(routed.quarantined.map((q) => q.row));
      aside.columns.push({ name: "_failed_rules", type: "string", values: routed.quarantined.map((q) => q.broke.join("; ")) });
      try {
        const inputName = (await getDatasetRow(config.projectId, ctx.inputs.data.assetId!))?.name ?? "dataset";
        const publish = async (frame: DataFrame, suffix: string, nodeKey: string) => {
          const output = await resolveOutputDataset({ projectId: config.projectId, definitionId: ctx.definitionId, nodeId: nodeKey, origin: "preprocessing_output", defaultName: `${inputName} (${suffix})`, inputDatasetIds: [ctx.inputs.data.assetId!], inheritMlSchemaFrom: ctx.inputs.data.assetId });
          const published = await publishDataFrameAsVersion({ projectId: config.projectId, commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId }, engine, datasetId: output.datasetId, df: frame, createdBy: "prepflow", label: suffix === "quarantine" ? `${frame.rowCount} rows put aside` : `${frame.rowCount} rows that kept the rules`, inputVersionIds: [version.id] });
          return { kind: "Dataset", projectId: config.projectId, assetId: output.datasetId, versionId: published.id, producedByOperationId: "data.validateDataset", completeness: "full" } satisfies ArtifactReference;
        };
        dataRef = await publish(goingOn, "validated", ctx.nodeId);
        quarantineRef = await publish(aside, "quarantine", `${ctx.nodeId}#quarantine`);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    }

    const summary = summarizeOutcome(outcome);
    const report = upsertStepAsset(
      {
        type: "validationReport",
        name: `Validation: ${getAsset(ctx.inputs.data.assetId ?? "", config.projectId)?.name ?? "dataset"} ${outcome.passed ? "passed" : "failed"}`,
        status: "ready",
        module: "dataHub",
        inputs: [version.id].filter((id) => !!getAsset(id, config.projectId)),
        metadata: {
          source: "pipeline",
          pipelineRunId: ctx.runId,
          nodeId: ctx.nodeId,
          passed: blocking.length === 0,
          onViolation: config.onViolation,
          summary,
          rows: outcome.rows,
          checks: outcome.checks,
          warnings: outcome.warnings.length,
          flagged: outcome.notes.length,
          quarantinedRows: routed?.quarantined.length ?? 0,
          dataVersionId: version.id,
          validatedAt: Date.now(),
        },
      },
      config.projectId,
      { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId }, { keepOnFailure: true },
    );
    if (!report) return fail("The validation report could not be recorded in the project.");

    const reportRef: ArtifactReference = {
      kind: "ValidationReport",
      projectId: config.projectId,
      assetId: report.id,
      producedByOperationId: "data.validateDataset",
      completeness: "full",
      label: outcome.passed ? "Passed" : `${outcome.failed.length} check${outcome.failed.length === 1 ? "" : "s"} failed`,
    };
    // The table of rule results over the runs: written for a run that fails too, since that is the one it is kept for.
    let historyRef: ArtifactReference | undefined;
    if (config.history) {
      try {
        const inputName = (await getDatasetRow(config.projectId, ctx.inputs.data.assetId!))?.name ?? "dataset";
        const output = await resolveOutputDataset({ projectId: config.projectId, definitionId: ctx.definitionId, nodeId: `${ctx.nodeId}#history`, origin: "preprocessing_output", defaultName: `${inputName} (rule results)`, inputDatasetIds: [ctx.inputs.data.assetId!] });
        const frame = ruleHistoryFrame(config.projectId, ctx.nodeId);
        const published = await publishDataFrameAsVersion({ projectId: config.projectId, commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId }, engine, datasetId: output.datasetId, df: frame, createdBy: "prepflow", label: `${frame.rowCount} rule results`, inputVersionIds: [version.id] });
        historyRef = { kind: "Dataset", projectId: config.projectId, assetId: output.datasetId, versionId: published.id, producedByOperationId: "data.validateDataset", completeness: "full" };
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    }
    const outputs: Record<string, ArtifactReference> = { data: dataRef, report: reportRef, ...(quarantineRef ? { quarantine: quarantineRef } : {}), ...(historyRef ? { history: historyRef } : {}) };

    if (blocking.length > 0 && config.onViolation === "fail") {
      // The report is kept as evidence, but the step fails so nothing downstream runs on this data.
      return { ok: false, outputs: {}, diagnostics: [summary], reason: `Validation failed: ${summary}` };
    }
    const quarantineNote = routed && routed.quarantined.length > 0 ? `${routed.quarantined.length} row${routed.quarantined.length === 1 ? "" : "s"} put aside in the quarantine dataset.` : null;
    const needsNote = blocking.length > 0 || outcome.warnings.length > 0 || outcome.notes.length > 0 || quarantineNote !== null;
    return { ok: true, outputs, diagnostics: [summary, ...(quarantineNote ? [quarantineNote] : [])], warnings: needsNote && (blocking.length > 0 || outcome.warnings.length > 0 || quarantineNote) ? [quarantineNote ?? summary] : undefined };
  },
};
