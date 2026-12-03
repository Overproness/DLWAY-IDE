// Variables to a table: the run's parameters and variables as one row of a table (a column for each), so a value worked out in the run can be saved with the data, joined to it, or reported. Which ones is chosen;
// with none chosen, all of them. The table is an ordinary dataset.
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { ColumnType, DataFrame } from "@/lib/ml/preprocessing/types";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { resolveOutputDataset } from "../assets/outputDataset";
import { variablesToTableAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ParameterValue, ValidateResult } from "../types";

export interface VariablesToTableConfig {
  projectId: string;
  /** The parameters and variables to put in the row; all of them when none are named. */
  names?: string[];
  output?: DatasetOutputPolicy;
}

const typeOf = (v: ParameterValue): ColumnType => (typeof v === "number" ? (Number.isInteger(v) ? "int64" : "float64") : typeof v === "boolean" ? "boolean" : "string");

export const variablesToTableAdapter: OperationAdapter<VariablesToTableConfig> = {
  operationId: "pipeline.variablesToTable",
  operationVersion: 1,
  owningModule: "pipelines",
  inputPorts: [{ name: "after", kind: "Any", required: false }],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: { cancellation: false, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: VariablesToTableConfig): Promise<ValidateResult> {
    const parsed = variablesToTableAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<VariablesToTableConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const all: Record<string, ParameterValue> = { ...(ctx.parameters as Record<string, ParameterValue> | undefined), ...ctx.variables };
    const names = config.names && config.names.length > 0 ? config.names : Object.keys(all);
    if (names.length === 0) return fail("There are no parameters or variables to put in a table.");
    const missing = names.filter((n) => !(n in all));
    if (missing.length > 0) return fail(`No value for ${missing.map((n) => `"${n}"`).join(", ")}: no parameter has that name and no earlier step has set a variable with it.`);
    const df: DataFrame = { rowCount: 1, columns: names.map((name) => ({ name, type: typeOf(all[name]), values: [all[name]] })) };

    let datasetId: string;
    try {
      datasetId = (await resolveOutputDataset({ projectId: config.projectId, definitionId: ctx.definitionId, nodeId: ctx.nodeId, policy: config.output, origin: "transform", defaultName: "Run variables", inputDatasetIds: [] })).datasetId;
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    const version = await publishDataFrameAsVersion({
      projectId: config.projectId,
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      engine: ctx.runtimeServices?.engine as EngineHandle | undefined,
      datasetId,
      df,
      createdBy: "transform",
      label: `${names.length} value${names.length === 1 ? "" : "s"} of the run`,
    });
    const output: ArtifactReference = { kind: "Dataset", projectId: config.projectId, assetId: datasetId, versionId: version.id, producedByOperationId: "pipeline.variablesToTable", completeness: "full", label: `1 row · ${names.length} column${names.length === 1 ? "" : "s"}` };
    const note = `Put ${names.length} value${names.length === 1 ? "" : "s"} in a one-row table.`;
    return { ok: true, outputs: { output }, diagnostics: [note], note };
  },
};
