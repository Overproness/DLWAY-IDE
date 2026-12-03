// A branch: hands what it was given down ONE of two paths, chosen by a condition. The path not taken
// produces nothing, so every step that depends only on it is skipped ("branch not taken"); a Merge step
// can bring the paths back together. The condition looks at the routed artifact itself, or at another
// one wired into "test" (typically an evaluation), so "retrain only if there are enough new rows" and
// "package the model only if it is accurate enough, otherwise stop" are both one branch.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { evaluateGate, type GateCondition } from "@/lib/ml/qualityGate";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { branchAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import { loadEvaluation } from "./qualityGateAdapter";

export type CountOperator = ">=" | ">" | "<=" | "<" | "==" | "!=";

export type BranchCondition =
  | { kind: "metric"; conditions: (GateCondition & { against: "threshold" })[] }
  | { kind: "rowCount"; op: CountOperator; value: number }
  | { kind: "switch"; takeThen: boolean };

export interface BranchAdapterConfig {
  projectId: string;
  condition: BranchCondition;
}

const DATASET_KINDS = new Set(["Dataset", "DatasetPartitions", "PredictionDataset"]);

export function compareCount(actual: number, op: CountOperator, value: number): boolean {
  switch (op) {
    case ">=": return actual >= value;
    case ">": return actual > value;
    case "<=": return actual <= value;
    case "<": return actual < value;
    case "==": return actual === value;
    case "!=": return actual !== value;
  }
}

async function countRows(ctx: ExecuteContext<BranchAdapterConfig>, ref: ArtifactReference, engine: EngineHandle): Promise<{ ok: true; rows: number } | { ok: false; message: string }> {
  if (!ref.assetId || !ref.versionId) return { ok: false, message: "The dataset to count isn't a saved version." };
  const resolved = await resolveDatasetVersion(ctx.config.projectId, ref.assetId, { policy: "pinned", versionId: ref.versionId });
  if (!resolved.ok) return { ok: false, message: resolved.message };
  try {
    const table = await registerDatasetVersionTable(ctx.config.projectId, resolved.version, engine, `pipe-branch-${ctx.runId}-${ctx.nodeId}`);
    const result = await engine.query(`SELECT COUNT(*) AS n FROM ${table}`);
    const rows = Number(result.rows[0]?.[0]);
    if (!Number.isFinite(rows)) return { ok: false, message: "The row count could not be read." };
    return { ok: true, rows };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export const branchAdapter: OperationAdapter<BranchAdapterConfig> = {
  operationId: "control.branch",
  operationVersion: 1,
  owningModule: "control",
  inputPorts: [
    { name: "value", kind: "Any", required: true },
    { name: "check", kind: "Any", required: false },
  ],
  outputPorts: [
    { name: "then", kind: "Any", required: false },
    { name: "else", kind: "Any", required: false },
  ],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "read-only",
  // Only counting rows needs a query engine.
  usesEngine: (config) => (config as BranchAdapterConfig | undefined)?.condition?.kind === "rowCount",
  control: { role: "branch", passThrough: ["value"] },
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: BranchAdapterConfig): Promise<ValidateResult> {
    const parsed = branchAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<BranchAdapterConfig>): Promise<ExecuteResult> {
    const { condition } = ctx.config;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const value = ctx.inputs.value;
    if (!value) return fail('The branch has nothing to route, connect the step whose result should continue to its "route" input.');
    const subject = ctx.inputs.check ?? value;

    let takeThen: boolean;
    let why: string;
    if (condition.kind === "switch") {
      takeThen = condition.takeThen;
      why = `the switch is set to ${takeThen ? "then" : "else"}.`;
    } else if (condition.kind === "rowCount") {
      if (!DATASET_KINDS.has(subject.kind)) return fail(`A row-count condition needs a dataset to count, but ${ctx.inputs.check ? 'the "test" input' : 'the routed value'} is a ${subject.kind}.`);
      const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
      if (!engine) return fail("The branch needs a query engine (ctx.runtimeServices.engine) to count rows.");
      const counted = await countRows(ctx, subject, engine);
      if (!counted.ok) return fail(counted.message);
      takeThen = compareCount(counted.rows, condition.op, condition.value);
      why = `${counted.rows.toLocaleString()} row${counted.rows === 1 ? "" : "s"}; "rows ${condition.op} ${condition.value.toLocaleString()}" is ${takeThen ? "met" : "not met"}.`;
    } else {
      if (subject.kind !== "MetricSet") return fail(`A metric condition needs an evaluation to test, but ${ctx.inputs.check ? 'the "test" input' : 'the routed value'} is a ${subject.kind}. Connect an evaluation to "test".`);
      const loaded = loadEvaluation(ctx.config.projectId, subject, "test");
      if (!loaded.ok) return fail(loaded.message);
      const outcome = evaluateGate({ conditions: condition.conditions, metrics: loaded.value.metrics, cohort: loaded.value.cohort });
      takeThen = outcome.approved;
      why = outcome.results.map((r) => r.detail).join(" ");
    }

    const port = takeThen ? "then" : "else";
    const note = `Took the "${port}" path: ${why}`;
    return { ok: true, outputs: { [port]: value }, diagnostics: [note], note };
  },
};
