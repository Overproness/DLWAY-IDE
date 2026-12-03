// The sanity check a deployment package runs before it is called ready: one all-zero input goes through
// the model in a TF.js worker and the output is judged here. It checks shape and finiteness — not
// accuracy: a model legitimately gives low-confidence answers on a synthetic input. Mirrors what the
// Deployment view's "Validate" does (lib/ml/deploymentValidation.ts) but without needing TF.js on the
// main thread.

import type { ModelArtifactFile, ModelHeadInfo } from "./modelArtifact";

export interface SmokeCheckResult {
  status: "passed" | "failed" | "skipped";
  message: string;
  /** The model's raw output for the check input (first values only). */
  sample?: number[];
}

/** The input row to check with, or null when this kind of model can't be checked without real data
 *  (image, text and audio inputs need decoding this step doesn't do). A head on an encoder is the exception: what it reads is the
 *  encoder's vector, so an all-zero vector of that size checks the head. The encoder itself is not run, so the check says "the head". */
export function smokeInput(artifact: Pick<ModelArtifactFile, "modality" | "featureNames" | "inputShape" | "encoder">): number[] | null {
  if (artifact.encoder) return new Array<number>(artifact.encoder.dimension).fill(0);
  if (artifact.modality.input !== "tabular") return null;
  const width = artifact.featureNames?.length ?? (artifact.inputShape.length === 1 ? artifact.inputShape[0] : 0);
  return width > 0 ? new Array<number>(width).fill(0) : null;
}

/** Judges each output of a multi-output model (`rows[i]` is output i's answer to the check input) with the checks a single-output
 *  model gets, and passes only when every output passes. */
export function judgeSmokeHeads(heads: ModelHeadInfo[], rows: number[][]): SmokeCheckResult {
  const judged = heads.map((head, i) =>
    judgeSmokeOutput({ modality: { input: "tabular", output: head.taskType === "regression" ? "regression" : "classification" }, classNames: head.classNames }, rows[i] ?? []),
  );
  const failed = judged.findIndex((r) => r.status === "failed");
  const message = judged.map((r, i) => `${heads[i].name}: ${r.message}`).join(" ");
  return { status: failed >= 0 ? "failed" : "passed", message, sample: judged[failed >= 0 ? failed : 0]?.sample };
}

export function judgeSmokeOutput(artifact: Pick<ModelArtifactFile, "modality" | "classNames">, row: number[]): SmokeCheckResult {
  const sample = row.slice(0, 8);
  if (row.length === 0) return { status: "failed", message: "The model returned an empty output.", sample };
  if (row.some((v) => !Number.isFinite(v))) return { status: "failed", message: "The model produced NaN or Infinity for the check input.", sample };

  if (artifact.modality.output === "classification") {
    const classes = artifact.classNames?.length ?? 0;
    // A binary model may emit one sigmoid probability instead of two scores.
    if (classes > 0 && !(row.length === classes || (classes === 2 && row.length === 1))) {
      return { status: "failed", message: `Expected ${classes} class score${classes === 1 ? "" : "s"}, got ${row.length}.`, sample };
    }
    if (row.length === 1) {
      return row[0] >= 0 && row[0] <= 1
        ? { status: "passed", message: `Produces a probability (${row[0].toFixed(3)} for the check input).`, sample }
        : { status: "failed", message: `A single class output should be a probability between 0 and 1, got ${row[0]}.`, sample };
    }
    const sum = row.reduce((a, b) => a + b, 0);
    return sum >= 0.5 && sum <= 1.5
      ? { status: "passed", message: `Produces ${row.length} class scores summing to ${sum.toFixed(3)}.`, sample }
      : { status: "failed", message: `The class scores don't look like a probability distribution (they sum to ${sum.toFixed(3)}).`, sample };
  }

  if (artifact.modality.output === "regression") {
    return row.length === 1
      ? { status: "passed", message: `Produces a single finite value (${row[0].toFixed(4)} for the check input).`, sample }
      : { status: "failed", message: `Expected a single regression value, got ${row.length}.`, sample };
  }

  return { status: "passed", message: `Produces a finite, non-empty output (${row.length} value${row.length === 1 ? "" : "s"}).`, sample };
}
