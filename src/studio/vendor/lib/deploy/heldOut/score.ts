// Scoring a built bundle on rows it was not trained on, and holding the score to the one the Evaluate step recorded. A bundle that scores far below its own evaluation is making its inputs
// into the model's numbers differently from training: the mistake no other check can see, because every other check compares the bundle with the Studio's own answers about the same input.
//
// Pure over rows already read: where the rows come from is gather.ts. The model is the one every other check loads, through the runtime that ships in the bundle.

import type { LoadedModel } from "../runtime/loaded";
import type { FieldValues } from "../runtime/prep";
import type { SignatureField } from "../signature/types";

export type HeldOutRow = Record<string, unknown>;

/** What the Evaluate step recorded for the model on the same kind of rows. */
export interface RecordedScore {
  metric: "accuracy" | "r2";
  value: number;
  /** Rows the recorded score was made from. */
  rows: number;
  /** The record it is from, in words. */
  label: string;
  partition: "test" | "val";
}

export interface HeldOutSample {
  /** The rows to score, by column name: the held-out rows themselves, or a sample of them. */
  rows: HeldOutRow[];
  /** The column holding what the model should have said. */
  target: string;
  partition: "test" | "val";
  /** How many rows the partition has, of which `rows` may be some. */
  partitionRows: number;
  /** "raw": the data's own columns, which the page asks for. "features": the numbers the model reads (the data was prepared before the model was trained). */
  form: "raw" | "features";
}

export interface HeldOutInput {
  sample: HeldOutSample;
  recorded: RecordedScore;
}

export interface HeldOutOutcome {
  status: "passed" | "warning" | "skipped";
  message: string;
  /** Rows that were scored. */
  scored?: number;
  /** The bundle's score on them. */
  value?: number;
}

/** How far the two scores may be apart before it is said: the plan's two points. */
export const HELD_OUT_TOLERANCE = 0.02;
/** Fewer rows than this say nothing about a score. */
export const HELD_OUT_MINIMUM = 20;

const missing = (value: unknown): boolean => value === null || value === undefined || value === "" || (typeof value === "number" && Number.isNaN(value));

/** One cell as a value a field takes: a date read from the database arrives as a Date. */
function fieldValue(field: SignatureField, raw: unknown): FieldValues[string] {
  if (missing(raw)) return null;
  if (raw instanceof Date) return field.type === "date" ? raw.toISOString().slice(0, 10) : raw.toISOString();
  if (typeof raw === "bigint") return Number(raw);
  if (typeof raw === "number" || typeof raw === "boolean" || typeof raw === "string") return raw;
  return String(raw);
}

const percent = (x: number): string => `${(x * 100).toFixed(1)}%`;
const points = (x: number): string => `${(Math.abs(x) * 100).toFixed(1)} point${Math.abs(x) * 100 === 1 ? "" : "s"}`;

/** The standard error of a score made from `n` of `population` rows, which is what a sample's difference from the whole is held to. */
function sampleError(metric: "accuracy" | "r2", value: number, n: number, population: number): number {
  if (n >= population || n <= 1) return 0;
  const finite = Math.sqrt(1 - n / population);
  const variance = metric === "accuracy" ? value * (1 - value) : 4 * Math.max(0, value) * (1 - Math.max(0, value)) ** 2;
  return Math.sqrt(variance / n) * finite;
}

