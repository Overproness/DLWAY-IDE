// The one check engine: what must be true of a built bundle before it is published or handed on. It replaces the two checks that
// grew up apart (the Deployment view's and the pipeline step's), which disagreed about a binary model.
//
// Every check runs against the bundle's own files, through the runtime that ships in them, so a pass means that this bundle, as
// built, loads and answers; not merely that the model it was made from did.

import type { BuiltBundle } from "../bundle/build";
import { asMemoryFiles } from "../bundle/files";
import { zeroShape } from "../bundle/tests";
import { memorySource } from "../runtime/files";
import { loadModel } from "../runtime/model";
import { compareRows, type LoadedModel } from "../runtime/loaded";
import type { RecordedAnswers } from "../native";
import type { Tf } from "../runtime/prep";
import type { Finding, SignatureOutput } from "../signature/types";
import { scoreHeldOut, type HeldOutInput } from "../heldOut/score";
import { checkPrep } from "../prep/check";
import type { PrepSource } from "../prep/lower";

export type CheckStatus = "passed" | "failed" | "warning" | "skipped";

export interface CheckResult {
  id: "signature" | "loads" | "outputs" | "tests" | "prep" | "model" | "runs" | "precision" | "access" | "licence" | "size" | "files" | "weights" | "onnx" | "heldOut" | "native";
  label: string;
  status: CheckStatus;
  message: string;
  /** A failed blocking check stops a build being published. */
  blocking: boolean;
  /** For the held-out check: the score it measured (accuracy, or R² for a number), so the Size & speed table can show it without reading the sentence. */
  value?: number;
}

export interface CheckReport {
  results: CheckResult[];
  /** True when no blocking check failed. */
  ok: boolean;
  /** One sentence: what passed, or what stopped it. */
  summary: string;
}

/** Whether one output's row of numbers is what the signature says it should be, and a sentence about it. */
export function judgeOutputRow(output: SignatureOutput, row: number[]): { ok: boolean; message: string } {
  const name = output.name;
  if (row.length === 0) return { ok: false, message: `"${name}" returned nothing.` };
  if (row.some((v) => !Number.isFinite(v))) return { ok: false, message: `"${name}" produced NaN or Infinity for the check input.` };

  switch (output.kind) {
    case "binary":
      if (row.length !== 1) return { ok: false, message: `"${name}" should be a single probability, but the model returned ${row.length} numbers.` };
      return row[0] >= 0 && row[0] <= 1
        ? { ok: true, message: `"${name}" gives a probability (${row[0].toFixed(3)} for the check input).` }
        : { ok: false, message: `"${name}" should be a probability between 0 and 1, but the model returned ${row[0]}.` };
    case "classes": {
      const expected = output.labels.length;
      if (!(row.length === expected || (expected === 2 && row.length === 1))) {
        return { ok: false, message: `"${name}" should have ${expected} class scores, but the model returned ${row.length}.` };
      }
      if (row.length === 1) return { ok: true, message: `"${name}" gives a probability.` };
      if (output.form === "logits") return { ok: true, message: `"${name}" gives ${row.length} class scores.` };
      if (output.form === "sigmoid") {
        return row.every((v) => v >= 0 && v <= 1) ? { ok: true, message: `"${name}" gives ${row.length} probabilities.` } : { ok: false, message: `"${name}" should be probabilities between 0 and 1.` };
      }
      const sum = row.reduce((a, b) => a + b, 0);
      return sum >= 0.5 && sum <= 1.5
        ? { ok: true, message: `"${name}" gives ${row.length} class scores summing to ${sum.toFixed(3)}.` }
        : { ok: false, message: `"${name}" should be a probability distribution, but its scores sum to ${sum.toFixed(3)}.` };
    }
    case "number":
      return row.length === 1
        ? { ok: true, message: `"${name}" gives one number (${row[0].toFixed(4)} for the check input).` }
        : { ok: false, message: `"${name}" should be one number, but the model returned ${row.length}. A model that predicts several numbers needs one output for each.` };
    default:
      return { ok: true, message: `"${name}" gives ${row.length} value${row.length === 1 ? "" : "s"}.` };
  }
}

