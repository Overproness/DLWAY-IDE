// A design as a TensorFlow.js script for Node (M6, D6): the training code the Studio runs, unchanged, with the few helpers the Studio gives a run written beside it (the rows, progress,
// seeding, saving). It trains with @tensorflow/tfjs-node when that is installed and with the plain JavaScript build otherwise. Table data only: pictures and paged datasets are read by the
// Studio itself.

import { generateTFJSCode } from "@/components/studio/builder/tfCodeGenerator";
import { isClassicalGraph } from "@/components/studio/builder/classicalCodeGenerator";
import type { BuilderNodeData, Connection, SharedDataset, TrainingSettings } from "@/components/studio/builder/types";
import { datasetCsv } from "./keras";

export type NodeExport = { ok: true; filename: string; files: { path: string; bytes: Uint8Array }[] } | { ok: false; reason: string };

const TFJS = "4.22.0";

/** Everything the generated code expects around it. Plain JavaScript, no dependency but TensorFlow.js. */
const RUNTIME = String.raw`import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let tf;
try {
  tf = await import("@tensorflow/tfjs-node");
} catch {
  tf = await import("@tensorflow/tfjs");
  console.log("(training on the plain JavaScript build: npm install @tensorflow/tfjs-node is much faster)");
}

const here = path.dirname(fileURLToPath(import.meta.url));

/** A CSV with a header row; quoted cells may hold commas, quotes and line breaks. */
function readCsv(file) {
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  const headers = rows.shift() ?? [];
  const records = rows.filter((r) => r.some((v) => v !== "")).map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""])));
  return { headers, records };
}

/** The Studio's seeded generator (mulberry32), so a seeded run draws the same numbers. */
function seeded(seed) {
  let a = Number(seed) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function save(model, folder) {
  fs.mkdirSync(folder, { recursive: true });
  await model.save(tf.io.withSaveHandler(async (artifacts) => {
    const data = Array.isArray(artifacts.weightData) ? Buffer.concat(artifacts.weightData.map((part) => Buffer.from(part))) : Buffer.from(artifacts.weightData);
    fs.writeFileSync(path.join(folder, "weights.bin"), data);
    fs.writeFileSync(path.join(folder, "model.json"), JSON.stringify({ format: "layers-model", generatedBy: "DLWAY", modelTopology: artifacts.modelTopology, weightsManifest: [{ paths: ["weights.bin"], weights: artifacts.weightSpecs }] }));
    return { modelArtifactsInfo: { dateSaved: new Date(), modelTopologyType: "JSON" } };
  }));
  console.log("Saved the model to " + path.relative(here, folder));
}

const results = [];
const dlway = {
  reportMetrics(metrics) {
    results.push(metrics);
    if (metrics?.kind === "epoch") {
      const shown = ["loss", "accuracy", "valLoss", "valAccuracy"].filter((k) => typeof metrics[k] === "number").map((k) => k + "=" + metrics[k].toFixed(4));
      console.log("Epoch " + metrics.epoch + "/" + metrics.totalEpochs + ": " + shown.join(" "));
    } else if (metrics?.kind !== "xray" && metrics?.kind !== "batch") console.log(JSON.stringify(metrics));
  },
  seedRandom(seed) { Math.random = seeded(seed); },
  saveModel: async (model, name) => save(model, path.join(here, "out", String(name).replace(/[^\w.-]+/g, "_"))),
  saveCheckpoint: async () => {},
  loadCheckpoint: async () => null,
  loadModelArtifact: async () => null,
};

const dataFile = process.argv[2] ?? path.join(here, "data.csv");
const { headers: dataHeaders, records: hubData } = readCsv(dataFile);
if (hubData.length === 0) throw new Error(dataFile + " has no rows");
`;

/** `data` is the table's own CSV, for a dataset whose rows the page does not hold (lib/export/wholeTableFile.ts): `dataset` is then the stand-in with its columns and classes and no rows. */
export function buildNodeExport(input: { nodes: BuilderNodeData[]; connections: Connection[]; dataset: SharedDataset; training: Partial<TrainingSettings> & { seed?: number }; name: string; data?: { bytes: Uint8Array } }): NodeExport {
  const { nodes, connections, dataset, training, name } = input;
  if (isClassicalGraph(nodes)) return { ok: false, reason: "The Node script is for neural networks. For a classical model, export the scikit-learn script." };
  if (dataset.headers.includes("media_ref") || nodes.some((n) => n.type === "text_encoder" || n.type.startsWith("hf_"))) return { ok: false, reason: "The Node script reads a table of numbers and labels. Pictures and encoder models are read by the Studio itself: export the PyTorch script." };
  const code = generateTFJSCode(nodes, connections, dataset, {
    modelName: training.modelName ?? name,
    epochs: training.epochs,
    batchSize: training.batchSize,
    shuffle: training.shuffle,
    ...(training.seed !== undefined ? { seed: training.seed } : {}),
    earlyStopping: { enabled: !!training.earlyStoppingEnabled, patience: training.earlyStoppingPatience },
  })
    // As the Studio's worker does: TensorFlow.js is already loaded (as `tf`, above).
    .replace(/(?:const|let|var)\s+\w+\s*=\s*require\(['"](?:@tensorflow\/tfjs|@tensorflow\/tfjs-core)['"]\)\s*;?/gm, "");
  if (/dlway\.(datasetBatches|loadImageTensor|pull)\b/.test(code)) return { ok: false, reason: "This design reads its data in a way only the Studio can (pages or pictures). Export the PyTorch script." };
  const script = [
    `// ${name.replace(/[\r\n]+/g, " ")}: a TensorFlow.js training script written by DLWAY.`,
    "//   npm install",
    "//   node train.mjs [data.csv]",
    "",
    RUNTIME,
    `const dataName = ${JSON.stringify(dataset.name)};`,
    "",
    "// ─── The training code, as the Studio runs it ───────────────────────────────",
    "await (async () => {",
    code,
    "})();",
    'fs.mkdirSync(path.join(here, "out"), { recursive: true });',
    'fs.writeFileSync(path.join(here, "out", "results.json"), JSON.stringify(results, null, 2));',
    "",
  ].join("\n");
  const pkg = { name: "dlway-training", private: true, type: "module", scripts: { train: "node train.mjs" }, dependencies: { "@tensorflow/tfjs": `^${TFJS}` }, optionalDependencies: { "@tensorflow/tfjs-node": `^${TFJS}` } };
  const readme = [`# ${name}`, "", "A TensorFlow.js script written by DLWAY: the same training code the Studio runs, on Node.", "", "```sh", "npm install", "node train.mjs            # or: node train.mjs other-data.csv", "```", "", "It writes `out/results.json` and, when the design saves its model, the model as TensorFlow.js files under `out/`.", ""].join("\n");
  const encoder = new TextEncoder();
  return {
    ok: true,
    filename: "train.mjs",
    files: [
      { path: "train.mjs", bytes: encoder.encode(script) },
      { path: "data.csv", bytes: input.data ? input.data.bytes : encoder.encode(datasetCsv(dataset)) },
      { path: "package.json", bytes: encoder.encode(`${JSON.stringify(pkg, null, 2)}\n`) },
      { path: "README.md", bytes: encoder.encode(readme) },
    ],
  };
}
