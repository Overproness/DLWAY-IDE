// A TensorFlow.js model that was made somewhere else, brought in to be deployed: its `model.json` and weight files (or the zip Teachable Machine gives), with the labels file where there is one.
// It is read the way a saved model is, turned into the artifact a run keeps, and from there it is any other model: the signature is read from what the file says, and what it cannot say
// (what the columns are called, what the classes are, how pixels are scaled) is left for the person to complete in the Inputs section, where every correction is kept on the deployment.

import type * as TfNamespace from "@tensorflow/tfjs";
import { serializeModelArtifact, type ModelArtifactFile, type ModelArtifactModality } from "@/lib/ml/modelArtifact";
import { readTopology } from "../onnx/export";
import type { SignatureCorrections } from "../signature/types";
import { parseLabels } from "./labels";

type Tf = typeof TfNamespace;

/** A file the person picked: its name, and what is in it. */
export interface PickedFile {
  name: string;
  bytes: Uint8Array;
}

export type TfjsImport =
  | {
      ok: true;
      artifact: ModelArtifactFile;
      /** What the file did not say and the person may want to know. */
      notes: string[];
      /** What to put on the deployment so the page asks for the right things (how pixels are scaled, for Teachable Machine). */
      corrections: SignatureCorrections;
      source: "tfjs" | "teachable-machine";
    }
  | { ok: false; reason: string };

const baseName = (path: string) => path.replace(/\\/g, "/").split("/").pop() ?? path;

/** Zips among the picked files are opened, so Teachable Machine's download can be given as it is. */
export async function expandZips(files: PickedFile[]): Promise<PickedFile[]> {
  const out: PickedFile[] = [];
  for (const file of files) {
    if (!/\.zip$/i.test(file.name)) {
      out.push(file);
      continue;
    }
    const { unzipSync } = await import("fflate");
    for (const [path, bytes] of Object.entries(unzipSync(file.bytes))) if (!path.endsWith("/")) out.push({ name: baseName(path), bytes });
  }
  return out;
}

interface ModelJson {
  format?: string;
  modelTopology?: { model_config?: unknown } & Record<string, unknown>;
  weightsManifest?: { paths: string[]; weights: TfNamespace.io.WeightsManifestEntry[] }[];
}

interface TeachableMetadata {
  packageName?: string;
  modelName?: string;
  labels?: unknown;
  imageSize?: number;
}

function parseJson<T>(file: PickedFile): T | null {
  try {
    return JSON.parse(new TextDecoder().decode(file.bytes)) as T;
  } catch {
    return null;
  }
}

/** The last layer of a model, to tell classes from a number. */
function outputKind(topology: unknown): { kind: "classification" | "regression" | "unknown"; units: number | null } {
  try {
    const read = readTopology(topology);
    const last = read.className === "Sequential" ? read.layers[read.layers.length - 1]?.spec : read.layers.find((l) => l.spec.name === read.outputs[0]?.layer)?.spec;
    if (!last || last.className !== "Dense") return { kind: "unknown", units: null };
    const units = typeof last.config.units === "number" ? last.config.units : null;
    const activation = String(last.config.activation ?? "linear");
    if (activation === "softmax" || activation === "sigmoid") return { kind: "classification", units };
    return { kind: units === 1 ? "regression" : "unknown", units };
  } catch {
    return { kind: "unknown", units: null };
  }
}

