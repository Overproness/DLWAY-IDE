// Working out a model's signature from what the project already knows: the saved artifact, what the model's project asset
// records, the profile of the dataset it trained on, and whatever a person has corrected. Pure, and unit-tested for each
// kind of model and each missing fact.
//
// Every fact that could not be found becomes a finding, never a guess passed off as a fact: a finding is either blocking
// ("the output is unknown: say whether it is classes or a number") or a warning ("this model's feature names were not
// recorded"), and carries what to do about it.

import { describeChoice, readDecisionThreshold, thresholdForLabels } from "@/lib/ml/errors/decisionThreshold";
import type { ColumnProfile } from "@/lib/dataHub/eda";
import type { ColumnType } from "@/lib/ml/preprocessing/types";
import type { PrepInput, Lowered } from "../prep/lower";
import type { PrepTokenizer } from "../prep/tokenizer";
import type { ModelArtifactFile, ModelHeadInfo } from "@/lib/ml/modelArtifact";
import { embeddingRows, outputForms, type OutputForm } from "./topology";
import type {
  Finding,
  ModelSignature,
  ResolvedSignature,
  SignatureCorrections,
  SignatureField,
  SignatureInput,
  SignatureOutput,
} from "./types";

export interface ResolveInput {
  artifact: ModelArtifactFile;
  /** What the model's project asset records: `taskType`, `targetColumn`, `classNames`, `featureNames`. */
  metadata?: Record<string, unknown>;
  /** What the dataset the run trained on says about each of its columns. */
  profile?: ColumnProfile[];
  corrections?: SignatureCorrections;
  /** The model's preprocessing, written as a program: with it, a table model is asked for the raw columns, and a scaled target is given back in its own units. */
  prep?: {
    lowered?: Extract<Lowered, { ok: true }>;
    /** The profile of the raw table, for the ranges the fields start from. */
    rawProfile?: ColumnProfile[];
    /** How the text a text model reads was tokenised in the preparation, with the vocabulary it fitted. */
    tokenizer?: PrepTokenizer;
  };
}

/** How many classes a classification output lists by default. */
export const DEFAULT_TOP_K = 5;
export const DEFAULT_BINARY_THRESHOLD = 0.5;
/** The tokenizer a model without a recorded one is read with (lib/ml/preprocessing/textPreprocess.ts). */
const DEFAULT_TOKENIZER = { scheme: "hashing-v1", vocabSize: 10000 };
/** The schemes that turn a word into an id by hashing it into `vocabSize` ids, so a smaller `vocabSize` keeps every id inside a smaller table (`tokenizeWith` in runtime/prep.ts). */
const HASHING_SCHEMES = new Set(["hashing-v1", "wordpiece-hashing", "character"]);

/**
 * A tokenizer whose ids all fit the model's embedding table. A model that was never told its tokenizer is read with the default one (10,000 ids); a model with a 20-row table
 * given an id of 4,813 has no row for it, which ONNX Runtime refuses ("indices element out of data bounds") and TensorFlow.js answers with zeros. A hashing scheme is given the
 * table's size instead, so every id it makes is a row the model has; any other scheme that makes ids beyond the table is said so, because only the vocabulary's own ids are right.
 */
function tokenizerFitting<T extends { scheme: string; vocabSize: number }>(tokenizer: T, rows: number | null, findings: Finding[]): T {
  if (rows === null || tokenizer.vocabSize <= rows) return tokenizer;
  if (HASHING_SCHEMES.has(tokenizer.scheme) && rows >= 2) {
    findings.push({
      id: "tokenizer-larger-than-model",
      severity: "warning",
      message: `The tokenizer makes ids up to ${tokenizer.vocabSize - 1}, but the model's embedding table has ${rows} rows (ids 0 to ${rows - 1}). Typed text is turned into ids within the table instead.`,
      fix: "Train the model with the vocabulary size its tokenizer has, or prepare the text in PrepFlow so the model and its tokenizer agree.",
    });
    return { ...tokenizer, vocabSize: rows };
  }
  findings.push({
    id: "tokenizer-larger-than-model",
    severity: "warning",
    message: `The tokenizer's vocabulary has ${tokenizer.vocabSize} ids, but the model's embedding table has ${rows} rows. A word with an id beyond the table cannot be read by the model.`,
    fix: "Train the model with the vocabulary size its tokenizer has.",
  });
  return tokenizer;
}

