// A merge: brings paths back together after a branch. It runs when at least one of its inputs was
// produced and hands that one on; the input that wasn't (the branch not taken) is simply absent. If
// both arrive it continues with the first and says so.

import { mergeAdapterConfigSchema } from "../schemas";
import type { ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface MergeAdapterConfig {
  projectId: string;
}

export const mergeAdapter: OperationAdapter<MergeAdapterConfig> = {
  operationId: "control.merge",
  operationVersion: 1,
  owningModule: "control",
  inputPorts: [
    { name: "a", kind: "Any", required: false },
    { name: "b", kind: "Any", required: false },
  ],
  outputPorts: [{ name: "value", kind: "Any", required: false }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "read-only",
  usesEngine: false,
  control: { role: "merge", passThrough: ["a", "b"] },
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: MergeAdapterConfig, context): Promise<ValidateResult> {
    const parsed = mergeAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    if (context && !context.connectedInputPorts.some((p) => p === "a" || p === "b")) {
      return { ok: false, issues: [{ severity: "error", message: "Connect at least one input to merge." }] };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<MergeAdapterConfig>): Promise<ExecuteResult> {
    const arrived = (["a", "b"] as const).filter((port) => ctx.inputs[port]);
    if (arrived.length === 0) return { ok: false, outputs: {}, diagnostics: [], reason: "None of the merged paths produced anything." };
    const [first, second] = arrived;
    if (second && ctx.inputs[first].kind !== ctx.inputs[second].kind) {
      return { ok: false, outputs: {}, diagnostics: [], reason: `The two merged paths carry different kinds of artifact (${ctx.inputs[first].kind} and ${ctx.inputs[second].kind}).` };
    }
    const note = second ? `Both paths produced a result; continued with "${first}".` : `Continued with "${first}", the other path was not taken.`;
    return { ok: true, outputs: { value: ctx.inputs[first] }, diagnostics: [note], note, ...(second ? { warnings: [`Both merged paths produced a result; only "${first}" was passed on.`] } : {}) };
  },
};
