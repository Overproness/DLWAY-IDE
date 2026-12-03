// What an ONNX file made elsewhere takes and gives, as a signature: read from the file where the file says it (the shape of an input, the operator that ends the model), and left as a
// finding where it does not (what the columns are called, what the classes are, how pixels were scaled), which the person completes in the Inputs section like any other model's.

import { DEFAULT_BINARY_THRESHOLD, DEFAULT_TOP_K, fieldsFor, labelsFor } from "../signature/resolve";
import type { Finding, ModelSignature, ResolvedSignature, SignatureCorrections, SignatureInput, SignatureOutput } from "../signature/types";
import type { OnnxFileInfo, OnnxIo } from "./onnxReader";

const known = (dim: number | string | null): dim is number => typeof dim === "number";

/** Whether an output's numbers are already probabilities: it ends in a Softmax, or it is what scikit-learn's converter calls the probabilities of a classifier (its Normalizer, or the scores of a tree ensemble that average the trees' votes). */
function givesProbabilities(info: OnnxFileInfo, name: string, op: string): boolean {
  if (op === "Softmax" || op === "Normalizer") return true;
  return info.producer === "skl2onnx" && /^(output_)?probabilit/i.test(name);
}

/** The sizes of an input or output after the first, which is the batch; null when one of them is not fixed. */
function sizes(io: OnnxIo): number[] | null {
  const rest = io.shape.slice(1);
  return rest.every(known) ? (rest as number[]) : null;
}