const stringList = (value: unknown): string[] | undefined => (Array.isArray(value) && value.every((v) => typeof v === "string") && value.length > 0 ? (value as string[]) : undefined);

/** "sepal_length" → "Sepal length". */
export function labelOf(name: string): string {
  const spaced = name.replace(/[_\-.]+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").trim();
  return spaced ? spaced[0].toUpperCase() + spaced.slice(1) : name;
}

const isWhole = (n: number) => Number.isInteger(n);
/** A median of an even count is the mean of the two middle values, which floating point leaves as 0.5135000000000001: the form starts with 0.5135. */
const tidy = (n: number) => (Number.isFinite(n) ? Number(n.toPrecision(12)) : n);

// ── Input ────────────────────────────────────────────────────────────────────

export function fieldsFor(names: string[], profile: ColumnProfile[] | undefined, corrections: SignatureCorrections | undefined): SignatureField[] {
  return names.map((name) => {
    const column = profile?.find((c) => c.header === name);
    const field: SignatureField = { name, label: labelOf(name), type: "number", required: true };
    if (column?.kind === "numeric" && column.numeric) {
      const { min, max, median } = column.numeric;
      field.type = [min, max, median].every(isWhole) ? "integer" : "number";
      field.min = min;
      field.max = max;
      field.default = tidy(median);
    } else if (column?.kind === "boolean") {
      field.type = "boolean";
      field.default = false;
    }
    const edit = corrections?.fields?.[name];
    return edit ? { ...field, ...edit } : field;
  });
}

/** One raw column as a field: what it holds, the categories it takes where the preprocessing knows them, and the range it was seen in. */
export function rawField(input: PrepInput, profile: ColumnProfile[] | undefined, corrections: SignatureCorrections | undefined): SignatureField {
  const column = profile?.find((c) => c.header === input.name);
  const field: SignatureField = { name: input.name, label: labelOf(input.name), type: "text", required: !input.optional };
  const kind: ColumnType = input.type;
  if (kind === "float64" || kind === "int64") {
    const stats = column?.kind === "numeric" ? column.numeric : undefined;
    field.type = kind === "int64" || (stats && [stats.min, stats.max, stats.median].every(isWhole)) ? "integer" : "number";
    if (stats) {
      field.min = stats.min;
      field.max = stats.max;
      // Where the preprocessing fills a blank, a blank is left to it: that is what the model was trained with.
      if (!input.optional) field.default = tidy(stats.median);
    }
  } else if (kind === "boolean") {
    field.type = "boolean";
    field.default = false;
  } else if (kind === "datetime") {
    field.type = "date";
  } else if (input.options && input.options.length > 0) {
    field.type = "category";
    field.options = input.options;
    const common = column?.categorical?.topValues[0]?.value;
    if (common !== undefined && input.options.includes(String(common))) field.typical = String(common);
  }
  const edit = corrections?.fields?.[input.name];
  return edit ? { ...field, ...edit } : field;
}

function imageInput(shape: number[], findings: Finding[], scale: "0..1" | "-1..1" = "0..1"): SignatureInput {
  // Height and width are the first two dimensions larger than 1, as Deployment's image preprocessing reads them.
  const sized = shape.filter((d) => d > 1);
  const [height, width] = sized.length >= 2 ? [sized[0], sized[1]] : [224, 224];
  const last = shape[shape.length - 1];
  const channels = (last === 1 || last === 3 || last === 4 ? last : 3) as 1 | 3 | 4;
  if (shape.length !== 3 || ![1, 3, 4].includes(last)) {
    findings.push({
      id: "image-size-guessed",
      severity: "warning",
      message: `The model's input shape is [${shape.join(", ")}], not height × width × channels, so the picture size was guessed as ${height} × ${width} with ${channels} channel${channels === 1 ? "" : "s"}.`,
      fix: "Check the size against the model's Input layer.",
    });
  }
  return { kind: "image", height, width, channels, fit: "stretch", scale };
}

function resolveInput(input: ResolveInput, findings: Finding[]): SignatureInput {
  const { artifact, metadata, profile, corrections } = input;
  const modality = corrections?.modality?.input ?? artifact.modality.input;

  if (artifact.encoder) return { kind: "encoded", source: artifact.encoder.kind, encoder: artifact.encoder };

  const shape = artifact.inputShape;
  switch (modality) {
    case "tabular": {
      const recorded = artifact.featureNames?.length ? artifact.featureNames : stringList(metadata?.featureNames);
      const width = shape.length === 1 ? shape[0] : (recorded?.length ?? 0);
      let names = recorded;
      if (!names) {
        names = Array.from({ length: Math.max(width, 1) }, (_, i) => `feature_${i}`);
        findings.push({
          id: "feature-names-missing",
          severity: "warning",
          message: "The model did not record what its input columns are called, so they are named feature_0, feature_1… in the order it takes them.",
          fix: "Train it again from the Model Builder, which records the columns, or rename the fields here.",
        });
      } else if (width > 0 && names.length !== width) {
        findings.push({
          id: "feature-count-mismatch",
          severity: "blocking",
          message: `The model records ${names.length} input column${names.length === 1 ? "" : "s"} but takes ${width} number${width === 1 ? "" : "s"}, so a form cannot be built for it.`,
          fix: "Train it again so the columns and the model agree.",
        });
      }
      const prep = input.prep?.lowered && corrections?.inputs !== "features" ? { lowered: input.prep.lowered, rawProfile: input.prep.rawProfile } : undefined;
      if (prep) {
        findings.push({
          id: "raw-inputs",
          severity: "info",
          message: `Visitors enter the values as they are in your data (${prep.lowered.inputs.map((i) => i.name).join(", ")}). The preparation the model was trained with, ${prep.lowered.program.steps.length} step${prep.lowered.program.steps.length === 1 ? "" : "s"}, travels with it.`,
        });
        if (!prep.rawProfile) {
          findings.push({
            id: "field-ranges-unknown",
            severity: "info",
            message: "No profile of the raw table was found, so the fields are plain values with no range.",
          });
        }
        return { kind: "tabular", fields: prep.lowered.inputs.map((i) => rawField(i, prep.rawProfile, corrections)), prep: prep.lowered.program };
      }
      if (!profile) {
        findings.push({
          id: "field-ranges-unknown",
          severity: "info",
          message: "No profile of the training data was found, so the fields are plain numbers with no range and no starting value.",
        });
      }
      return { kind: "tabular", fields: fieldsFor(names, profile, corrections) };
    }
    case "image":
      return imageInput(shape, findings, corrections?.scale);
    case "text": {
      // The scheme the preparation tokenised the text with, with the vocabulary it fitted, is what the model was trained on; a model that only recorded the scheme's name has not recorded the vocabulary.
      const fitted = input.prep?.tokenizer && (!artifact.tokenizer || artifact.tokenizer.scheme === input.prep.tokenizer.scheme) ? input.prep.tokenizer : undefined;
      if (fitted) {
        findings.push({ id: "tokenizer-from-preparation", severity: "info", message: `Typed text is turned into numbers the way the preparation did it: the "${fitted.scheme}" scheme${fitted.vocab ? `, with its vocabulary of ${Object.keys(fitted.vocab).length} words` : ""}.` });
        return {
          kind: "text",
          maxLength: shape[0] || fitted.sequenceLength || 128,
          tokenizer: tokenizerFitting({ scheme: fitted.scheme, vocabSize: fitted.vocabSize, ...(fitted.vocab ? { vocab: fitted.vocab } : {}) }, embeddingRows(artifact.topology), findings),
        };
      }
      if (!artifact.tokenizer) {
        findings.push({
          id: "tokenizer-not-recorded",
          severity: "warning",
          message: "The tokenizer this model was trained with was not recorded. Typed text is turned into numbers with DLWAY's default scheme, which only gives sensible answers if training used the same one.",
          fix: "Prepare the text in PrepFlow so the scheme is recorded, or treat answers with care.",
        });
      }
      return { kind: "text", maxLength: shape[0] || 128, tokenizer: tokenizerFitting(artifact.tokenizer ?? DEFAULT_TOKENIZER, embeddingRows(artifact.topology), findings) };
    }
    case "audio":
      findings.push({
        id: "audio-unsupported",
        severity: "blocking",
        message: "Audio input is not supported for models trained in DLWAY yet.",
        fix: "Deploy a pretrained Hugging Face speech model instead.",
      });
      return { kind: "audio", sampleRate: 16000, seconds: Math.max(1, Math.round((shape[0] || 16000) / 16000)) };
    default:
      findings.push({
        id: "input-unknown",
        severity: "blocking",
        message: "The model's input could not be told from its layers, so there is nothing to build a form from.",
        fix: "Say whether it takes a table row, a picture or text.",
      });
      return { kind: "tensor", shape, dtype: "float32" };
  }
}

// ── Output ───────────────────────────────────────────────────────────────────

/** Labels for a classification output, or class_0, class_1… with a warning when there are none that fit. */
export function labelsFor(recorded: string[] | undefined, units: number | null, id: string, what: string, findings: Finding[]): string[] {
  const expected = units === null ? recorded?.length ?? 0 : units === 1 ? 2 : units;
  if (recorded && (units === null || recorded.length === expected)) return recorded;
  const count = Math.max(expected, 2);
  findings.push({
    id,
    severity: "warning",
    message: recorded
      ? `${what} lists ${recorded.length} class name${recorded.length === 1 ? "" : "s"} but answers with ${expected}, so the classes are named class_0, class_1…`
      : `${what} did not record its class names, so the classes are named class_0, class_1…`,
    fix: "Say what the classes are called, or train it again from a dataset that records them.",
  });
  return Array.from({ length: count }, (_, i) => `class_${i}`);
}

/** How a target that was scaled for training is given back in its own units, when the preprocessing is known and the scaling can be undone. */
function inverseFor(target: string | undefined, prep: ResolveInput["prep"]): { inverse?: { mul: number; add: number } } {
  const inverse = target ? prep?.lowered?.inverse[target] : undefined;
  return inverse ? { inverse } : {};
}

function headOutput(head: ModelHeadInfo, form: OutputForm | undefined, findings: Finding[], prep: ResolveInput["prep"]): SignatureOutput {
  const name = head.name;
  if (head.taskType === "regression") return { kind: "number", name, decimals: 4, ...inverseFor(head.targetColumn, prep) };
  const labels = labelsFor(head.classNames, head.taskType === "binary" ? 1 : (form?.units ?? null), `labels-${name}`, `The "${name}" output`, findings);
  if (head.taskType === "binary" || form?.units === 1) return { kind: "binary", name, labels: [labels[0], labels[1]], threshold: DEFAULT_BINARY_THRESHOLD };
  return { kind: "classes", name, labels, form: formOf(form), topK: DEFAULT_TOP_K };
}

function formOf(form: OutputForm | undefined): "softmax" | "sigmoid" | "logits" {
  if (!form || form.activation === "softmax" || form.activation === null) return "softmax";
  return form.activation === "sigmoid" ? "sigmoid" : "logits";
}

function resolveOutputs(input: ResolveInput, findings: Finding[]): SignatureOutput[] {
  const { artifact, metadata, corrections } = input;
  const forms = outputForms(artifact.topology);
  const heads = artifact.heads ?? [];

  if (heads.length > 1) {
    if (forms.length > 0 && forms.length !== heads.length) {
      findings.push({
        id: "output-count-mismatch",
        severity: "blocking",
        message: `The model's record lists ${heads.length} outputs but its layers have ${forms.length}.`,
        fix: "Train it again so the record and the model agree.",
      });
    }
    return heads.map((head, i) => headOutput(head, forms[i], findings, input.prep));
  }

  const form = forms[0];
  const kind = corrections?.modality?.output ?? artifact.modality.output;
  // The column the model predicts: what it recorded, or, when it recorded none and the preprocessing it was trained behind has exactly one target, that one.
  const targets = input.prep?.lowered?.targets ?? [];
  const targetColumn = typeof metadata?.targetColumn === "string" && metadata.targetColumn.trim() ? metadata.targetColumn.trim() : targets.length === 1 ? targets[0] : undefined;
  const name = targetColumn ?? "prediction";
  const recorded = corrections?.classNames ?? artifact.classNames ?? stringList(metadata?.classNames);

  switch (kind) {
    case "classification": {
      const binary = form?.units === 1;
      const labels = labelsFor(recorded, binary ? 1 : (form?.units ?? null), "labels-missing", "The model", findings);
      return binary
        ? [{ kind: "binary", name, labels: [labels[0], labels[1]], threshold: DEFAULT_BINARY_THRESHOLD }]
        : [{ kind: "classes", name, labels, form: formOf(form), topK: DEFAULT_TOP_K }];
    }
    case "regression":
      return [{ kind: "number", name, decimals: 4, ...inverseFor(targetColumn, input.prep) }];
    case "text":
      findings.push({
        id: "text-output-ids",
        severity: "warning",
        message: "No vocabulary was recorded for this model's text output, so it is shown as token numbers, not words.",
      });
      return [{ kind: "text", name }];
    case "image":
      return [{ kind: "image", name }];
    default: {
      // Say what the layers suggest, but never pick for the person.
      const suggestion = !form ? "" : form.activation === "softmax" || (form.units ?? 0) > 1 ? " Its last layer looks like a classifier." : form.units === 1 ? " Its last layer is a single unit, which looks like a number or a yes/no." : "";
      findings.push({
        id: "output-unknown",
        severity: "blocking",
        message: `The model's output could not be told from its layers.${suggestion}`,
        fix: "Say whether it answers with classes or a number.",
      });
      return [{ kind: "tensor", name }];
    }
  }
}

/** Works out a model's signature, and lists what could not be told. */
export function resolveSignature(input: ResolveInput): ResolvedSignature {
  const findings: Finding[] = [];
  const signature: ModelSignature = { version: 1, input: resolveInput(input, findings), outputs: applyDecisionThreshold(resolveOutputs(input, findings), input.metadata, findings) };
  return { signature, findings, ready: !findings.some((f) => f.severity === "blocking") };
}

/** The cut-off chosen in error analysis (lib/ml/errors/decisionThreshold.ts), on the one two-class output it can be about. A page setting (App → Results) still wins over it. */
function applyDecisionThreshold(outputs: SignatureOutput[], metadata: Record<string, unknown> | undefined, findings: Finding[]): SignatureOutput[] {
  const choice = readDecisionThreshold(metadata);
  if (!choice) return outputs;
  const twoClass = outputs.filter((o) => o.kind === "binary" || (o.kind === "classes" && o.labels.length === 2));
  if (twoClass.length !== 1) return outputs;
  const target = twoClass[0];
  if (target.kind !== "binary") {
    findings.push({
      id: "decision-threshold-advice",
      severity: "info",
      message: `Error analysis chose the cut-off ${describeChoice(choice)}, but this model answers with two scores and the page names the larger, so the cut-off is advice here. A model with one output (a sigmoid) takes a cut-off.`,
    });
    return outputs;
  }
  const threshold = thresholdForLabels(choice, target.labels);
  if (threshold === null) {
    findings.push({ id: "decision-threshold-class", severity: "warning", message: `Error analysis chose a cut-off for “${choice.positiveClass}”, which is not one of this model's classes (${target.labels.join(", ")}), so 0.50 is used.` });
    return outputs;
  }
  findings.push({ id: "decision-threshold", severity: "info", message: `Uses the cut-off ${describeChoice(choice)}. A setting under App → Results wins over it; the Errors tab can clear it.` });
  return outputs.map((o) => (o === target ? { ...target, threshold } : o));
}
