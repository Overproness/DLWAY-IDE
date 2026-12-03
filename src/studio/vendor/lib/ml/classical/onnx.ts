// ONNX (the open model exchange format) for the classical models made of numbers: linear regression, binary logistic regression, decision trees, random forests, AdaBoost and gradient boosting, as the
// ai.onnx.ml operators LinearRegressor, LinearClassifier, TreeEnsembleRegressor and TreeEnsembleClassifier that scikit-learn's converters and onnxruntime use. The file is written and read here with a small
// protocol-buffers codec (no dependency): see the numbered fields in onnx/onnx.proto. A model that reads text categories is refused (an ONNX tree compares numbers): one-hot encode them first.
import type { AdaBoostModel, ClassicalModelFile, ForestModel, GradientBoostingModel, LinearRegressionModel, LogisticBinaryModel, TreeNode } from "./types";
import { CLASSICAL_FORMAT, CLASSICAL_FORMAT_VERSION } from "./types";

// ---- protocol buffers -------------------------------------------------------------------------------------------------------------------

class Writer {
  private parts: number[] = [];
  bytes(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
  private varint(value: number | bigint): void {
    let v = BigInt.asUintN(64, BigInt(value));
    for (;;) {
      const low = Number(v & BigInt(0x7f));
      v >>= BigInt(7);
      if (v === BigInt(0)) {
        this.parts.push(low);
        return;
      }
      this.parts.push(low | 0x80);
    }
  }
  private tag(field: number, wire: number): void {
    this.varint(field * 8 + wire);
  }
  int(field: number, value: number): this {
    this.tag(field, 0);
    this.varint(value);
    return this;
  }
  float(field: number, value: number): this {
    this.tag(field, 5);
    const buf = new DataView(new ArrayBuffer(4));
    buf.setFloat32(0, value, true);
    for (let i = 0; i < 4; i++) this.parts.push(buf.getUint8(i));
    return this;
  }
  raw(field: number, data: Uint8Array): this {
    this.tag(field, 2);
    this.varint(data.length);
    for (const b of data) this.parts.push(b);
    return this;
  }
  string(field: number, value: string): this {
    return this.raw(field, new TextEncoder().encode(value));
  }
  message(field: number, w: Writer): this {
    return this.raw(field, w.bytes());
  }
  packedFloats(field: number, values: readonly number[]): this {
    const buf = new DataView(new ArrayBuffer(values.length * 4));
    values.forEach((v, i) => buf.setFloat32(i * 4, v, true));
    return this.raw(field, new Uint8Array(buf.buffer));
  }
  packedInts(field: number, values: readonly number[]): this {
    const w = new Writer();
    for (const v of values) w.varint(v);
    return this.raw(field, w.bytes());
  }
}

interface Field {
  field: number;
  wire: number;
  varint?: bigint;
  data?: Uint8Array;
}

function* fields(bytes: Uint8Array): Generator<Field> {
  let i = 0;
  const readVarint = (): bigint => {
    let result = BigInt(0);
    let shift = BigInt(0);
    for (;;) {
      if (i >= bytes.length) throw new Error("The ONNX file ends in the middle of a value.");
      const b = bytes[i++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += BigInt(7);
    }
  };
  while (i < bytes.length) {
    const key = Number(readVarint());
    const field = key >> 3;
    const wire = key & 7;
    if (wire === 0) yield { field, wire, varint: readVarint() };
    else if (wire === 2) {
      const len = Number(readVarint());
      yield { field, wire, data: bytes.subarray(i, i + len) };
      i += len;
    } else if (wire === 5) {
      yield { field, wire, data: bytes.subarray(i, i + 4) };
      i += 4;
    } else if (wire === 1) {
      yield { field, wire, data: bytes.subarray(i, i + 8) };
      i += 8;
    } else throw new Error(`The ONNX file has a field of an unknown kind (${wire}).`);
  }
}

const text = (b: Uint8Array): string => new TextDecoder().decode(b);
const float32 = (b: Uint8Array): number => new DataView(b.buffer, b.byteOffset, 4).getFloat32(0, true);
const unpackFloats = (b: Uint8Array): number[] => Array.from({ length: b.length / 4 }, (_, i) => new DataView(b.buffer, b.byteOffset + i * 4, 4).getFloat32(0, true));
function unpackInts(b: Uint8Array): number[] {
  const out: number[] = [];
  for (const f of fields(Uint8Array.from([...tagWrap(b)]))) if (f.varint !== undefined) out.push(Number(BigInt.asIntN(64, f.varint)));
  return out;
}
/** A packed run of varints as a stream of field-1 varints, so the field walker can read it. */
function* tagWrap(b: Uint8Array): Generator<number> {
  let i = 0;
  while (i < b.length) {
    yield 0x08;
    for (;;) {
      const byte = b[i++];
      yield byte;
      if ((byte & 0x80) === 0) break;
    }
  }
}

// ---- the model's pieces -----------------------------------------------------------------------------------------------------------------

type Attr = { name: string; ints?: number[]; floats?: number[]; strings?: string[]; int?: number; float?: number; string?: string };

function attribute(a: Attr): Writer {
  const w = new Writer().string(1, a.name);
  if (a.int !== undefined) w.int(3, a.int).int(20, 2);
  else if (a.float !== undefined) w.float(2, a.float).int(20, 1);
  else if (a.string !== undefined) w.string(4, a.string).int(20, 3);
  else if (a.floats) w.packedFloats(7, a.floats).int(20, 6);
  else if (a.ints) w.packedInts(8, a.ints).int(20, 7);
  else if (a.strings) {
    for (const s of a.strings) w.string(9, s);
    w.int(20, 8);
  }
  return w;
}

function valueInfo(name: string, elemType: number, dims: (number | string)[]): Writer {
  const shape = new Writer();
  for (const d of dims) shape.message(1, typeof d === "number" ? new Writer().int(1, d) : new Writer().string(2, d));
  return new Writer().string(1, name).message(2, new Writer().message(1, new Writer().int(1, elemType).message(2, shape)));
}

interface TreeArrays {
  treeIds: number[];
  nodeIds: number[];
  featureIds: number[];
  modes: string[];
  values: number[];
  trueIds: number[];
  falseIds: number[];
  missingTracksTrue: number[];
  /** Leaf weights: (tree, node, output index, weight). */
  leaves: { tree: number; node: number; output: number; weight: number }[];
}

function newArrays(): TreeArrays {
  return { treeIds: [], nodeIds: [], featureIds: [], modes: [], values: [], trueIds: [], falseIds: [], missingTracksTrue: [], leaves: [] };
}

/** One tree into the arrays (ids by walking the tree before-order); `leafWeights` says what a leaf adds to each output. */
function addTree(into: TreeArrays, treeId: number, root: TreeNode, leafWeights: (leaf: TreeNode) => number[]): void {
  let next = 0;
  const walk = (n: TreeNode): number => {
    const id = next++;
    const at = into.nodeIds.length;
    into.treeIds.push(treeId);
    into.nodeIds.push(id);
    into.featureIds.push(n.leaf ? 0 : (n.featureIdx as number));
    into.modes.push(n.leaf ? "LEAF" : "BRANCH_LEQ");
    into.values.push(n.leaf ? 0 : (n.threshold as number));
    into.trueIds.push(0);
    into.falseIds.push(0);
    into.missingTracksTrue.push(0);
    if (n.leaf) {
      leafWeights(n).forEach((weight, output) => weight !== 0 && into.leaves.push({ tree: treeId, node: id, output, weight }));
      return id;
    }
    const children = n.children as Record<string, TreeNode>;
    // A missing value goes to the larger child, as the scorer does (the first in a tie).
    into.missingTracksTrue[at] = children.le.samples >= children.gt.samples ? 1 : 0;
    into.trueIds[at] = walk(children.le);
    into.falseIds[at] = walk(children.gt);
    return id;
  };
  walk(root);
}

function treeAttributes(a: TreeArrays, kind: "regressor" | "classifier"): Attr[] {
  const prefix = kind === "regressor" ? "target" : "class";
  return [
    { name: "nodes_treeids", ints: a.treeIds },
    { name: "nodes_nodeids", ints: a.nodeIds },
    { name: "nodes_featureids", ints: a.featureIds },
    { name: "nodes_modes", strings: a.modes },
    { name: "nodes_values", floats: a.values },
    { name: "nodes_truenodeids", ints: a.trueIds },
    { name: "nodes_falsenodeids", ints: a.falseIds },
    { name: "nodes_missing_value_tracks_true", ints: a.missingTracksTrue },
    { name: `${prefix}_treeids`, ints: a.leaves.map((l) => l.tree) },
    { name: `${prefix}_nodeids`, ints: a.leaves.map((l) => l.node) },
    { name: `${prefix}_ids`, ints: a.leaves.map((l) => l.output) },
    { name: `${prefix}_weights`, floats: a.leaves.map((l) => l.weight) },
  ];
}

const classShares = (classes: readonly string[]) => (leaf: TreeNode): number[] => {
  const counts = leaf.classCounts;
  const total = counts ? Object.values(counts).reduce((s, v) => s + v, 0) : 0;
  return classes.map((c) => (total > 0 ? (counts?.[c] ?? 0) / total : String(leaf.prediction) === c ? 1 : 0));
};

export const ONNX_ALGORITHMS = ["linear_regression", "logistic_regression", "decision_tree_id3", "decision_tree_c45", "random_forest_classifier", "random_forest_regressor", "adaboost", "gradient_boosting"] as const;

/** Why a model cannot be written as ONNX, or null. */
export function onnxRefusal(file: ClassicalModelFile): string | null {
  if (!(ONNX_ALGORITHMS as readonly string[]).includes(file.algorithm)) return `A ${file.algorithm.replace(/_/g, " ")} model cannot be written as ONNX here (it is written for ${ONNX_ALGORITHMS.map((a) => a.replace(/_/g, " ")).join(", ")}).`;
  if (file.encoding.mode === "mixed" && file.encoding.isNumeric?.some((n) => !n)) {
    const bad = file.encoding.headers.filter((_, j) => !file.encoding.isNumeric?.[j]);
    return `This model reads text columns (${bad.slice(0, 4).join(", ")}${bad.length > 4 ? " …" : ""}), and an ONNX model works on numbers only. Turn them into numbers first (one-hot encode them in the Transform window) and train again.`;
  }
  if (file.algorithm === "logistic_regression") {
    const m = file.model as unknown as LogisticBinaryModel;
    if (m.classes.length !== 2) return "Only a logistic regression with two classes is written as ONNX.";
    if (m.threshold !== 0.5) return "A logistic regression with a cut-off other than 0.5 cannot be written as ONNX.";
  }
  return null;
}

export function toOnnx(file: ClassicalModelFile): Uint8Array {
  const refusal = onnxRefusal(file);
  if (refusal) throw new Error(refusal);
  const features = file.encoding.headers.length;
  const classes = file.classes ?? [];
  const m = file.model;
  const nodeAttrs: Attr[] = [];
  let opType: string;
  const outputs: { name: string; type: number; dims: (number | string)[] }[] = [];
  const classifier = file.task === "classification";
  const labels: Attr = { name: "classlabels_strings", strings: classes };
  switch (file.algorithm) {
    case "linear_regression": {
      const lin = m as unknown as LinearRegressionModel;
      opType = "LinearRegressor";
      nodeAttrs.push({ name: "coefficients", floats: lin.coefficients }, { name: "intercepts", floats: [lin.intercept] }, { name: "targets", int: 1 });
      break;
    }
    case "logistic_regression": {
      const lr = m as unknown as LogisticBinaryModel;
      opType = "LinearClassifier";
      nodeAttrs.push({ name: "coefficients", floats: [...lr.weights.map((w) => -w), ...lr.weights] }, { name: "intercepts", floats: [-lr.intercept, lr.intercept] }, labels, { name: "multi_class", int: 0 }, { name: "post_transform", string: "LOGISTIC" });
      break;
    }
    case "decision_tree_id3":
    case "decision_tree_c45": {
      const a = newArrays();
      addTree(a, 0, (m as unknown as { tree: TreeNode }).tree, classShares(classes));
      opType = "TreeEnsembleClassifier";
      nodeAttrs.push(...treeAttributes(a, "classifier"), labels, { name: "post_transform", string: "NONE" });
      break;
    }
    case "random_forest_classifier": {
      const forest = (m as unknown as ForestModel).forest;
      const a = newArrays();
      forest.forEach((t, i) => addTree(a, i, t, (leaf) => classShares(classes)(leaf).map((s) => s / forest.length)));
      opType = "TreeEnsembleClassifier";
      nodeAttrs.push(...treeAttributes(a, "classifier"), labels, { name: "post_transform", string: "NONE" });
      break;
    }
    case "random_forest_regressor": {
      const forest = (m as unknown as ForestModel).forest;
      const a = newArrays();
      forest.forEach((t, i) => addTree(a, i, t, (leaf) => [Number(leaf.prediction)]));
      opType = "TreeEnsembleRegressor";
      nodeAttrs.push(...treeAttributes(a, "regressor"), { name: "n_targets", int: 1 }, { name: "aggregate_function", string: "AVERAGE" }, { name: "post_transform", string: "NONE" });
      break;
    }
    case "adaboost": {
      const ada = m as unknown as AdaBoostModel;
      const a = newArrays();
      ada.stumps.forEach((s, i) => {
        // The stump as a one-split tree: the true side (value <= threshold) votes one way, the false side the other, each with the stump's weight.
        const [yes, no] = s.polarity === 1 ? [1, 0] : [0, 1];
        const leaf = (cls: number, samples: number): TreeNode => ({ leaf: true, samples, prediction: ada.classes[cls] });
        const tree: TreeNode = { leaf: false, samples: 2, type: "numeric", featureIdx: s.featureIdx, threshold: s.threshold as number, children: { le: leaf(yes, 1), gt: leaf(no, 0) } };
        addTree(a, i, tree, (l) => (l.prediction === ada.classes[0] ? [ada.alphas[i], 0] : [0, ada.alphas[i]]));
      });
      opType = "TreeEnsembleClassifier";
      nodeAttrs.push(...treeAttributes(a, "classifier"), { name: "classlabels_strings", strings: ada.classes }, { name: "post_transform", string: "NONE" });
      break;
    }
    default: {
      const gb = m as unknown as GradientBoostingModel;
      const a = newArrays();
      const K = gb.initial.length;
      gb.trees.forEach((round, t) => round.forEach((tree, k) => addTree(a, t * K + k, tree, (leaf) => {
        const out = new Array<number>(K).fill(0);
        out[k] = gb.learningRate * Number(leaf.value ?? leaf.prediction);
        return out;
      })));
      if (gb.loss === "squared") {
        opType = "TreeEnsembleRegressor";
        nodeAttrs.push(...treeAttributes(a, "regressor"), { name: "n_targets", int: 1 }, { name: "aggregate_function", string: "SUM" }, { name: "base_values", floats: gb.initial }, { name: "post_transform", string: "NONE" });
      } else {
        opType = "TreeEnsembleClassifier";
        nodeAttrs.push(...treeAttributes(a, "classifier"), labels, { name: "base_values", floats: gb.initial }, { name: "post_transform", string: gb.loss === "logistic" ? "LOGISTIC" : "SOFTMAX" });
      }
    }
  }
  const node = new Writer();
  node.string(1, "X");
  if (classifier) node.string(2, "label").string(2, "probabilities");
  else node.string(2, "variable");
  node.string(3, "dlway_model").string(4, opType!);
  for (const a of nodeAttrs) node.message(5, attribute(a));
  node.string(7, "ai.onnx.ml");
  if (classifier) outputs.push({ name: "label", type: 8, dims: ["N"] }, { name: "probabilities", type: 1, dims: ["N", classes.length] });
  else outputs.push({ name: "variable", type: 1, dims: ["N", 1] });
  const graph = new Writer().message(1, node).string(2, "dlway_classical_model").message(11, valueInfo("X", 1, ["N", features]));
  for (const o of outputs) graph.message(12, valueInfo(o.name, o.type, o.dims));
  return new Writer()
    .int(1, 8)
    .string(2, "DLWAY")
    .string(3, "1")
    .string(5, file.name)
    .message(7, graph)
    .message(8, new Writer().string(1, "").int(2, 15))
    .message(8, new Writer().string(1, "ai.onnx.ml").int(2, 3))
    .bytes();
}

// ---- reading ----------------------------------------------------------------------------------------------------------------------------

interface ReadNode {
  op: string;
  ints: Record<string, number[]>;
  floats: Record<string, number[]>;
  strings: Record<string, string[]>;
  int: Record<string, number>;
  string: Record<string, string>;
}

function readNode(bytes: Uint8Array): ReadNode {
  const n: ReadNode = { op: "", ints: {}, floats: {}, strings: {}, int: {}, string: {} };
  for (const f of fields(bytes)) {
    if (f.field === 4 && f.data) n.op = text(f.data);
    else if (f.field === 5 && f.data) {
      let name = "";
      let type = 0;
      let intV: number | undefined;
      let strV: string | undefined;
      const floatsV: number[] = [];
      const intsV: number[] = [];
      const stringsV: string[] = [];
      for (const a of fields(f.data)) {
        if (a.field === 1 && a.data) name = text(a.data);
        else if (a.field === 20 && a.varint !== undefined) type = Number(a.varint);
        else if (a.field === 3 && a.varint !== undefined) intV = Number(BigInt.asIntN(64, a.varint));
        else if (a.field === 4 && a.data) strV = text(a.data);
        else if (a.field === 7 && a.data) floatsV.push(...(a.wire === 2 ? unpackFloats(a.data) : [float32(a.data)]));
        else if (a.field === 8) {
          if (a.wire === 2 && a.data) intsV.push(...unpackInts(a.data));
          else if (a.varint !== undefined) intsV.push(Number(BigInt.asIntN(64, a.varint)));
        } else if (a.field === 9 && a.data) stringsV.push(text(a.data));
      }
      if (type === 2 && intV !== undefined) n.int[name] = intV;
      else if (type === 3 && strV !== undefined) n.string[name] = strV;
      else if (type === 6) n.floats[name] = floatsV;
      else if (type === 7) n.ints[name] = intsV;
      else if (type === 8) n.strings[name] = stringsV;
    }
  }
  return n;
}

/** The largest double that, as a float32, is still the threshold: a runtime compares float32(value) <= float32 threshold, so a value just above the threshold in doubles may still be "equal" to it in float32, and our scorer compares doubles. */
function floatCut(t32: number): number {
  const f = new Float32Array([t32]);
  const u = new Uint32Array(f.buffer);
  if (t32 === 0) u[0] = 1;
  else if (t32 > 0) u[0] += 1;
  else u[0] -= 1;
  return (t32 + f[0]) / 2;
}

/** The trees of a TreeEnsemble attribute set, as the saved models' tree nodes; each leaf carries its weights per output. */
function readTrees(n: ReadNode, kind: "target" | "class", outputs: number): { trees: TreeNode[]; leafWeights: Map<TreeNode, number[]> } {
  const a = (name: string): number[] => n.ints[name] ?? [];
  const treeIds = a("nodes_treeids");
  const nodeIds = a("nodes_nodeids");
  const featureIds = a("nodes_featureids");
  const modes = n.strings.nodes_modes ?? [];
  const values = n.floats.nodes_values ?? [];
  const trueIds = a("nodes_truenodeids");
  const falseIds = a("nodes_falsenodeids");
  const tracks = a("nodes_missing_value_tracks_true");
  const byKey = new Map<string, number>();
  nodeIds.forEach((id, i) => byKey.set(`${treeIds[i]}:${id}`, i));
  const leafOutputs = new Map<string, number[]>();
  const lt = a(`${kind}_treeids`);
  const ln = a(`${kind}_nodeids`);
  const li = a(`${kind}_ids`);
  const lw = n.floats[`${kind}_weights`] ?? [];
  lt.forEach((t, i) => {
    const key = `${t}:${ln[i]}`;
    const w = leafOutputs.get(key) ?? new Array<number>(outputs).fill(0);
    w[li[i]] = (w[li[i]] ?? 0) + lw[i];
    leafOutputs.set(key, w);
  });
  const leafWeights = new Map<TreeNode, number[]>();
  const build = (tree: number, id: number): TreeNode => {
    const i = byKey.get(`${tree}:${id}`);
    if (i === undefined) throw new Error("The ONNX tree refers to a node it does not have.");
    if (modes[i] === "LEAF") {
      const leaf: TreeNode = { leaf: true, samples: 1 };
      leafWeights.set(leaf, leafOutputs.get(`${tree}:${id}`) ?? new Array<number>(outputs).fill(0));
      return leaf;
    }
    if (modes[i] !== "BRANCH_LEQ") throw new Error(`The ONNX tree splits with ${modes[i]}; only "less than or equal" splits are read.`);
    const le = build(tree, trueIds[i]);
    const gt = build(tree, falseIds[i]);
    // The side a missing value takes is the larger child in the scorer: say which by giving it one more row.
    if (tracks[i]) le.samples += gt.samples + 1;
    else gt.samples += le.samples + 1;
    return { leaf: false, type: "numeric", featureIdx: featureIds[i], threshold: floatCut(values[i]), samples: le.samples + gt.samples, children: { le, gt } };
  };
  const ids = [...new Set(treeIds)].sort((x, y) => x - y);
  const trees = ids.map((t) => {
    const root = nodeIds.filter((_, i) => treeIds[i] === t).reduce((min, id) => Math.min(min, id), Infinity);
    return build(t, root);
  });
  return { trees, leafWeights };
}

export function fromOnnx(bytes: Uint8Array, options: { name?: string; featureNames?: string[] } = {}): ClassicalModelFile {
  let graph: Uint8Array | undefined;
  let name = "";
  for (const f of fields(bytes)) {
    if (f.field === 7 && f.data) graph = f.data;
    else if (f.field === 5 && f.data) name = text(f.data);
  }
  if (!graph) throw new Error("This is not an ONNX model (it has no graph).");
  const nodes: ReadNode[] = [];
  let features = 0;
  for (const f of fields(graph)) {
    if (f.field === 1 && f.data) nodes.push(readNode(f.data));
    else if (f.field === 11 && f.data && features === 0) {
      // The first input's last dimension is the number of features.
      for (const t of fields(f.data)) if (t.field === 2 && t.data) for (const tt of fields(t.data)) if (tt.field === 1 && tt.data) for (const s of fields(tt.data)) if (s.field === 2 && s.data) {
        const dims: number[] = [];
        for (const d of fields(s.data)) if (d.field === 1 && d.data) for (const v of fields(d.data)) if (v.field === 1 && v.varint !== undefined) dims.push(Number(v.varint));
        features = dims[dims.length - 1] ?? 0;
      }
    }
  }
  const node = nodes.find((n) => ["LinearRegressor", "LinearClassifier", "TreeEnsembleRegressor", "TreeEnsembleClassifier"].includes(n.op));
  if (!node) throw new Error(`This ONNX model has no LinearRegressor, LinearClassifier, TreeEnsembleRegressor or TreeEnsembleClassifier node (it has ${nodes.map((n) => n.op).join(", ") || "none"}): only models of those are read.`);
  const headers = options.featureNames ?? Array.from({ length: features }, (_, j) => `x${j}`);
  const classes = node.strings.classlabels_strings ?? (node.ints.classlabels_ints ?? []).map(String);
  const task = node.op.endsWith("Regressor") ? "regression" : "classification";
  const base = { format: CLASSICAL_FORMAT, formatVersion: CLASSICAL_FORMAT_VERSION, task, name: options.name ?? (name || "ONNX model"), seed: 0, targetColumn: "target", trainRows: 0, ...(task === "classification" ? { classes } : {}) } as const;
  const numeric = { mode: "numeric" as const, headers };
  const mixed = { mode: "mixed" as const, headers, isNumeric: headers.map(() => true) };
  const make = (algorithm: ClassicalModelFile["algorithm"], encoding: ClassicalModelFile["encoding"], fitted: Record<string, unknown>): ClassicalModelFile => ({ ...base, algorithm, encoding, model: fitted }) as ClassicalModelFile;

  if (node.op === "LinearRegressor") return make("linear_regression", numeric, { intercept: node.floats.intercepts?.[0] ?? 0, coefficients: node.floats.coefficients ?? [] });
  if (node.op === "LinearClassifier") {
    const w = node.floats.coefficients ?? [];
    if (classes.length !== 2 || node.string.post_transform !== "LOGISTIC") throw new Error("Only a binary LinearClassifier with a LOGISTIC transform is read.");
    const per = w.length / 2;
    return make("logistic_regression", numeric, { classes, intercept: node.floats.intercepts?.[1] ?? 0, weights: w.slice(per), threshold: 0.5 });
  }
  const post = node.string.post_transform ?? "NONE";
  const aggregate = node.string.aggregate_function ?? "SUM";
  const base0 = node.floats.base_values ?? [];
  if (node.op === "TreeEnsembleRegressor") {
    const { trees, leafWeights } = readTrees(node, "target", 1);
    for (const [leaf, w] of leafWeights) {
      leaf.value = w[0];
      leaf.prediction = w[0];
    }
    if (aggregate === "AVERAGE") return make("random_forest_regressor", mixed, { forest: trees });
    return make("gradient_boosting", mixed, { loss: "squared", initial: [base0[0] ?? 0], learningRate: 1, trees: trees.map((t) => [t]), rounds: trees.length });
  }
  // TreeEnsembleClassifier
  const outputs = post === "LOGISTIC" && classes.length === 2 ? 1 : classes.length;
  const { trees, leafWeights } = readTrees(node, "class", outputs);
  if (post === "LOGISTIC" || post === "SOFTMAX") {
    for (const [leaf, w] of leafWeights) {
      leaf.value = post === "LOGISTIC" ? w[0] : 0;
      leaf.prediction = leaf.value;
    }
    const K = outputs;
    if (post === "SOFTMAX") {
      // One tree per output per round: ONNX keeps them in one list, each tree writing to one class id.
      const byOutput: TreeNode[][] = Array.from({ length: K }, () => []);
      trees.forEach((t) => {
        const w = [...leafWeights.entries()].filter(([leaf]) => containsLeaf(t, leaf)).map(([, v]) => v);
        const k = w.map((v) => v.findIndex((x) => x !== 0)).find((x) => x >= 0) ?? 0;
        for (const [leaf, v] of leafWeights) if (containsLeaf(t, leaf)) {
          leaf.value = v[k];
          leaf.prediction = v[k];
        }
        byOutput[k].push(t);
      });
      const rounds = Math.max(...byOutput.map((l) => l.length));
      return make("gradient_boosting", mixed, { loss: "softmax", initial: base0.length === K ? base0 : new Array<number>(K).fill(0), learningRate: 1, trees: Array.from({ length: rounds }, (_, r) => byOutput.map((l) => l[r])), rounds, classes });
    }
    return make("gradient_boosting", mixed, { loss: "logistic", initial: [base0[0] ?? 0], learningRate: 1, trees: trees.map((t) => [t]), rounds: trees.length, classes });
  }
  // Class shares summed over the trees: a forest (or a single tree).
  for (const [leaf, w] of leafWeights) {
    const total = w.reduce((s, v) => s + v, 0) || 1;
    leaf.classCounts = Object.fromEntries(classes.map((c, k) => [c, (w[k] ?? 0) / total]));
    leaf.prediction = classes[w.reduce((best, v, k) => (v > w[best] ? k : best), 0)];
  }
  if (trees.length === 1) return make("decision_tree_c45", mixed, { classes, tree: trees[0] });
  return make("random_forest_classifier", mixed, { classes, forest: trees });
}

function containsLeaf(tree: TreeNode, leaf: TreeNode): boolean {
  if (tree === leaf) return true;
  return Object.values(tree.children ?? {}).some((c) => containsLeaf(c, leaf));
}