export function resolveOnnxSignature(info: OnnxFileInfo, corrections: SignatureCorrections = {}): ResolvedSignature {
  const findings: Finding[] = [];
  const block = (id: string, message: string, fix?: string) => findings.push({ id, severity: "blocking", message, fix });
  let input: SignatureInput = { kind: "tensor", shape: [1], dtype: "float32" };

  if (info.externalData) block("onnx-external-data", "The model keeps its weights in files beside it, which one file cannot carry.", "Export it again with the weights inside the file (PyTorch's exporter writes them beside it for a large model unless it is given external_data=False).");
  if (info.inputs.length === 0) block("input-unknown", "The model has no input that is not a weight.");
  else if (info.inputs.length > 1) block("onnx-several-inputs", `The model takes ${info.inputs.length} inputs (${info.inputs.map((i) => i.name).join(", ")}). A page or an app asks for one.`, "Export it with the one input a person gives.");
  const port = info.inputs[0];
  if (port && info.inputs.length === 1) {
    const rest = sizes(port);
    const batch = port.shape[0];
    if (port.type === "other") block("onnx-input-type", `The model's input is made of ${port.typeName} numbers, which this cannot give it. It reads 32-bit floats or whole numbers.`, "Export it with a float32 input.");
    else if (rest === null) block("onnx-input-size-open", `The model's input has a size that is not fixed (${port.shape.map((d) => (typeof d === "number" ? d : (d ?? "?"))).join(" × ")}), so there is nothing to build a form from.`, "Export it with fixed sizes (only the batch may be left open).");
    else if (known(batch) && batch > 1) block("onnx-batch-fixed", `The model was exported for batches of ${batch}, so it cannot answer one input at a time.`, "Export it with the batch left open, or set to 1.");
    else if (port.type === "float" && rest.length === 1) {
      const names = Array.from({ length: Math.max(rest[0], 1) }, (_, i) => `feature_${i}`);
      input = { kind: "tabular", fields: fieldsFor(names, undefined, corrections) };
      findings.push(
        { id: "feature-names-missing", severity: "warning", message: "A file does not say what its input columns are called, so they are named feature_0, feature_1… in the order the model takes them.", fix: "Rename how they are shown in the table below." },
        { id: "field-ranges-unknown", severity: "info", message: "No profile of the training data was found, so the fields are plain numbers with no range and no starting value." },
      );
    } else if (port.type === "float" && rest.length === 3 && [1, 3, 4].includes(rest[2])) {
      input = { kind: "image", height: rest[0], width: rest[1], channels: rest[2] as 1 | 3 | 4, fit: "stretch", scale: corrections.scale ?? "0..1", layout: "hwc" };
    } else if (port.type === "float" && rest.length === 3 && [1, 3, 4].includes(rest[0]) && rest[1] > 4 && rest[2] > 4) {
      input = { kind: "image", height: rest[1], width: rest[2], channels: rest[0] as 1 | 3 | 4, fit: "stretch", scale: corrections.scale ?? "0..1", layout: "chw" };
      findings.push({ id: "onnx-channels-first", severity: "info", message: `The model takes its pictures with the channels first (${rest.join(" × ")}), which is how PyTorch writes them. The page and the apps handle that.` });
    } else {
      input = { kind: "tensor", shape: rest, dtype: port.typeName };
      findings.push({
        id: "onnx-raw-input",
        severity: "warning",
        message: `The model takes ${port.type === "float" ? "numbers" : "whole numbers (ids)"} in the shape ${rest.join(" × ") || "of one number"}, which is not a table row or a picture, so it is asked for as raw numbers.`,
        fix: "That is for a developer: a page asks for the numbers as a list.",
      });
    }
    if (input.kind === "image") findings.push({ id: "onnx-scale-assumed", severity: "warning", message: "A file does not say how its pictures were scaled, so pixel values are scaled to 0 to 1.", fix: "If the model was trained on -1 to 1, say so under What it takes." });
  }

  const outputs: SignatureOutput[] = [];
  let namedClasses: boolean = false;
  for (const out of info.outputs) {
    const name = out.name || `output_${outputs.length}`;
    // A list of maps (what scikit-learn's converter writes for a classifier unless it is told not to) is not a tensor, and ONNX Runtime does not hand one back.
    if (out.typeName === "not a tensor") {
      const zipped = info.outputOps[out.name] === "ZipMap";
      block(
        "onnx-output-not-tensor",
        `The output "${name}" is ${zipped ? "a list of maps (the ZipMap that scikit-learn's converter adds to a classifier)" : "a sequence or a map"}, not an array of numbers, and ONNX Runtime does not hand that back.`,
        zipped ? "Convert the model again with the ZipMap off: skl2onnx.to_onnx(model, X[:1], options={id(model): {'zipmap': False}})." : "Export it again so that its outputs are arrays of numbers.",
      );
      outputs.push({ kind: "tensor", name });
      continue;
    }
    const rest = sizes(out);
    const op = info.outputOps[out.name] ?? "";
    if (out.type !== "float" || rest === null || rest.length !== 1) {
      outputs.push({ kind: "tensor", name });
      continue;
    }
    const units = rest[0];
    const recorded: string[] | undefined = namedClasses ? undefined : corrections.classNames;
    if (units === 1) {
      if (op === "Sigmoid") {
        const labels = labelsFor(recorded, 1, `labels-${name}`, `The "${name}" output`, findings);
        namedClasses ||= !!recorded;
        outputs.push({ kind: "binary", name, labels: [labels[0], labels[1]], threshold: DEFAULT_BINARY_THRESHOLD });
      } else outputs.push({ kind: "number", name, decimals: 4 });
      continue;
    }
    const labels = labelsFor(recorded, units, `labels-${name}`, `The "${name}" output`, findings);
    namedClasses ||= !!recorded;
    // Scores that end in a Softmax (or a Sigmoid), or that a classifier's converter calls probabilities, are probabilities; others are taken as raw scores unless the person says they are probabilities.
    const form = corrections.scores === "probabilities" ? (op === "Sigmoid" ? "sigmoid" : "softmax") : corrections.scores === "raw" ? "logits" : givesProbabilities(info, out.name, op) ? "softmax" : op === "Sigmoid" ? "sigmoid" : "logits";
    if (form === "logits" && !corrections.scores) {
      findings.push({ id: `onnx-scores-${name}`, severity: "info", message: `"${name}" does not end in a Softmax, so its numbers are taken as raw scores and made into probabilities here.`, fix: "If they are already probabilities, say so under What it gives." });
    }
    outputs.push({ kind: "classes", name, labels, form, topK: Math.min(DEFAULT_TOP_K, units) });
  }
  if (info.outputs.length === 0) block("output-unknown", "The model has no output.");

  const signature: ModelSignature = { version: 1, input, outputs };
  return { signature, findings, ready: !findings.some((f) => f.severity === "blocking") };
}
