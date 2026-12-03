// Reading a model's output rows by its signature. Part of the runtime that ships in a bundle, so it imports nothing
// but types: the same file runs in the Studio, in a browser tab, and inside a built bundle.
//
// __tests__/deploy/runtimeDecode.test.ts runs it against lib/ml/predictions.ts and lib/ml/decodeOutputs.ts, the code
// Evaluate and the playground read outputs with, on the same rows.

import type { SignatureOutput } from "../signature/types";

export interface ClassScore {
  label: string;
  score: number;
}

export type OutputResult =
  | {
      kind: "classes";
      name: string;
      /** The most likely class. */
      label: string;
      /** Its probability. */
      confidence: number;
      /** The `topK` most likely classes, most likely first. */
      top: ClassScore[];
      /** Every class's probability by name. */
      scores: Record<string, number>;
    }
  | {
      kind: "binary";
      name: string;
      label: string;
      confidence: number;
      /** The probability of the second label. */
      probability: number;
      /** Both labels with their probabilities, most likely first. */
      top: ClassScore[];
      scores: Record<string, number>;
    }
  | { kind: "number"; name: string; value: number }
  | { kind: "image" | "text" | "tensor"; name: string; values: number[] };

export function softmax(row: number[]): number[] {
  const max = Math.max(...row);
  const exps = row.map((v) => Math.exp(v - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((v) => v / sum);
}

const ranked = (labels: string[], scores: number[]): ClassScore[] =>
  labels.map((label, i) => ({ label, score: scores[i] })).sort((a, b) => b.score - a.score);

const named = (labels: string[], scores: number[]): Record<string, number> => Object.fromEntries(labels.map((label, i) => [label, scores[i]]));

function binaryResult(name: string, labels: [string, string], threshold: number, p: number): OutputResult {
  const positive = p >= threshold;
  const scores = [1 - p, p];
  return {
    kind: "binary",
    name,
    label: positive ? labels[1] : labels[0],
    confidence: positive ? p : 1 - p,
    probability: p,
    top: ranked(labels, scores),
    scores: named(labels, scores),
  };
}

/** Reads one output's row of numbers as the signature says to. */
export function decodeOutput(output: SignatureOutput, row: number[]): OutputResult {
  switch (output.kind) {
    case "binary":
      return binaryResult(output.name, output.labels, output.threshold, row[0]);
    case "classes": {
      // One sigmoid unit under a two-class output (a model whose topology could not be read) is a binary answer.
      if (row.length === 1) {
        const labels: [string, string] = output.labels.length >= 2 ? [output.labels[0], output.labels[1]] : ["class_0", "class_1"];
        return binaryResult(output.name, labels, 0.5, row[0]);
      }
      const probabilities = output.form === "logits" ? softmax(row) : row;
      const labels = output.labels.length === probabilities.length ? output.labels : probabilities.map((_, i) => `class_${i}`);
      const all = ranked(labels, probabilities);
      return { kind: "classes", name: output.name, label: all[0].label, confidence: all[0].score, top: all.slice(0, output.topK), scores: named(labels, probabilities) };
    }
    case "number":
      // A target that was scaled for training is given back in the units of the data it came from.
      return { kind: "number", name: output.name, value: output.inverse ? row[0] * output.inverse.mul + output.inverse.add : row[0] };
    default:
      return { kind: output.kind, name: output.name, values: row };
  }
}
