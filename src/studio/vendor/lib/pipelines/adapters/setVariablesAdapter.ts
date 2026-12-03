// Set variables: a step that works out values the later steps use. They come from one row of the table wired into it (the date of the latest file, the region to report on) and from formulas over the parameters,
// the variables set before and that row (CONCAT("sales_", [region]), UPPER([region]), [limit] * 2). Any step setting that a parameter could fill can take a variable instead (lib/pipelines/variables.ts), and
// the step passes the table it was given straight on, so it can sit anywhere along the wires. Nothing is written.
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { parseExpression } from "@/lib/formula/engine";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { setVariablesAdapterConfigSchema } from "../schemas";
import { describeVariables, evaluateAssignments, SET_VARIABLES_OPERATION, type SetVariablesConfig } from "../variables";
import type { ExecuteContext, ExecuteResult, OperationAdapter, ParameterValue, ValidateContext, ValidateResult } from "../types";

/** A cell of a table as a value a variable can hold. */
function asVariable(value: unknown): ParameterValue | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}

export const setVariablesAdapter: OperationAdapter<SetVariablesConfig> = {
  operationId: SET_VARIABLES_OPERATION,
  operationVersion: 1,
  owningModule: "pipelines",
  inputPorts: [{ name: "data", kind: "Any", required: false }],
  outputPorts: [{ name: "data", kind: "Any", required: false }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "read-only",
  usesEngine: (config) => ((config as SetVariablesConfig | undefined)?.fromRow?.columns?.length ?? 0) > 0,
  // what comes in goes on; with nothing wired in there is nothing to hand on
  control: { role: "optional", passThrough: ["data"] },
  capabilities: { cancellation: false, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: SetVariablesConfig, context?: ValidateContext): Promise<ValidateResult> {
    const parsed = setVariablesAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    const issues: ValidateResult["issues"] = [];
    if ((config.fromRow?.columns?.length ?? 0) > 0 && context && !context.connectedInputPorts.includes("data")) {
      issues.push({ severity: "error", message: "Variables are taken from a row of a table; connect the table to this step's input.", portName: "data" });
    }
    for (const assignment of config.assignments ?? []) {
      try {
        parseExpression(assignment.expression);
      } catch (err) {
        issues.push({ severity: "error", message: `${assignment.name}: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
    const names = [...(config.fromRow?.columns ?? []).map((c) => c.variable), ...(config.assignments ?? []).map((a) => a.name)];
    if (new Set(names).size !== names.length) issues.push({ severity: "error", message: "Two variables of this step have the same name." });
    return { ok: issues.length === 0, issues };
  },

  async execute(ctx: ExecuteContext<SetVariablesConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const scope: Record<string, unknown> = { ...ctx.parameters, ...ctx.variables };
    const values: Record<string, ParameterValue> = {};

    const wanted = config.fromRow?.columns ?? [];
    if (wanted.length > 0) {
      const ref = ctx.inputs.data;
      if (!ref?.assetId || !ref.versionId) return fail("Variables are taken from a row of a table, but nothing is connected to this step's input.");
      const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
      if (!engine) return fail("setVariablesAdapter requires ctx.runtimeServices.engine (an EngineHandle).");
      const resolved = await resolveDatasetVersion(ctx.config.projectId, ref.assetId, { policy: "pinned", versionId: ref.versionId });
      if (!resolved.ok) return fail(resolved.message);
      const rowNumber = Math.max(1, Math.floor(config.fromRow?.rowNumber ?? 1));
      let result;
      try {
        const table = await registerDatasetVersionTable(ctx.config.projectId, resolved.version, engine, `pipe-vars-${ctx.runId}-${ctx.nodeId}`);
        result = await engine.query(`SELECT * FROM ${table} LIMIT 1 OFFSET ${rowNumber - 1}`);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      if (result.rows.length === 0) return fail(`The table has no row ${rowNumber}, so its values can't be taken.`);
      const columns = result.columns.map((c) => c.name);
      for (const { column, variable } of wanted) {
        const at = columns.indexOf(column);
        if (at < 0) return fail(`The table has no column "${column}" (it has: ${columns.slice(0, 8).join(", ")}${columns.length > 8 ? ", …" : ""}).`);
        const value = asVariable(result.rows[0][at]);
        if (value === null) return fail(`Row ${rowNumber} has nothing in "${column}", so the variable "${variable}" has no value.`);
        values[variable] = value;
        scope[column] = value;
      }
      // the rest of the row can be used in the formulas as well
      columns.forEach((name, i) => {
        if (!(name in scope)) scope[name] = asVariable(result.rows[0][i]);
      });
    }

    const assigned = evaluateAssignments(config.assignments ?? [], { ...scope, ...values });
    if (!assigned.ok) return fail(assigned.message);
    Object.assign(values, assigned.values);

    const note = `Set ${describeVariables(values) || "nothing"}.`;
    return { ok: true, outputs: ctx.inputs.data ? { data: ctx.inputs.data } : {}, diagnostics: [note], note, variables: values };
  },
};