const result = (id: CheckResult["id"], label: string, status: CheckStatus, message: string, blocking = true): CheckResult => ({ id, label, status, message, blocking });

export function summarize(results: CheckResult[]): string {
  const stopped = results.find((r) => r.blocking && r.status === "failed");
  if (stopped) return `${stopped.label}: ${stopped.message}`;
  const passed = results.filter((r) => r.status === "passed").length;
  const skipped = results.filter((r) => r.status === "skipped").length;
  return `${passed} check${passed === 1 ? "" : "s"} passed${skipped ? `, ${skipped} skipped` : ""}.`;
}

export { result as checkResult };

export interface CheckInput {
  bundle: BuiltBundle;
  /** TensorFlow.js, for a bundle whose model runs on it. */
  tf?: Tf;
  /** Loads the bundle's model somewhere else (a model that runs on ONNX Runtime Web is loaded in a sandboxed frame), when it is not to be loaded here. */
  load?: (bundle: BuiltBundle) => Promise<LoadedModel>;
  /** What `resolveSignature` found: blocking findings fail the first check, warnings are shown. */
  findings: Finding[];
  /** The fitted preprocessing, when visitors enter raw values: the program is compared with it. It lives in the Studio, so the bundle's own copies of this check cannot make the comparison. */
  prep?: PrepSource;
  /** Rows the model was not trained on, and the score recorded for them, to hold the bundle's own score to. Absent: the check is left out; a string: it is skipped, for this reason. */
  heldOut?: HeldOutInput | string;
  /** What a model trained outside the browser answered for a few rows: the bundle's copy is held to them. */
  recorded?: RecordedAnswers | null;
  /** Checks made elsewhere that belong in the report: the one that holds an ONNX export to TensorFlow.js's numbers runs in a sandboxed frame, not here. */
  extra?: CheckResult[];
}

