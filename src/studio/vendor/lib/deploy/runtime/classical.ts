// A classical model (linear and logistic regression, trees, forests, boosting, k-nearest neighbours, naive Bayes, SVM) in a page. It is the saved model file, scored by the same code the
// Studio scores it with (lib/ml/classical/score.ts), bundled into the runtime: parity is by construction, and the page needs no library from anywhere.

import { encodeRecord, scoreEncodedRows } from "../../ml/classical/score";
import type { ClassicalModelFile, ClassicalScores } from "../../ml/classical/types";
import type { BundleManifest, BundleModel } from "../bundle/manifest";
import type { SignatureField } from "../signature/types";
import type { FileSource } from "./files";
import { finishModel, type LoadedModel, type PredictInput } from "./loaded";
import { rawCell, type FieldValues } from "./prep";
import { runProgram, type Row } from "./program";

/** The numbers a saved model holds, which is what a page can honestly say about its size. */
function countNumbers(value: unknown): number {
  if (typeof value === "number") return 1;
  if (Array.isArray(value)) return value.reduce<number>((sum, item) => sum + countNumbers(item), 0);
  if (value && typeof value === "object") return Object.values(value).reduce<number>((sum, item) => sum + countNumbers(item), 0);
  return 0;
}

/** One row of the page's values as a record the model's encoding reads: a blank takes the field's starting value, or is missing where the model can read a missing value. */
export function classicalRecord(file: ClassicalModelFile, fields: SignatureField[], values: FieldValues): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const header of file.encoding.headers) {
    const field = fields.find((f) => f.name === header);
    const given = values[header];
    const blank = given === undefined || given === null || (typeof given === "string" && given.trim() === "");
    const value = blank ? field?.default : given;
    if (value === undefined || value === null || value === "") {
      if (field?.required ?? true) throw new Error(`Enter a value for ${field?.label ?? header}.`);
      record[header] = null;
      continue;
    }
    if (field && (field.type === "number" || field.type === "integer")) {
      const n = typeof value === "boolean" ? (value ? 1 : 0) : Number(String(value).trim());
      if (!Number.isFinite(n)) throw new Error(`${field.label} must be a number, not "${String(value)}".`);
      record[header] = n;
    } else record[header] = typeof value === "boolean" ? String(value) : value;
  }
  return record;
}

/** The rows and, for a classifier, the class the model's own rule chose (a threshold or a forest's vote can differ from the largest score). */
function rowsOf(scores: ClassicalScores): { rows: number[][]; chosen: (number | null)[] } {
  return scores.task === "regression" ? { rows: [[scores.values[0]]], chosen: [null] } : { rows: [scores.probabilities[0]], chosen: [scores.predicted[0]] };
}

export async function loadClassicalBundleModel({ source, manifest, model }: { source: FileSource; manifest: BundleManifest; model: Extract<BundleModel, { format: "classical" }> }): Promise<LoadedModel> {
  const file = JSON.parse(await source.readText(model.url)) as ClassicalModelFile;
  if (file?.format !== "dlway-classical-model" || file.formatVersion !== 1) throw new Error(`${model.url} is not a classical model this runtime reads.`);
  const { signature } = manifest;
  const fields = signature.input.kind === "tabular" ? signature.input.fields : [];
  const headers = file.encoding.headers;

  const scoreRecord = (record: Record<string, unknown>) => scoreEncodedRows(file, [encodeRecord(file.encoding, record)]);
  const scoreInput = (input: PredictInput) => {
    if (input && typeof input === "object" && "tensor" in (input as object)) {
      const { tensor } = input as { tensor: number[] };
      return scoreRecord(Object.fromEntries(headers.map((header, i) => [header, tensor[i]])));
    }
    // Behind its fitted preparation: what the visitor entered (the raw columns) goes through the program, whose output is the model's own columns.
    const prep = signature.input.kind === "tabular" ? signature.input.prep : undefined;
    if (prep) {
      const raw: Row = {};
      for (const field of fields) raw[field.name] = rawCell(field, (input as FieldValues)[field.name]);
      const numbers = runProgram(prep, raw);
      return scoreRecord(Object.fromEntries(prep.output.map((name, i) => [name, numbers[i]])));
    }
    return scoreRecord(classicalRecord(file, fields, input as FieldValues));
  };
  const scoreNumbers = (numbers: ArrayLike<number>) => rowsOf(scoreRecord(Object.fromEntries(headers.map((header, i) => [header, numbers[i] ?? 0])))).rows;

  return finishModel(manifest, source, {
    backend: "javascript",
    parameterCount: countNumbers(file.model),
    predictRaw: async (input) => rowsOf(scoreInput(input)).rows,
    predictDecided: async (input) => rowsOf(scoreInput(input)),
    predictZeros: async (shape) => scoreNumbers(new Array<number>(shape.reduce((a, b) => a * b, 1)).fill(0)),
    predictTensor: async ({ data }) => scoreNumbers(data),
    dispose: () => {},
  });
}
