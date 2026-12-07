// A TensorFlow.js model of a design, built the way the browser builds it, without running any generated code.
//
// A run that was trained somewhere else comes back as weights. To be a model the Web Studio can evaluate, explain and deploy it needs a TF.js topology
// to put them in, and the topology has to be the one the browser would have built from the same canvas: the same layers with the same names (a
// weighted layer is named after its node, which is what the IR's `parameters` and every warm start match weights by), in the same kind of model (a
// chain is a Sequential model, a branched graph is a functional one).
//
// The browser gets its layers by running text: components/studio/builder/tfCodeGenerator.ts writes `tf.layers.dense({ units: 8, ... })` and a worker
// runs it. The page's content security policy does not allow that here, and running text a project folder supplied would be wrong anyway. So this reads
// the very same text with a small parser that understands exactly what that generator writes (a factory name and an object of numbers, strings,
// booleans and arrays) and nothing else, then calls the factory itself. Nothing is evaluated, and a layer cannot differ from the browser's because
// the text is the browser's. A test builds every oracle graph both ways, and from the real generated script, and requires the same topology.

import type * as TfNamespace from "@tensorflow/tfjs";
import { ATTENTION_TYPES, tfLayers, topoSort } from "@/components/studio/builder/tfCodeGenerator";
import type { BuilderNodeData, Connection } from "@/components/studio/builder/types";
import type { ModelArtifactFile, ModelArtifactModality } from "@/lib/ml/modelArtifact";
import { inferModality } from "@/lib/ml/modalityHeuristics";
import type { Ir } from "../schema";
import { canonicalToTfjs, stableWeightName, tfjsToCanonical, weightsOfArtifact, type TfjsTensor } from "./convert";
import { toFloat32, type TensorMap } from "./safetensors";

type Tf = typeof TfNamespace;

export class TfModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TfModelError";
  }
}

// ── Reading the generator's layer text ──────────────────────────────────────

export interface LayerCall {
  /** The `tf.layers` factory, e.g. "dense" or "batchNormalization". */
  factory: string;
  config: Record<string, unknown> | undefined;
}

type Value = number | string | boolean | null | Value[] | { [key: string]: Value };

class Reader {
  at = 0;
  constructor(readonly text: string) {}

  private fail(what: string): never {
    throw new TfModelError(`cannot read the layer “${this.text.slice(0, 80)}”: ${what} at character ${this.at}`);
  }

  skip(): void {
    while (this.at < this.text.length && /\s/.test(this.text[this.at])) this.at++;
  }

  peek(): string {
    this.skip();
    return this.text[this.at] ?? "";
  }

  expect(char: string): void {
    if (this.peek() !== char) this.fail(`expected “${char}”`);
    this.at++;
  }

  match(re: RegExp): string | null {
    this.skip();
    const sticky = new RegExp(re.source, "y");
    sticky.lastIndex = this.at;
    const found = sticky.exec(this.text);
    if (!found) return null;
    this.at += found[0].length;
    return found[0];
  }