/** Scores `input.sample` with the model and compares the score with the recorded one. Never throws: whatever cannot be done is a skipped result with the reason. */
export async function scoreHeldOut(model: Pick<LoadedModel, "predict" | "signature">, input: HeldOutInput): Promise<HeldOutOutcome> {
  const { sample, recorded } = input;
  const { signature } = model;
  const skipped = (message: string): HeldOutOutcome => ({ status: "skipped", message });
  if (signature.input.kind !== "tabular") return skipped("Only a model that reads a table of values is scored on held-out rows.");
  if (signature.outputs.length !== 1) return skipped("A model with several outputs is not scored on held-out rows yet.");
  const output = signature.outputs[0];
  const classification = output.kind === "classes" || output.kind === "binary";
  if (!classification && output.kind !== "number") return skipped(`"${output.name}" is not a class or a number, so there is no score to compare.`);
  if ((recorded.metric === "accuracy") !== classification) return skipped(`The Evaluate step recorded ${recorded.metric === "accuracy" ? "an accuracy" : "an R²"} for this model, and its output is ${classification ? "a class" : "a number"}.`);

  const fields = signature.input.fields;
  const labels = classification ? output.labels.map(String) : [];
  const where = `${sample.partition === "test" ? "test" : "validation"} rows`;
  let unreadable = 0;
  let noTarget = 0;
  let unknownLabel = 0;
  let correct = 0;
  const actual: number[] = [];
  const predicted: number[] = [];
  let scored = 0;
  let firstProblem = "";

  for (const row of sample.rows) {
    const target = row[sample.target];
    if (missing(target)) {
      noTarget++;
      continue;
    }
    if (classification && !labels.includes(String(target))) {
      unknownLabel++;
      continue;
    }
    if (!classification && !Number.isFinite(Number(target))) {
      noTarget++;
      continue;
    }
    const values: FieldValues = {};
    let readable = true;
    for (const field of fields) {
      const value = fieldValue(field, row[field.name]);
      // Rows of prepared numbers are not completed with a starting value: the Evaluate step did not.
      if (sample.form === "features" && value === null) readable = false;
      values[field.name] = value;
    }
    if (!readable) {
      unreadable++;
      continue;
    }
    try {
      const answer = (await model.predict(values))[output.name];
      if (!answer) throw new Error(`The model gave no "${output.name}".`);
      if (classification) {
        if (answer.kind !== "classes" && answer.kind !== "binary") throw new Error(`"${output.name}" did not give a class.`);
        if (answer.label === String(target)) correct++;
      } else {
        if (answer.kind !== "number") throw new Error(`"${output.name}" did not give a number.`);
        actual.push(Number(target));
        predicted.push(answer.value);
      }
      scored++;
    } catch (error) {
      unreadable++;
      firstProblem ||= error instanceof Error ? error.message : String(error);
    }
  }

  const left = [
    unreadable > 0 ? `${unreadable} the page could not read${firstProblem ? ` (${firstProblem.replace(/\.$/, "")})` : ""}` : "",
    noTarget > 0 ? `${noTarget} with no ${sample.target}` : "",
    unknownLabel > 0 ? `${unknownLabel} whose ${sample.target} is not one of the model's classes` : "",
  ].filter(Boolean);
  const leftOut = left.length > 0 ? ` Left out: ${left.join("; ")}.` : "";
  if (scored < HELD_OUT_MINIMUM) {
    return skipped(
      unknownLabel > sample.rows.length / 2
        ? `Most ${where}' ${sample.target} values are not the model's class names (${labels.slice(0, 4).join(", ")}${labels.length > 4 ? "…" : ""}), so they cannot be scored by name: the preparation changed the target.${leftOut}`
        : `Only ${scored} of the ${sample.rows.length} ${where} could be scored, too few to say anything.${leftOut}`,
    );
  }

  let value: number;
  if (classification) value = correct / scored;
  else {
    const mean = actual.reduce((a, b) => a + b, 0) / scored;
    const total = actual.reduce((s, a) => s + (a - mean) ** 2, 0);
    const residual = actual.reduce((s, a, i) => s + (a - predicted[i]) ** 2, 0);
    if (total === 0) return skipped(`The ${where}' ${sample.target} never changes, so an R² is not defined.`);
    value = 1 - residual / total;
  }

  const difference = value - recorded.value;
  const tolerance = Math.max(HELD_OUT_TOLERANCE, 3 * sampleError(recorded.metric, recorded.value, scored, sample.partitionRows));
  const show = recorded.metric === "accuracy" ? percent : (x: number) => x.toFixed(3);
  const unit = recorded.metric === "accuracy" ? "accuracy" : "R²";
  const some = scored < sample.partitionRows ? `${scored.toLocaleString()} of the ${sample.partitionRows.toLocaleString()}` : `all ${scored.toLocaleString()}`;
  const entered = sample.form === "raw" ? "entered as the data's own values" : "as the numbers the model reads";
  const subject = `${some} ${where}, ${entered}: ${unit} ${show(value)}, against ${show(recorded.value)} recorded for "${recorded.label}" on ${recorded.rows.toLocaleString()} rows.`;
  const gap = recorded.metric === "accuracy" ? points(difference) : Math.abs(difference).toFixed(3);
  if (Math.abs(difference) <= tolerance) return { status: "passed", message: `Scored ${subject}${leftOut}`, scored, value };
  return {
    status: "warning",
    message: `Scored ${subject} ${difference < 0 ? "Lower" : "Higher"} by ${gap}, more than the ${recorded.metric === "accuracy" ? points(tolerance) : tolerance.toFixed(3)} allowed. A gap like this usually means the page prepares what it is given differently from how the model was trained: compare the steps under "What visitors enter" with the preprocessing.${leftOut}`,
    scored,
    value,
  };
}
