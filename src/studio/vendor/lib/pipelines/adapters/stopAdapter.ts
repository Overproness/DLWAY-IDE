// A stop: when the run reaches it, the run ends here. Steps that have not started yet are skipped. It
// ends the run either successfully ("nothing new to process") or as a failure with a message. Put it on
// a branch's path so it only stops the run when that path is taken.

import { stopAdapterConfigSchema } from "../schemas";
import type { ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface StopAdapterConfig {
  projectId: string;
  outcome: "succeeded" | "failed";
  message: string;
}

export const stopAdapter: OperationAdapter<StopAdapterConfig> = {
  operationId: "control.stop",
  operationVersion: 1,
  owningModule: "control",
  inputPorts: [{ name: "after", kind: "Any", required: true }],
  outputPorts: [],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "read-only",
  usesEngine: false,
  control: { role: "stop" },
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: StopAdapterConfig): Promise<ValidateResult> {
    const parsed = stopAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<StopAdapterConfig>): Promise<ExecuteResult> {
    const { outcome, message } = ctx.config;
    if (outcome === "failed") return { ok: false, outputs: {}, diagnostics: [], reason: message };
    return { ok: true, outputs: {}, diagnostics: [message], note: `Stopped the run here: ${message}`, stopRun: { outcome, message } };
  },
};