/** Reads a TensorFlow.js layers model from the files that were picked. Never throws for a file that is not what it should be: that is an answer, with the reason. */
export async function readTfjsModel(picked: PickedFile[], tf: Tf): Promise<TfjsImport> {
  const files = await expandZips(picked);
  const modelFile = files.find((f) => baseName(f.name).toLowerCase() === "model.json") ?? files.find((f) => /\.json$/i.test(f.name) && parseJson<ModelJson>(f)?.modelTopology);
  if (!modelFile) return { ok: false, reason: "No model.json was among the files. Pick the model.json of the model, with the .bin files beside it." };
  const json = parseJson<ModelJson>(modelFile);
  if (!json?.modelTopology) return { ok: false, reason: `${baseName(modelFile.name)} is not a TensorFlow.js model: it has no modelTopology.` };
  if (json.format === "graph-model") return { ok: false, reason: "This is a TensorFlow.js graph model (converted from a SavedModel), which DLWAY cannot read the layers of. A layers model (made with Keras or TensorFlow.js) can be deployed." };
  const manifest = json.weightsManifest ?? [];
  const weightSpecs = manifest.flatMap((group) => group.weights);
  const chunks: Uint8Array[] = [];
  for (const group of manifest) {
    for (const path of group.paths) {
      const shard = files.find((f) => baseName(f.name) === baseName(path));
      if (!shard) return { ok: false, reason: `The weight file ${baseName(path)} was not among the files. Pick it together with model.json.` };
      chunks.push(shard.bytes);
    }
  }
  const weightData = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    weightData.set(chunk, at);
    at += chunk.length;
  }

  // Keras's own converter wraps the model's layers in `model_config`.
  const topology = (json.modelTopology.model_config ?? json.modelTopology) as object;
  let model: TfNamespace.LayersModel;
  try {
    model = await tf.loadLayersModel(tf.io.fromMemory({ modelTopology: topology, weightSpecs, weightData: weightData.slice().buffer as ArrayBuffer }));
  } catch (error) {
    return { ok: false, reason: `TensorFlow.js could not load this model: ${error instanceof Error ? error.message : String(error)}` };
  }

  try {
    const metadataFile = files.find((f) => baseName(f.name).toLowerCase() === "metadata.json");
    const metadata = metadataFile ? parseJson<TeachableMetadata>(metadataFile) : null;
    const teachable = !!metadata?.packageName && /teachablemachine/i.test(metadata.packageName);
    const labelsFile = files.find((f) => /^labels?\.txt$/i.test(baseName(f.name)));
    const labels = parseLabels(Array.isArray(metadata?.labels) ? metadata.labels.map(String) : labelsFile ? new TextDecoder().decode(labelsFile.bytes) : null);

    const inputShape = (model.inputs[0]?.shape ?? []).filter((d): d is number => typeof d === "number");
    const first = model.layers[0]?.getClassName();
    const out = outputKind(topology);
    const notes: string[] = [];
    let input: ModelArtifactModality["input"] = "unknown";
    if (inputShape.length === 3 && [1, 3, 4].includes(inputShape[2])) input = "image";
    else if (inputShape.length === 1 && first !== "Embedding") input = "tabular";
    else if (first === "Embedding") notes.push("This model reads whole numbers, the ids of words, and the file does not say how a text is turned into them, so it is asked for as raw numbers. Say what it takes below if you know.");
    const output: ModelArtifactModality["output"] = out.kind;
    const classNames = labels && (out.units === null || labels.length === out.units || (out.units === 1 && labels.length === 2)) ? labels : undefined;
    if (labels && !classNames) notes.push(`The labels file lists ${labels.length} names and the model gives ${out.units} numbers, so the names were not used.`);
    if (!classNames && output === "classification") notes.push("The file does not name the classes. Name them in the Inputs section.");
    if (input === "tabular") notes.push("The file does not say what the columns of the table are called. Name them in the Inputs section, or leave them as numbered.");

    const corrections: SignatureCorrections = {};
    if (teachable && input === "image") {
      // Teachable Machine shows the model pictures with their values scaled to the range −1 to 1.
      corrections.scale = "-1..1";
      notes.push("Teachable Machine models read pixel values from -1 to 1, which is set. Change it in the Inputs section if this model was trained another way.");
    } else if (input === "image") notes.push("Pictures are scaled to 0 to 1. If the model was trained on -1 to 1 (many MobileNet-based models are), say so in the Inputs section.");

    const artifact = await serializeModelArtifact(model, {
      modelName: (metadata?.modelName || modelFile.name.replace(/\.json$/i, "") || "imported-model").toString().replace(/^model$/i, "imported-model"),
      kind: "model",
      modality: { input, output },
      ...(classNames ? { classNames } : {}),
    });
    return { ok: true, artifact, notes, corrections, source: teachable ? "teachable-machine" : "tfjs" };
  } catch (error) {
    return { ok: false, reason: `The model loaded but could not be kept: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    model.dispose();
  }
}