  string(): string {
    const quote = this.text[this.at];
    this.at++;
    let out = "";
    for (;;) {
      const char = this.text[this.at++];
      if (char === undefined) this.fail("a string that never ends");
      if (char === quote) return out;
      if (char !== "\\") {
        out += char;
        continue;
      }
      const escape = this.text[this.at++];
      if (escape === "u") {
        const hex = this.text.slice(this.at, this.at + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail("a bad \\u escape");
        out += String.fromCharCode(parseInt(hex, 16));
        this.at += 4;
      } else if (escape === "n") out += "\n";
      else if (escape === "t") out += "\t";
      else if (escape === "r") out += "\r";
      else if (escape === "\\" || escape === "'" || escape === '"' || escape === "/") out += escape;
      else this.fail(`an escape \\${escape ?? ""} it does not know`);
    }
  }

  value(): Value {
    const next = this.peek();
    if (next === "'" || next === '"') return this.string();
    if (next === "[") {
      this.at++;
      const items: Value[] = [];
      while (this.peek() !== "]") {
        items.push(this.value());
        if (this.peek() === ",") this.at++;
        else if (this.peek() !== "]") this.fail("expected “,” or “]”");
      }
      this.at++;
      return items;
    }
    if (next === "{") return this.object();
    // A wrapper (Bidirectional) holds a layer of its own.
    const inner = this.match(/tf\s*\.\s*layers\s*\.\s*[A-Za-z][A-Za-z0-9]*\s*\(/);
    if (inner) {
      const factory = /layers\s*\.\s*([A-Za-z][A-Za-z0-9]*)/.exec(inner)![1];
      const config = this.peek() === "{" ? this.object() : null;
      this.expect(")");
      return { __layer: factory, config } as { [key: string]: Value };
    }
    const number = this.match(/-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
    if (number !== null) return Number(number);
    const word = this.match(/[A-Za-z_$][\w$]*/);
    if (word === "true") return true;
    if (word === "false") return false;
    if (word === "null") return null;
    return this.fail(word ? `“${word}” is not a value it understands` : "a value it does not understand");
  }

  object(): { [key: string]: Value } {
    this.expect("{");
    const out: { [key: string]: Value } = {};
    while (this.peek() !== "}") {
      const quote = this.peek();
      const key = quote === "'" || quote === '"' ? this.string() : this.match(/[A-Za-z_$][\w$]*/);
      if (key === null) this.fail("expected a property name");
      this.expect(":");
      out[key] = this.value();
      if (this.peek() === ",") this.at++;
      else if (this.peek() !== "}") this.fail("expected “,” or “}”");
    }
    this.at++;
    return out;
  }
}

/** A layer as the code generator writes it (`tf.layers.dense({ units: 8 })`), read into its factory and settings. Anything else is refused. */
export function readLayerCall(text: string): LayerCall {
  const reader = new Reader(text);
  const head = reader.match(/tf\s*\.\s*layers\s*\.\s*([A-Za-z][A-Za-z0-9]*)\s*\(/);
  const factory = head ? /layers\s*\.\s*([A-Za-z][A-Za-z0-9]*)/.exec(head)![1] : null;
  if (!factory) throw new TfModelError(`cannot read the layer “${text.slice(0, 80)}”: it is not a call of a tf.layers factory`);
  let config: Record<string, unknown> | undefined;
  if (reader.peek() === "{") config = reader.object();
  reader.expect(")");
  if (reader.peek() !== "") throw new TfModelError(`cannot read the layer “${text.slice(0, 80)}”: there is more after the call`);
  return { factory, config };
}

function construct(tf: Tf, name: string, config: Record<string, unknown> | undefined): TfNamespace.layers.Layer {
  const factory = (tf.layers as unknown as Record<string, unknown>)[name];
  if (typeof factory !== "function") throw new TfModelError(`TensorFlow.js has no layer called ${name}`);
  const built = config && Object.fromEntries(Object.entries(config).map(([key, value]) => {
    const nested = value as { __layer?: string; config?: Record<string, unknown> | null } | null;
    return [key, nested && typeof nested === "object" && typeof nested.__layer === "string" ? construct(tf, nested.__layer, nested.config ?? undefined) : value];
  }));
  return (factory as (config?: unknown) => TfNamespace.layers.Layer)(built);
}

/** Something a symbolic tensor can be handed to: a layer, or the attention helper below, which is several layers. */
interface Applier {
  apply(x: TfNamespace.SymbolicTensor | TfNamespace.SymbolicTensor[]): TfNamespace.SymbolicTensor | TfNamespace.SymbolicTensor[] | TfNamespace.Tensor | TfNamespace.Tensor[];
}

/**
 * Multi-head attention from TF.js's own layers: the browser's `dlwayAttention` (ATTENTION_HELPER in tfCodeGenerator.ts) written as code, because its text
 * is a function this reader will not evaluate. A test builds both and requires the same layers with the same names and shapes.
 */
function attention(tf: Tf, config: Record<string, unknown>): Applier {
  const heads = Number(config.heads);
  const dim = Number(config.dim);
  const dropout = Number(config.dropout);
  const name = String(config.name);
  const seeds = Array.isArray(config.seeds) ? (config.seeds as number[]) : undefined;
  const size = dim / heads;
  const dense = (units: number, layerName: string, seed?: number) =>
    tf.layers.dense({ units, name: layerName, ...(seed === undefined ? {} : { kernelInitializer: tf.initializers.glorotUniform({ seed }) }) });
  return {
    apply(x) {
      const read: TfNamespace.SymbolicTensor[] = [];
      for (let h = 0; h < heads; h++) {
        const q = dense(size, `${name}_q${h}`, seeds?.[3 * h]).apply(x) as TfNamespace.SymbolicTensor;
        const k = dense(size, `${name}_k${h}`, seeds?.[3 * h + 1]).apply(x) as TfNamespace.SymbolicTensor;
        const v = dense(size, `${name}_v${h}`, seeds?.[3 * h + 2]).apply(x) as TfNamespace.SymbolicTensor;
        const raw = tf.layers.dot({ axes: [2, 2], name: `${name}_scores${h}` }).apply([q, k]) as TfNamespace.SymbolicTensor;
        const scores = tf.layers.rescaling({ scale: 1 / Math.sqrt(size), name: `${name}_scale${h}` }).apply(raw) as TfNamespace.SymbolicTensor;
        let weights = tf.layers.softmax({ axis: -1, name: `${name}_weights${h}` }).apply(scores) as TfNamespace.SymbolicTensor;
        if (dropout > 0) weights = tf.layers.dropout({ rate: dropout, name: `${name}_drop${h}` }).apply(weights) as TfNamespace.SymbolicTensor;
        read.push(tf.layers.dot({ axes: [2, 1], name: `${name}_read${h}` }).apply([weights, v]) as TfNamespace.SymbolicTensor);
      }
      const joined = heads > 1 ? (tf.layers.concatenate({ axis: -1, name: `${name}_joined` }).apply(read) as TfNamespace.SymbolicTensor) : read[0];
      return dense(dim, name, seeds?.[3 * heads]).apply(joined) as TfNamespace.SymbolicTensor;
    },
  };
}

/** The layers a node builds: one for nearly every node, a stack for a recurrent node with Num Layers above 1, the attention helper for an attention node. */
function makeLayers(tf: Tf, node: BuilderNodeData, isFirst: boolean, inputShape?: number[]): Applier[] {
  return tfLayers(node, isFirst, inputShape).map((text) => {
    if (ATTENTION_TYPES.has(node.type)) {
      const reader = new Reader(text);
      if (!reader.match(/dlwayAttention\s*\(/)) throw new TfModelError(`cannot read the layer “${text.slice(0, 80)}”: it is not a call of the attention helper`);
      const config = reader.object();
      reader.expect(")");
      return attention(tf, config);
    }
    const call = readLayerCall(text);
    return construct(tf, call.factory, call.config);
  });
}

// ── Building the model ──────────────────────────────────────────────────────

/** What is not a layer: the same list the code generator skips. */
const NOT_LAYERS = new Set(["cross_entropy", "mse_loss", "bce_loss", "adam", "adamw", "sgd", "rmsprop", "comment", "group_box", "input", "output"]);
const MERGES = new Set(["add", "multiply", "average", "concatenate"]);

export interface DesignLayers {
  nodes: BuilderNodeData[];
  connections: Connection[];
  /** How many columns a table feeds, when one does: an Input of more than one axis with that many numbers has each row reshaped, as the generated code does. */
  columns?: number;
}

export function inputShapeOf(nodes: readonly BuilderNodeData[]): number[] {
  const input = nodes.find((n) => n.type === "input");
  return String(input?.config.shape ?? "")
    .split(",")
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !isNaN(n) && n > 0);
}

/**
 * The TF.js model the browser builds for a design: a Sequential model for a chain of layers, a functional model when any layer joins or splits
 * paths. This follows the single-output paths of generateTFJSCode in tfCodeGenerator.ts, which a test holds it to.
 */
export function buildTfjsModel(tf: Tf, design: DesignLayers): { model: TfNamespace.LayersModel; inputShape: number[] } {
  const { nodes, connections } = design;
  const sorted = topoSort(nodes, connections);
  if (sorted.length !== nodes.length) throw new TfModelError("the design has a cycle or a connection to a layer that is not there");
  const inputNodes = sorted.filter((n) => n.type === "input");
  const moduleNodes = sorted.filter((n) => !NOT_LAYERS.has(n.type));
  let inputShape = inputShapeOf(nodes);
  if (inputShape.length === 0) throw new TfModelError("the design's Input layer has no shape");
  const reshapeRows = design.columns !== undefined && inputShape.length > 1 && inputShape.reduce((a, b) => a * b, 1) === design.columns ? inputShape : null;
  if (reshapeRows) inputShape = [design.columns!];
  if (moduleNodes.length === 0) throw new TfModelError("the design has no layers");

  // The browser wires a model with attention in it with tensors, never as a Sequential list (the attention helper is several layers).
  const branched =
    moduleNodes.some((node) => ATTENTION_TYPES.has(node.type)) ||
    moduleNodes.some((node) => connections.filter((edge) => edge.toNode === node.id).length > 1) ||
    [...inputNodes, ...moduleNodes].some((node) => connections.filter((edge) => edge.fromNode === node.id).length > 1);

  if (!branched) {
    const first = reshapeRows ? [tf.layers.reshape({ targetShape: reshapeRows, inputShape })] : [];
    const model = tf.sequential({ layers: [...first, ...moduleNodes.flatMap((node, i) => makeLayers(tf, node, i === 0 && !reshapeRows, inputShape) as TfNamespace.layers.Layer[])] });
    return { model, inputShape };
  }

  if (inputNodes.length !== 1) throw new TfModelError("a branched design needs exactly one Input layer");
  const input = tf.input({ shape: inputShape });
  const rows = reshapeRows ? (tf.layers.reshape({ targetShape: reshapeRows }).apply(input) as TfNamespace.SymbolicTensor) : input;
  const tensors = new Map<string, TfNamespace.SymbolicTensor>([[inputNodes[0].id, rows]]);
  for (const node of moduleNodes) {
    const sources = connections
      .filter((edge) => edge.toNode === node.id)
      .sort((a, b) => a.toPort - b.toPort)
      .map((edge) => tensors.get(edge.fromNode));
    if (sources.length === 0 || sources.some((source) => !source)) throw new TfModelError(`layer ${node.id} has an input that is missing`);
    const merge = MERGES.has(node.type);
    if (!merge && sources.length !== 1) throw new TfModelError(`layer ${node.id} needs exactly one input`);
    let value: TfNamespace.SymbolicTensor | TfNamespace.SymbolicTensor[] = merge ? (sources as TfNamespace.SymbolicTensor[]) : sources[0]!;
    for (const layer of makeLayers(tf, node, false)) value = layer.apply(value) as TfNamespace.SymbolicTensor;
    tensors.set(node.id, value as TfNamespace.SymbolicTensor);
  }
  const outputNode = sorted.find((n) => n.type === "output");
  const outputEdge = outputNode && connections.find((edge) => edge.toNode === outputNode.id);
  const output = outputEdge ? tensors.get(outputEdge.fromNode) : tensors.get(moduleNodes[moduleNodes.length - 1].id);
  if (!output) throw new TfModelError("the design's output is not connected to a layer");
  return { model: tf.model({ inputs: input, outputs: output }), inputShape };
}

/** The last part of a TF.js variable's name: `kernel`, `bias`, `gamma`, `moving_variance`, … (TF.js adds `_1` to a name it has used before). */
const leaf = (name: string) => name.split("/").pop()!.replace(/_\d+$/, "");

/** Puts weights, named `<layer>/<variable>`, into a model. Returns what could not be placed instead of throwing. */
export function writeWeights(tf: Tf, model: TfNamespace.LayersModel, weights: readonly TfjsTensor[]): string[] {
  const problems: string[] = [];
  for (const weight of weights) {
    const cut = weight.name.indexOf("/");
    const layerName = weight.name.slice(0, cut);
    const variableName = weight.name.slice(cut + 1);
    let layer: TfNamespace.layers.Layer | null = null;
    try {
      layer = model.getLayer(layerName);
    } catch {
      layer = null;
    }
    // `forward/kernel` of a bidirectional layer, else the variable's own name.
    const variable = layer?.weights.find((w) => (variableName.includes("/") ? stableWeightName(w.name).endsWith(`/${variableName}`) : leaf(w.name) === variableName));
    if (!layer || !variable) {
      problems.push(`the model has no weight ${weight.name}`);
      continue;
    }
    const shape = variable.shape as number[];
    if (shape.length !== weight.shape.length || shape.some((d, i) => d !== weight.shape[i])) {
      problems.push(`${weight.name} is [${weight.shape.join(", ")}], but the model's layer holds [${shape.join(", ")}]`);
      continue;
    }
    const tensor = tf.tensor(weight.data, weight.shape, "float32");
    variable.write(tensor);
    tensor.dispose();
  }
  return problems;
}

// ── The saved model ─────────────────────────────────────────────────────────

export interface ArtifactFromWeightsInput {
  tf: Tf;
  /** The canvas the run was made from (the project's `graph.json`). */
  design: DesignLayers;
  ir: Ir;
  /** The canonical tensors of the run's `weights.safetensors`. */
  tensors: TensorMap;
  modelName: string;
  /** How a serialized model is made: `serializeModelArtifact` of lib/ml/modelArtifact.ts. */
  serialize: (model: TfNamespace.LayersModel, meta: { modelName: string; kind: "model"; modality: ModelArtifactModality; inputShape: number[]; classNames?: string[]; featureNames?: string[] }) => Promise<ModelArtifactFile>;
}

export type ArtifactFromWeights = { ok: true; artifact: ModelArtifactFile } | { ok: false; problems: string[] };

const SAME = 1e-7;

/**
 * A saved model (the artifact every picker, Evaluate and Deployment read) from a native run's weights: the browser's own model for the design, loaded with
 * the run's weights, saved the way a browser run saves its own. It then reads its own weights back through the converter and requires them to be the
 * file's, so a mapping mistake is an error here and not a model that quietly predicts differently.
 */
export async function artifactFromWeights(input: ArtifactFromWeightsInput): Promise<ArtifactFromWeights> {
  const { tf, ir, tensors } = input;
  const converted = canonicalToTfjs(tensors, ir);
  if (!converted.ok) return { ok: false, problems: converted.problems };
  let built: ReturnType<typeof buildTfjsModel>;
  try {
    built = buildTfjsModel(tf, { ...input.design, ...(Array.isArray(ir.data.features) ? { columns: ir.data.features.length } : {}) });
  } catch (error) {
    return { ok: false, problems: [error instanceof Error ? error.message : String(error)] };
  }
  const { model, inputShape } = built;
  try {
    const problems = writeWeights(tf, model, converted.weights);
    if (problems.length > 0) return { ok: false, problems };
    const image = !Array.isArray(ir.data.features);
    const artifact = await input.serialize(model, {
      modelName: input.modelName,
      kind: "model",
      modality: !image && ir.input.shape.length > 1 ? { ...inferModality(input.design.nodes, input.design.connections), input: "tabular" } : inferModality(input.design.nodes, input.design.connections),
      inputShape,
      ...(ir.data.task !== "regression" ? { classNames: [...ir.data.classes] } : {}),
      ...(!image ? { featureNames: [...(ir.data.features as string[])] } : {}),
    });
    const back = tfjsToCanonical(weightsOfArtifact(artifact), ir);
    if (!back.ok) return { ok: false, problems: back.problems };
    for (const [name, tensor] of tensors) {
      const got = back.tensors.get(name);
      if (!got) {
        if (name.endsWith(".num_batches_tracked")) continue;
        return { ok: false, problems: [`the saved model lost ${name}`] };
      }
      if (got.dtype !== "F32") continue;
      const a = toFloat32(tensor);
      const b = toFloat32(got);
      for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > SAME) return { ok: false, problems: [`the saved model's ${name} is not the file's`] };
    }
    return { ok: true, artifact };
  } finally {
    model.dispose();
  }
}