/** Runs every check on a built bundle. Never throws: a check that cannot run is a failed check, with the reason. */
export async function runChecks({ bundle, tf, load, findings, prep, heldOut, recorded, extra = [] }: CheckInput): Promise<CheckReport> {
  const results: CheckResult[] = [];

  // 1. The signature: nothing the model takes or gives is unknown.
  const blocking = findings.filter((f) => f.severity === "blocking");
  const warnings = findings.filter((f) => f.severity === "warning");
  if (blocking.length > 0) results.push(result("signature", "Inputs and outputs", "failed", blocking.map((f) => f.message).join(" ")));
  else if (warnings.length > 0) results.push(result("signature", "Inputs and outputs", "warning", warnings.map((f) => f.message).join(" "), false));
  else results.push(result("signature", "Inputs and outputs", "passed", "What the model takes and gives is known."));

  // 2. It loads, in the runtime that ships, from the bundle's own files.
  let model: LoadedModel | null = null;
  try {
    model = load ? await load(bundle) : await loadModel({ tf, source: memorySource(asMemoryFiles(bundle.files)) });
    results.push(result("loads", "Loads in the runtime", "passed", `Loaded ${model.parameterCount.toLocaleString()} parameters from the bundle's files.`));
  } catch (error) {
    results.push(result("loads", "Loads in the runtime", "failed", `The bundle's model did not load: ${error instanceof Error ? error.message : String(error)}`));
  }
  if (!model) {
    results.push(result("outputs", "Answers in the right form", "skipped", "The model did not load."), result("tests", "Reproduces the Studio's answers", "skipped", "The model did not load."));
    return { results, ok: false, summary: summarize(results) };
  }

  try {
    const { signature } = model;
    // 3. Every output is finite and the shape the signature says. All-zero input exists for every kind of model.
    if (signature.input.kind === "audio") {
      results.push(result("outputs", "Answers in the right form", "skipped", "Audio input cannot be checked yet."));
    } else {
      const rows = await model.predictZeros(zeroShape(signature.input));
      if (rows.length !== signature.outputs.length) {
        results.push(result("outputs", "Answers in the right form", "failed", `The model returned ${rows.length} output${rows.length === 1 ? "" : "s"}, but its signature lists ${signature.outputs.length}.`));
      } else {
        const judged = signature.outputs.map((output, i) => judgeOutputRow(output, rows[i]));
        const failed = judged.filter((j) => !j.ok);
        results.push(failed.length > 0 ? result("outputs", "Answers in the right form", "failed", failed.map((j) => j.message).join(" ")) : result("outputs", "Answers in the right form", "passed", judged.map((j) => j.message).join(" ")));
      }
    }

    // 4. The bundle's own sample inputs give the answers the Studio got.
    const report = await model.runTests();
    if (report.skipped) results.push(result("tests", "Reproduces the Studio's answers", "skipped", "The bundle carries no sample inputs."));
    else if (report.failures.length > 0) {
      const first = report.failures[0];
      results.push(result("tests", "Reproduces the Studio's answers", "failed", `${report.failures.length} of ${report.total} sample inputs gave different answers. First: "${first.label}"${first.message ? ` (${first.message})` : first.worstDifference === Infinity ? "" : `, off by ${first.worstDifference.toPrecision(2)}`}.`));
    } else {
      results.push(result("tests", "Reproduces the Studio's answers", "passed", `All ${report.total} sample inputs gave the answers the Studio got.`));
    }

    // 4a. A model trained elsewhere: this copy answers its recorded rows as the original did.
    if (recorded) {
      const label = "Answers as the run that trained it";
      let worst = 0;
      let off = 0;
      for (let i = 0; i < recorded.inputs.length; i++) {
        const rows = await model.predictTensor({ data: recorded.inputs[i], shape: recorded.shape });
        const compared = compareRows([rows[0]], [recorded.outputs[i]], recorded.tolerance);
        if (!compared.shapeOk) {
          off = recorded.inputs.length;
          worst = Infinity;
          break;
        }
        if (compared.worst > 0) {
          off++;
          worst = Math.max(worst, compared.worst);
        }
      }
      results.push(off === 0
        ? result("native", label, "passed", `All ${recorded.inputs.length} rows the ${recorded.runtime} run answered come out the same here.`, recorded.blocking)
        : result("native", label, recorded.blocking ? "failed" : "warning", `${off} of ${recorded.inputs.length} rows the ${recorded.runtime} run answered come out differently here${Number.isFinite(worst) ? `, by up to ${worst.toPrecision(2)}` : " (the answers have another shape)"}.${recorded.blocking ? "" : " The weights are stored at lower precision, which can change answers."}`, recorded.blocking));
    }

    // 4b. The bundle, given rows it was not trained on, scores about what the Evaluate step recorded for the model. Never blocks: a warning says the preparation may differ.
    if (heldOut !== undefined) {
      const label = "Scores like its evaluation";
      if (typeof heldOut === "string") results.push(result("heldOut", label, "skipped", heldOut, false));
      else {
        const scored = await scoreHeldOut(model, heldOut);
        const outcome = result("heldOut", label, scored.status === "passed" ? "passed" : scored.status === "warning" ? "warning" : "skipped", scored.message, false);
        results.push(scored.value !== undefined ? { ...outcome, value: scored.value } : outcome);
      }
    }
  } catch (error) {
    results.push(result("outputs", "Answers in the right form", "failed", `The check could not run the model: ${error instanceof Error ? error.message : String(error)}`));
  } finally {
    model.dispose();
  }

  // 5. The preparation: what a visitor enters is made into the model's numbers by the program, and by the real preprocessing, and the two agree.
  const input = bundle.manifest.signature.input;
  if (prep && input.kind === "tabular" && input.prep) {
    const compared = await checkPrep(prep, input.prep, input.fields);
    results.push(result("prep", "Raw values give the preprocessing's numbers", compared.status, compared.message, compared.status === "failed"));
  }

  results.push(...extra);

  return { results, ok: !results.some((r) => r.blocking && r.status === "failed"), summary: summarize(results) };
}
