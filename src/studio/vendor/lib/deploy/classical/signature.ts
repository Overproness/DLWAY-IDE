// What a classical model takes and gives, from its own file: the columns it was trained on (a category where the model read text, with the categories it learned), the ranges the dataset's
// profile saw, and its classes or its number. As for a network, what cannot be told is a finding, never a guess passed off as a fact.

import type { ColumnProfile } from "@/lib/dataHub/eda";
import type { ClassicalModelFile, TreeNode } from "@/lib/ml/classical/types";
import { DEFAULT_TOP_K, labelOf, rawField } from "../signature/resolve";
import type { Lowered } from "../prep/lower";
import type { Finding, ResolvedSignature, SignatureCorrections, SignatureField, SignatureOutput } from "../signature/types";

const MAX_OPTIONS = 200;

/** The categories the fitted model itself names for a column read as text. */
export function categoriesOf(file: ClassicalModelFile, index: number): string[] {
  const found = new Set<string>();
  const walk = (node: TreeNode | undefined) => {
    if (!node || node.leaf) return;
    if (node.featureIdx === index && node.type === "categorical") for (const key of Object.keys(node.children ?? {})) found.add(key);
    for (const child of Object.values(node.children ?? {})) walk(child);
  };
  const model = file.model as { tree?: TreeNode; forest?: TreeNode[]; trees?: TreeNode[][]; stumps?: { type: string; featureIdx: number; category?: string | number }[]; rows?: unknown[][] };
  walk(model.tree);
  model.forest?.forEach(walk);
  model.trees?.forEach((round) => round.forEach(walk));
  for (const stump of model.stumps ?? []) if (stump.featureIdx === index && stump.category !== undefined) found.add(String(stump.category));
  for (const row of model.rows ?? []) {
    const value = row[index];
    if (typeof value === "string" && value !== "") found.add(value);
  }
  return [...found].sort((a, b) => a.localeCompare(b));
}

/**
 * `prep`: the fitted preprocessing the model was trained behind, lowered to a program whose output is the model's columns (lib/deploy/prep). With it, and unless the person chose to
 * enter the model's own numbers, visitors enter the raw columns and the program makes the numbers, as for a network.
 */
export function resolveClassicalSignature(file: ClassicalModelFile, profile: ColumnProfile[] | undefined, corrections: SignatureCorrections | undefined, prep?: { lowered: Extract<Lowered, { ok: true }>; rawProfile?: ColumnProfile[] }): ResolvedSignature {
  const findings: Finding[] = [];
  const numericOnly = file.encoding.mode !== "mixed" || file.encoding.headers.every((_, i) => file.encoding.isNumeric?.[i] !== false);
  if (prep && corrections?.inputs !== "features" && numericOnly) {
    findings.push({
      id: "raw-inputs",
      severity: "info",
      message: `Visitors enter the values as they are in your data (${prep.lowered.inputs.map((i) => i.name).join(", ")}). The preparation the model was trained with, ${prep.lowered.program.steps.length} step${prep.lowered.program.steps.length === 1 ? "" : "s"}, travels with it.`,
    });
    if (!prep.rawProfile) findings.push({ id: "field-ranges-unknown", severity: "info", message: "No profile of the raw table was found, so the fields are plain values with no range." });
    const fields = prep.lowered.inputs.map((input) => rawField(input, prep.rawProfile, corrections));
    return { signature: { version: 1, input: { kind: "tabular", fields, prep: prep.lowered.program }, outputs: [classicalOutput(file, corrections, findings)] }, findings, ready: !findings.some((f) => f.severity === "blocking") };
  }
  const mixed = file.encoding.mode === "mixed";
  const fields: SignatureField[] = file.encoding.headers.map((name, index) => {
    const column = profile?.find((c) => c.header === name);
    const numeric = !mixed || file.encoding.isNumeric?.[index] !== false;
    // A model that reads a missing value lets a field be left blank; one that reads every cell as a number does not.
    const field: SignatureField = { name, label: labelOf(name), type: numeric ? "number" : "text", required: !mixed };
    if (numeric) {
      if (column?.kind === "numeric" && column.numeric) {
        const { min, max, median } = column.numeric;
        field.type = [min, max, median].every(Number.isInteger) ? "integer" : "number";
        field.min = min;
        field.max = max;
        field.default = median;
      }
    } else {
      const learned = categoriesOf(file, index);
      const seen = column?.categorical?.topValues.map((v) => String(v.value)) ?? [];
      const options = [...new Set([...learned, ...seen])].filter((value) => value !== "");
      if (options.length > 0 && options.length <= MAX_OPTIONS) {
        field.type = "category";
        field.options = options;
        field.default = options[0];
        const common = column?.categorical?.topValues[0]?.value;
        if (common !== undefined && options.includes(String(common))) field.typical = String(common);
      }
    }
    const edit = corrections?.fields?.[name];
    return edit ? { ...field, ...edit } : field;
  });
  if (!profile) findings.push({ id: "field-ranges-unknown", severity: "info", message: "The data the model was trained on could not be read, so the fields have no range and no starting value." });
  if (file.algorithm === "knn") findings.push({ id: "knn-holds-data", severity: "warning", message: "A k-nearest-neighbours model keeps its training rows inside itself, so anyone who opens the page can download them.", fix: "Deploy another algorithm if the training data must stay private." });

  return { signature: { version: 1, input: { kind: "tabular", fields }, outputs: [classicalOutput(file, corrections, findings)] }, findings, ready: !findings.some((f) => f.severity === "blocking") };
}

function classicalOutput(file: ClassicalModelFile, corrections: SignatureCorrections | undefined, findings: Finding[]): SignatureOutput {
  if (file.algorithm === "knn" && !findings.some((f) => f.id === "knn-holds-data")) findings.push({ id: "knn-holds-data", severity: "warning", message: "A k-nearest-neighbours model keeps its training rows inside itself, so anyone who opens the page can download them.", fix: "Deploy another algorithm if the training data must stay private." });
  if (file.task === "regression") return { kind: "number", name: file.targetColumn || "prediction", decimals: 4 };
  const recorded = corrections?.classNames ?? file.classes ?? [];
  if (file.algorithm.startsWith("svm") || file.algorithm === "adaboost") findings.push({ id: "ranking-scores", severity: "info", message: "This algorithm gives scores that rank the classes, not calibrated probabilities: read the percentages as strength, not chance." });
  return { kind: "classes", name: file.targetColumn || "prediction", labels: recorded.length === (file.classes?.length ?? recorded.length) ? recorded : (file.classes ?? recorded), form: "softmax", topK: DEFAULT_TOP_K };
}
