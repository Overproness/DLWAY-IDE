// A design as a TensorFlow/Keras (or, for a classical model, scikit-learn) script that runs on its own (M6, §3.3): the code the kernel target generates, told to read a file beside itself and
// to install nothing, with the data as CSV and pinned requirements. TensorFlow is in maintenance mode; the PyTorch script is the recommended export, and the README says so.

import type { BuilderNodeData, Connection, SharedDataset, TrainingSettings } from "@/components/studio/builder/types";
import { isClassicalGraph } from "@/components/studio/builder/classicalCodeGenerator";
import { WEIGHTED_LAYER_TYPES } from "@/components/studio/builder/layerRegistry";
import { generatePythonModelCode } from "@/components/studio/builder/pythonCodeGenerator";
import { zipSync } from "fflate";
import { npyFloat32Bytes } from "@/lib/dataHub/npyWriter";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { weightsOfArtifact } from "@/lib/portable/weights/convert";
import { PYTHON_PINS } from "@/lib/deploy/targets/python/pins";

export interface KerasExport {
  filename: string;
  script: string;
  /** A file with a `blob` is read from the browser's disk, a piece at a time (the data file of a table too big for the page's memory): `bytes` is then empty. */
  files: { path: string; bytes: Uint8Array; blob?: Blob }[];
}

const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function datasetCsv(dataset: SharedDataset): string {
  const rows = dataset.records as Record<string, unknown>[];
  return [dataset.headers.map(csvCell).join(","), ...rows.map((row) => dataset.headers.map((header) => csvCell(row[header])).join(","))].join("\n") + "\n";
}

/** The layers whose weights mean the same in TensorFlow.js and Keras 3. Recurrent layers do not (TF.js's hard sigmoid is another curve), so their weights are not carried. */
const CARRIED = new Set(["dense", "embedding", "conv1d", "conv2d", "conv3d", "conv1d_transpose", "conv2d_transpose", "depthwise_conv2d", "separable_conv2d", "batch_norm", "layer_norm"]);

/** Why the weights of a trained model cannot go into the Keras script of this design, or null. */
export function kerasWeightsRefusal(nodes: BuilderNodeData[]): string | null {
  if (isClassicalGraph(nodes)) return "A classical model is fitted again by the script; it has no weights to carry.";
  const other = [...new Set(nodes.filter((n) => WEIGHTED_LAYER_TYPES.has(n.type) && !CARRIED.has(n.type)).map((n) => n.type.replace(/_/g, " ")))];
  return other.length ? `The Keras export carries weights for dense, convolution, embedding and normalisation layers only, not ${other.join(", ")}. Use the PyTorch script for these.` : null;
}

/** The weights as weights.npz: one array per weight, named after its layer with its place among that layer's weights, which is Keras's own order. */
export function kerasWeights(artifact: ModelArtifactFile): Uint8Array {
  const { specs, data } = weightsOfArtifact(artifact);
  const place = new Map<string, number>();
  const files: Record<string, Uint8Array> = {};
  let offset = 0;
  for (const spec of specs) {
    if (spec.dtype && spec.dtype !== "float32") throw new Error(`The weight ${spec.name} is ${spec.dtype}, and the Keras export carries float32 weights only.`);
    const length = spec.shape.reduce((a, b) => a * b, 1);
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const values = new Float32Array(bytes.slice(offset, offset + length * 4).buffer);
    offset += length * 4;
    const layer = spec.name.slice(0, spec.name.lastIndexOf("/"));
    const index = place.get(layer) ?? 0;
    place.set(layer, index + 1);
    files[`${layer}#${index}.npy`] = npyFloat32Bytes(values, spec.shape);
  }
  return zipSync(files, { level: 0 });
}

/** `data` is the table's own file, for a dataset whose rows the page does not hold (lib/export/wholeTableFile.ts): `dataset` is then the stand-in with its columns and classes and no rows, and the script reads this file. */
export function buildKerasExport(input: { nodes: BuilderNodeData[]; connections: Connection[]; dataset: SharedDataset; training: Partial<TrainingSettings>; name: string; weights?: ModelArtifactFile; data?: { file: string; bytes: Uint8Array; blob?: Blob } }): KerasExport {
  const { nodes, connections, dataset, training, name } = input;
  const dataFile = input.data?.file ?? "data.csv";
  const classical = isClassicalGraph(nodes);
  const stem = name.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_|_$/g, "") || "model";
  const generated = generatePythonModelCode(
    nodes,
    connections,
    dataset,
    {
      epochs: training.epochs,
      batchSize: training.batchSize,
      shuffle: training.shuffle,
      modelName: stem,
      earlyStopping: training.earlyStoppingEnabled ? { enabled: true, patience: training.earlyStoppingPatience } : undefined,
    } as never,
    { standalone: true, dataFile },
  );
  const filename = classical ? `${stem}_sklearn.py` : `${stem}_keras.py`;
  const requirements = classical
    ? ["numpy>=1.26,<3", "pandas>=2.1,<3", "scikit-learn>=1.4,<2", "joblib>=1.3", "pyarrow>=15", ""]
    : [`tensorflow==${PYTHON_PINS.tensorflow}`, "numpy>=1.26,<3", "pandas>=2.1,<3", "scikit-learn>=1.4,<2", "pyarrow>=15", ""];
  const readme = [
    `# ${name}`,
    "",
    classical ? `A scikit-learn script written by DLWAY. Its data is \`${dataFile}\` beside it.` : `A TensorFlow/Keras script written by DLWAY. Its data is \`${dataFile}\` beside it. TensorFlow is in maintenance mode: the PyTorch script is the recommended export.`,
    "",
    "```sh",
    "pip install -r requirements.txt",
    `python ${filename}            # or: python ${filename} other-${dataFile}`,
    "```",
    "",
    "The classes are numbered in sorted order and, without a `split` column, 20% of the rows are held out with scikit-learn's own generator (seed 42), so the numbers can differ from the Studio's, which holds rows out its own way.",
    "",
  ];
  const encoder = new TextEncoder();
  let weights: Uint8Array | undefined;
  if (input.weights) {
    const refusal = kerasWeightsRefusal(nodes);
    if (refusal) throw new Error(refusal);
    weights = kerasWeights(input.weights);
    readme.splice(readme.length - 1, 0, "", `\`weights.npz\` holds the weights the model was trained to in DLWAY; the script loads them. To only score them: \`DLWAY_EPOCHS=0 python ${filename}\`.`);
  }
  return {
    filename,
    script: generated.code,
    files: [
      { path: filename, bytes: encoder.encode(generated.code) },
      input.data ? { path: dataFile, bytes: input.data.bytes, ...(input.data.blob ? { blob: input.data.blob } : {}) } : { path: dataFile, bytes: encoder.encode(datasetCsv(dataset)) },
      { path: "requirements.txt", bytes: encoder.encode(requirements.join("\n")) },
      { path: "README.md", bytes: encoder.encode(readme.join("\n")) },
      ...(weights ? [{ path: "weights.npz", bytes: weights }] : []),
    ],
  };
}
