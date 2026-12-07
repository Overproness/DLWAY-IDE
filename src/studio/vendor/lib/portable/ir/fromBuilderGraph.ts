// The Model Builder's graph, compiled to the portable IR (docs/project-format.md "ir.json").
//
// A pure function over the graph, the training settings and the bound dataset. It answers two questions with the same code, so they cannot disagree:
//   • `portabilityOf(graph)`: can this design be handed to another runtime? It needs only the graph, so the canvas can ask on every edit. It returns one
//     diagnostic per node that cannot be carried (a blocker) and, separately, notes about places where the canvas says one thing and the browser does
//     another.
//   • `fromBuilderGraph(...)`: the IR itself. It also needs a dataset, because the IR pins the target column, the class order and the split.
//
// The IR describes the model the **browser builds**, because the browser stays the source of browser runs. Where a canvas field is ignored by the code
// generator (a MaxPool2D stride that differs from its kernel, a Concatenate dim, an Adam weight decay) the IR follows the generator and says so in a note,
// rather than describing a model the browser never trains. Where the browser cannot build what the canvas asks for (a fused LeakyReLU), the design is
// blocked, since "runs in the browser and on the GPU" would not be true.

import { fedFeatureColumns, isImageManifest, LOSS_OPTIONS_BY_TASK_TYPE } from "@/components/studio/builder/datasetHints";
import { getLayerDef, isFrozen, WEIGHTED_LAYER_TYPES } from "@/components/studio/builder/layerRegistry";
import { layerName } from "@/components/studio/builder/startingWeights";
import { attentionSettings, collectOutputHeads, computeLabelValues, poolStride, recurrentPlan, tfBatchNormMomentum, topoSort } from "@/components/studio/builder/tfCodeGenerator";
import { DEFAULT_TRAINING, type BuilderNodeData, type ModelGraph, type SharedDataset, type TrainingSettings } from "@/components/studio/builder/types";
import { IR_VERSION, irSchema, type Ir, type IrOp } from "../schema";
import { axisPads, isMergeOp, spatialPads, transposeEdges } from "./core";
import { isPyTorchOnlyLayerType, notPortableReason } from "./layerSupport";
import { checkInputShape, featureAxis, inferIrShapes, IrShapeError, opOutputShape, type IrLayout } from "./shapes";

/** What the IR's `provenance.compiler` says. Bumped when the compiler's output for the same graph changes. */
export const COMPILER_NAME = "portable-ir@1";

/** The seed a design is compiled with when the caller has none. */
export const DEFAULT_SEED = 1234;

type Parameter = Ir["parameters"][number];
type Training = Ir["training"];

export type DiagnosticSeverity = "blocker" | "note";

export interface PortabilityDiagnostic {
  /** Stable for the same problem on the same node, so a list can key on it. */
  id: string;
  /** A blocker keeps the design from being portable; a note says where the browser does something other than what the canvas shows, and does not. */
  severity: DiagnosticSeverity;
  /** A short machine code, e.g. "unsupported-layer". */
  code: string;
  message: string;
  /** The canvas node it is about; absent for a problem of the graph as a whole. */
  nodeId?: string;
}

export interface Portability {
  portable: boolean;
  blockers: PortabilityDiagnostic[];
  notes: PortabilityDiagnostic[];
  /** The nodes that carry a blocker, for the canvas badges. */
  blockedNodeIds: string[];
}

/** How the elements of a flat vector are ordered when it came from flattening a feature map. TensorFlow.js flattens [h, w, c] in H·W·C order and PyTorch flattens [c, h, w] in C·H·W order. */
type Order = null | { hwc: [number, number, number] } | "mixed";

interface Tensor {
  /** The op that made it, or `input`. */
  op: string;
  shape: number[];
  order: Order;
}

export interface Lowered {
  /** True when there is no blocker. */
  ok: boolean;
  diagnostics: PortabilityDiagnostic[];
  input: Ir["input"] | null;
  ops: IrOp[];
  parameters: Parameter[];
  /** The op the model's answer comes from, and the canvas node it belongs to. */
  output: { opId: string; nodeId: string; shape: number[]; endsIn: "softmax" | "sigmoid" | "other" } | null;
  /** The shape after each canvas node (after its activation, if it had one), without the batch axis. */
  nodeShapes: Map<string, number[]>;
  /** The ops each canvas node became, in order. */
  opsOfNode: Map<string, string[]>;
  /** The optimizer the browser would use, with the defaults it fills in. */
  optimizer: Training["optimizer"];
  /** The last loss node on the canvas (the one the browser reads when no Output layer names a loss). */
  lossNodeType: "cross_entropy" | "mse_loss" | "bce_loss" | null;
}

/** What the browser trains with when the canvas has no optimizer layer. */
const DEFAULT_OPTIMIZER: Training["optimizer"] = { kind: "adam", lr: 0.001, beta1: 0.9, beta2: 0.999, epsilon: 1e-7, weightDecay: 0 };

const META_TYPES = new Set(["input", "output", "cross_entropy", "mse_loss", "bce_loss", "adam", "adamw", "sgd", "rmsprop", "comment", "group_box"]);

/** A canvas number setting, the way the code generator reads it (`c.x || fallback`: zero and a missing value both take the fallback). */
const setting = (value: unknown, fallback: number) => Number(value) || fallback;

/** A layer's op id: its node id as a Python identifier. Stable under edits elsewhere, which keeps a saved weight attached to its layer. */
function opIdFor(node: BuilderNodeData, taken: Set<string>): string {
  let id = node.id.replace(/[^A-Za-z0-9_]/g, "_");
  if (!/^[A-Za-z]/.test(id)) id = `n_${id}`;
  if (id === "input") id = "n_input";
  id = id.slice(0, 56);
  let candidate = id;
  for (let n = 2; taken.has(candidate) || taken.has(`${candidate}_act`); n++) candidate = `${id.slice(0, 52)}_${n}`;
  taken.add(candidate);
  taken.add(`${candidate}_act`);
  return candidate;
}

function parseInputShape(value: unknown): number[] {
  return String(value ?? "")
    .split(",")
    .map((part) => parseInt(part.trim(), 10))
    .filter((n) => !isNaN(n) && n > 0);
}

function parseBetas(raw: unknown): [number, number] {
  const parts = String(raw ?? "0.9,0.999").split(",").map((s) => Number(s.trim()));
  return [Number.isFinite(parts[0]) ? parts[0] : 0.9, Number.isFinite(parts[1]) ? parts[1] : 0.999];
}

const DEFAULT_KERNEL_INIT = "glorotUniform";
const DEFAULT_BIAS_INIT = "zeros";

/** Lowers the graph's layers to IR ops and parameters. Needs no dataset. */
export function lowerGraph(graph: ModelGraph): Lowered {
  const { nodes, connections } = graph;
  const diagnostics: PortabilityDiagnostic[] = [];
  const counts = new Map<string, number>();
  const report = (severity: DiagnosticSeverity, code: string, message: string, node?: BuilderNodeData) => {
    const key = `${code}:${node?.id ?? "graph"}`;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    diagnostics.push({ id: n === 1 ? key : `${key}#${n}`, severity, code, message, ...(node ? { nodeId: node.id } : {}) });
  };
  const blocker = (node: BuilderNodeData | undefined, code: string, message: string) => report("blocker", code, message, node);
  const note = (node: BuilderNodeData | undefined, code: string, message: string) => report("note", code, message, node);
  const labelOf = (node: BuilderNodeData) => getLayerDef(node.type)?.label ?? node.type;

  const result = (partial: Partial<Lowered> & Pick<Lowered, "input" | "ops" | "parameters" | "output" | "nodeShapes" | "opsOfNode">): Lowered => ({
    ok: !diagnostics.some((d) => d.severity === "blocker"),
    diagnostics,
    optimizer: DEFAULT_OPTIMIZER,
    lossNodeType: null,
    ...partial,
  });
  const empty = () => result({ input: null, ops: [], parameters: [], output: null, nodeShapes: new Map(), opsOfNode: new Map() });

  const sorted = topoSort(nodes, connections);
  if (sorted.length !== nodes.length) {
    blocker(undefined, "cycle", "The connections form a loop, so the layers have no order to run in.");
    return empty();
  }

  // Every node that is not a layer of the model, and every layer the IR cannot carry, gets its say here. One diagnostic per node.
  const poisoned = new Set<string>();
  for (const node of sorted) {
    if (node.type === "comment" || node.type === "group_box") continue;
    const reason = notPortableReason(node.type);
    if (reason) {
      blocker(node, "unsupported-layer", `${labelOf(node)}: ${reason}`);
      poisoned.add(node.id);
    }
  }

  // ── The input ───────────────────────────────────────────────────────────────────────────────────────
  const inputs = sorted.filter((node) => node.type === "input");
  if (inputs.length === 0 && !diagnostics.some((d) => d.code === "unsupported-layer")) blocker(undefined, "no-input", "The model has no Input layer.");
  for (const extra of inputs.slice(1)) blocker(extra, "many-inputs", `The portable format has one Input; this model has ${inputs.length}. Remove this one, or put it in a design of its own.`);
  let input: Ir["input"] | null = null;
  if (inputs.length === 1) {
    const shape = parseInputShape(inputs[0].config.shape);
    if (shape.length === 1) input = { shape, layout: "NC" };
    else if (shape.length === 2) input = { shape, layout: "NTC" };
    else if (shape.length === 3) input = { shape, layout: "NHWC" };
    else blocker(inputs[0], "bad-input-shape", shape.length === 0 ? "Input has no shape." : `Input is [${shape.join(", ")}]. The portable format reads a flat vector, a [steps, features] sequence or a [height, width, channels] image, not ${shape.length} axes.`);
  }
  if (collectOutputHeads(nodes).length > 1) {
    for (const head of nodes.filter((node) => node.type === "output" && String(node.config.targetColumn ?? "").trim())) {
      blocker(head, "many-heads", "The portable format has one Output head and one target column. This model has several.");
    }
  }
  if (!input) return empty();
  const layout: IrLayout = input.layout;
  try {
    checkInputShape(input);
  } catch (error) {
    if (!(error instanceof IrShapeError)) throw error;
    blocker(inputs[0], "bad-input-shape", error.message);
    return empty();
  }

  // ── The layers ──────────────────────────────────────────────────────────────────────────────────────
  const ops: IrOp[] = [];
  const parameters: Parameter[] = [];
  const tensors = new Map<string, Tensor>();
  const nodeShapes = new Map<string, number[]>();
  const opsOfNode = new Map<string, string[]>();
  const takenIds = new Set<string>(["input"]);
  tensors.set(inputs[0].id, { op: "input", shape: [...input.shape], order: null });
  nodeShapes.set(inputs[0].id, [...input.shape]);

  for (const node of sorted) {
    if (META_TYPES.has(node.type) || poisoned.has(node.id)) continue;
    const label = labelOf(node);
    const incoming = connections.filter((c) => c.toNode === node.id).sort((a, b) => a.toPort - b.toPort);
    const sources: Tensor[] = [];
    let blockedUpstream = false;
    for (const edge of incoming) {
      const tensor = tensors.get(edge.fromNode);
      if (tensor) sources.push(tensor);
      else if (poisoned.has(edge.fromNode)) blockedUpstream = true;
    }
    if (blockedUpstream) {
      poisoned.add(node.id);
      continue;
    }
    const merging = isMergeOp(node.type === "concatenate" ? "concat" : node.type);
    if (sources.length === 0) {
      blocker(node, "unconnected", `${label} has no input, connect a layer into it.`);
      poisoned.add(node.id);
      continue;
    }
    // Two layers read a second sequence (the memory they attend to): their second input is theirs, not a merge.
    const asksTwice = node.type === "cross_attention" || node.type === "transformer_decoder";
    if (asksTwice && sources.length !== 2) {
      blocker(node, sources.length < 2 ? "few-inputs" : "many-inputs", `${label} reads two sequences (the one it works on, then the one it attends to), but ${sources.length} ${sources.length === 1 ? "is" : "are"} connected.`);
      poisoned.add(node.id);
      continue;
    }
    if (!merging && !asksTwice && sources.length > 1) {
      blocker(node, "many-inputs", `${label} takes one input, but ${sources.length} are connected.`);
      poisoned.add(node.id);
      continue;
    }
    if (merging && sources.length < 2) {
      blocker(node, "few-inputs", `${label} joins two or more layers, but only ${sources.length} is connected.`);
      poisoned.add(node.id);
      continue;
    }
    if (WEIGHTED_LAYER_TYPES.has(node.type) && isFrozen(node)) {
      blocker(node, "frozen-layer", `${label} is frozen (Trainable: No). Frozen layers are not part of the portable format yet, so the other runtime would train it.`);
      poisoned.add(node.id);
      continue;
    }

    const id = opIdFor(node, takenIds);
    const c = node.config;
    const first = sources[0];
    const made: string[] = [];
    let ok = true;
    const bad = (code: string, message: string) => {
      blocker(node, code, message);
      ok = false;
    };

    /** Adds an op, taking its shape from the shared transfer function. Returns the tensor it makes, or null (and a blocker) when it cannot read its inputs. */
    const emit = (op: IrOp, from: Tensor[], order: Order): Tensor | null => {
      try {
        const shape = opOutputShape(op, from.map((t) => t.shape), layout);
        ops.push(op);
        made.push(op.id);
        return { op: op.id, shape, order };
      } catch (error) {
        if (!(error instanceof IrShapeError)) throw error;
        bad("shape", `${label} ${error.message}`);
        return null;
      }
    };
    const params = (entries: Parameter[]) => parameters.push(...entries);
    const f32 = (name: string, shape: number[], tfjs?: Parameter["tfjs"], buffer = false): Parameter => ({ name, shape, dtype: "float32", ...(buffer ? { buffer: true } : {}), ...(tfjs ? { tfjs } : {}) });
    const layer = layerName(node);

    /** The fused activation of a Dense or Conv2D becomes an op of its own. Returns false (and a blocker) when the IR or the browser cannot do it. */
    const activate = (after: Tensor): Tensor | null => {
      const chosen = String(c.activation || "relu");
      const op = (kind: "relu" | "gelu" | "sigmoid" | "tanh" | "softmax"): IrOp =>
        (kind === "gelu"
          ? { id: `${id}_act`, nodeId: node.id, kind, inputs: [after.op], params: { approximate: "none" } }
          : { id: `${id}_act`, nodeId: node.id, kind, inputs: [after.op], params: {} }) as IrOp;
      switch (chosen) {
        case "none":
        case "linear":
          return after;
        case "relu":
        case "gelu":
        case "sigmoid":
        case "tanh":
        case "softmax":
          return emit(op(chosen), [after], after.order);
        // The browser builds a fused SiLU as "swish" and a fused LeakyReLU as a layer of its own (slope 0.01), which is what is carried.
        case "silu":
          return emit({ id: `${id}_act`, nodeId: node.id, kind: "silu", inputs: [after.op], params: {} } as IrOp, [after], after.order);
        case "leaky_relu":
          return emit({ id: `${id}_act`, nodeId: node.id, kind: "leaky_relu", inputs: [after.op], params: { negativeSlope: 0.01 } } as IrOp, [after], after.order);
        default:
          bad("unsupported-setting", `${label} with a ${chosen} activation is not in the portable subset yet.`);
          return null;
      }
    };
    const initNote = (kernelKeys: string[] = ["kernelInitializer"]) => {
      const kernel = kernelKeys.map((key) => String(c[key] ?? DEFAULT_KERNEL_INIT)).find((chosen) => chosen !== DEFAULT_KERNEL_INIT) ?? DEFAULT_KERNEL_INIT;
      const bias = String(c.biasInitializer ?? DEFAULT_BIAS_INIT);
      if (kernel !== DEFAULT_KERNEL_INIT || bias !== DEFAULT_BIAS_INIT) {
        note(node, "initializer", `${label} starts from ${kernel !== DEFAULT_KERNEL_INIT ? `${kernel} kernel weights` : `${bias} biases`}. The portable format starts every layer from Glorot-uniform weights and zero biases, so a run on the other runtime starts from those.`);
      }
    };
    const wholeNumber = (value: number, what: string, min = 1) => {
      if (!Number.isInteger(value) || value < min) {
        bad("bad-setting", `${label}: ${what} must be a whole number of at least ${min}.`);
        return false;
      }
      return true;
    };

    let out: Tensor | null = null;
    switch (node.type) {
      case "dense": {
        const units = setting(c.units, 128);
        if (!wholeNumber(units, "Units")) break;
        const bias = c.use_bias !== "false";
        initNote();
        if (first.order === "mixed") {
          bad("mixed-flatten", `${label} reads a vector made by joining a flattened feature map with other layers; the order of its weights would differ between the runtimes. Put Dense directly after the Flatten.`);
          break;
        }
        const dense = emit({ id, nodeId: node.id, kind: "dense", inputs: [first.op], params: { units, bias } }, [first], null);
        if (!dense) break;
        const inFeatures = first.shape[0];
        params([
          f32(`${id}.weight`, [units, inFeatures], { layer, var: "kernel", perm: [1, 0], ...(first.order ? { flattenFrom: { hwc: first.order.hwc } } : {}) }),
          ...(bias ? [f32(`${id}.bias`, [units], { layer, var: "bias" })] : []),
        ]);
        out = activate(dense);
        break;
      }
      case "conv2d": {
        const filters = setting(c.out_channels, 32);
        const kernel = setting(c.kernel_size, 3);
        const stride = setting(c.stride, 1);
        const padding = String(c.padding || "same");
        if (![wholeNumber(filters, "Filters"), wholeNumber(kernel, "Kernel"), wholeNumber(stride, "Stride")].every(Boolean)) break;
        if (padding !== "same" && padding !== "valid") {
          bad("bad-setting", `${label}: padding “${padding}” is not “same” or “valid”.`);
          break;
        }
        initNote();
        if (layout !== "NHWC" || first.shape.length !== 3) {
          // The shape check below says it properly; this only keeps the padding arithmetic from reading a vector.
          emit({ id, nodeId: node.id, kind: "conv2d", inputs: [first.op], params: { filters, kernel: [kernel, kernel], stride: [stride, stride], padding: { mode: "explicit", pads: [0, 0, 0, 0] }, dilation: [1, 1], bias: true } }, [first], null);
          break;
        }
        const pads = spatialPads(padding, first.shape[0], first.shape[1], [kernel, kernel], [stride, stride]);
        const conv = emit({ id, nodeId: node.id, kind: "conv2d", inputs: [first.op], params: { filters, kernel: [kernel, kernel], stride: [stride, stride], padding: { mode: "explicit", pads }, dilation: [1, 1], bias: true } }, [first], null);
        if (!conv) break;
        params([
          f32(`${id}.weight`, [filters, first.shape[2], kernel, kernel], { layer, var: "kernel", perm: [3, 2, 0, 1] }),
          f32(`${id}.bias`, [filters], { layer, var: "bias" }),
        ]);
        out = activate(conv);
        break;
      }
      case "max_pool2d":
      case "avg_pool2d": {
        const kernel = setting(c.kernel_size, 2);
        if (!wholeNumber(kernel, "Kernel")) break;
        // The window moves by its Stride; with none set, by its own size (what the browser has always done).
        const stride = poolStride(c);
        const padding = { mode: "explicit" as const, pads: [0, 0, 0, 0] as [number, number, number, number] };
        out = node.type === "max_pool2d"
          ? emit({ id, nodeId: node.id, kind: "maxpool2d", inputs: [first.op], params: { kernel: [kernel, kernel], stride: [stride, stride], padding } }, [first], null)
          : emit({ id, nodeId: node.id, kind: "avgpool2d", inputs: [first.op], params: { kernel: [kernel, kernel], stride: [stride, stride], padding, countIncludePad: false } }, [first], null);
        break;
      }
      case "global_avg_pool2d":
        out = emit({ id, nodeId: node.id, kind: "globalavgpool2d", inputs: [first.op], params: {} }, [first], null);
        break;
      case "global_max_pool2d":
        out = emit({ id, nodeId: node.id, kind: "globalmaxpool2d", inputs: [first.op], params: {} }, [first], null);
        break;
      case "embedding": {
        const vocab = setting(c.num_embeddings, 10000);
        const dim = setting(c.embedding_dim, 128);
        if (!wholeNumber(vocab, "Vocab Size") || !wholeNumber(dim, "Embed Dim")) break;
        const chosen = String(c.embeddingsInitializer ?? DEFAULT_KERNEL_INIT);
        if (chosen !== DEFAULT_KERNEL_INIT) {
          note(node, "initializer", `${label} starts from ${chosen} weights. The portable format starts every layer from Glorot-uniform weights, so a run on the other runtime starts from those.`);
        }
        const table = emit({ id, nodeId: node.id, kind: "embedding", inputs: [first.op], params: { vocab, dim } }, [first], null);
        if (!table) break;
        // TF.js keeps the table as [vocab, dim], and so does PyTorch: nothing to permute.
        params([f32(`${id}.weight`, [vocab, dim], { layer, var: "embeddings" })]);
        out = table;
        break;
      }
      case "conv1d": {
        const filters = setting(c.out_channels, 32);
        const kernel = setting(c.kernel_size, 3);
        const stride = setting(c.stride, 1);
        const padding = String(c.padding || "same");
        if (![wholeNumber(filters, "Filters"), wholeNumber(kernel, "Kernel"), wholeNumber(stride, "Stride")].every(Boolean)) break;
        if (padding !== "same" && padding !== "valid") {
          bad("bad-setting", `${label}: padding “${padding}” is not “same” or “valid”.`);
          break;
        }
        initNote();
        if (first.shape.length !== 2) {
          // The shape check says it properly; this only keeps the padding arithmetic from reading a vector or a feature map.
          emit({ id, nodeId: node.id, kind: "conv1d", inputs: [first.op], params: { filters, kernel, stride, padding: { mode: "explicit", pads: [0, 0] }, dilation: 1, bias: true } }, [first], null);
          break;
        }
        const pads = axisPads(padding, first.shape[0], kernel, stride);
        const conv = emit({ id, nodeId: node.id, kind: "conv1d", inputs: [first.op], params: { filters, kernel, stride, padding: { mode: "explicit", pads }, dilation: 1, bias: true } }, [first], null);
        if (!conv) break;
        // TF.js holds the kernel as [steps, in, out]; PyTorch as [out, in, steps].
        params([f32(`${id}.weight`, [filters, first.shape[1], kernel], { layer, var: "kernel", perm: [2, 1, 0] }), f32(`${id}.bias`, [filters], { layer, var: "bias" })]);
        out = activate(conv);
        break;
      }
      case "depthwise_conv2d":
      case "separable_conv2d":
      case "conv2d_transpose": {
        const separable = node.type === "separable_conv2d";
        const transposed = node.type === "conv2d_transpose";
        const filters = node.type === "depthwise_conv2d" ? 1 : setting(c.out_channels, transposed ? 64 : 32);
        const kernel = setting(c.kernel_size, 3);
        const stride = setting(c.stride, transposed ? 2 : 1);
        const padding = String(c.padding || "same");
        if (![wholeNumber(filters, "Filters"), wholeNumber(kernel, "Kernel"), wholeNumber(stride, "Stride")].every(Boolean)) break;
        if (padding !== "same" && padding !== "valid") {
          bad("bad-setting", `${label}: padding “${padding}” is not “same” or “valid”.`);
          break;
        }
        initNote(separable ? ["depthwiseInitializer", "pointwiseInitializer"] : node.type === "depthwise_conv2d" ? ["depthwiseInitializer"] : ["kernelInitializer"]);
        const mapped = layout === "NHWC" && first.shape.length === 3;
        const channels = mapped ? first.shape[2] : 1;
        let result: Tensor | null;
        if (transposed) {
          const edges = transposeEdges(padding, kernel, stride);
          // The shape check below says it properly when the input is no feature map; the amounts here are only what a map would get.
          const crop = { mode: "explicit" as const, pads: [edges.crop[0], edges.crop[0], edges.crop[1], edges.crop[1]] as [number, number, number, number] };
          result = emit({ id, nodeId: node.id, kind: "convtranspose2d", inputs: [first.op], params: { filters, kernel: [kernel, kernel], stride: [stride, stride], crop, outputPadding: [edges.extra, edges.extra], bias: true } }, [first], null);
          if (result && mapped) params([f32(`${id}.weight`, [channels, filters, kernel, kernel], { layer, var: "kernel", perm: [3, 2, 0, 1] }), f32(`${id}.bias`, [filters], { layer, var: "bias" })]);
        } else {
          const pads = mapped ? spatialPads(padding, first.shape[0], first.shape[1], [kernel, kernel], [stride, stride]) : ([0, 0, 0, 0] as [number, number, number, number]);
          const shared = { kernel: [kernel, kernel] as [number, number], stride: [stride, stride] as [number, number], padding: { mode: "explicit" as const, pads }, bias: true };
          result = separable
            ? emit({ id, nodeId: node.id, kind: "separableconv2d", inputs: [first.op], params: { ...shared, filters } }, [first], null)
            : emit({ id, nodeId: node.id, kind: "depthwiseconv2d", inputs: [first.op], params: shared }, [first], null);
          if (result && mapped) {
            // TF.js keeps a depthwise kernel as [kh, kw, in, 1] and a pointwise one as [1, 1, in, out]; PyTorch as [in, 1, kh, kw] and [out, in, 1, 1].
            params(
              separable
                ? [
                    f32(`${id}.depthwise.weight`, [channels, 1, kernel, kernel], { layer, var: "depthwise_kernel", perm: [2, 3, 0, 1] }),
                    f32(`${id}.pointwise.weight`, [filters, channels, 1, 1], { layer, var: "pointwise_kernel", perm: [3, 2, 0, 1] }),
                    f32(`${id}.pointwise.bias`, [filters], { layer, var: "bias" }),
                  ]
                : [f32(`${id}.weight`, [channels, 1, kernel, kernel], { layer, var: "depthwise_kernel", perm: [2, 3, 0, 1] }), f32(`${id}.bias`, [channels], { layer, var: "bias" })],
            );
          }
        }
        out = result;
        break;
      }
      case "max_pool1d":
      case "avg_pool1d": {
        const kernel = setting(c.kernel_size, 2);
        if (!wholeNumber(kernel, "Kernel")) break;
        out = emit({ id, nodeId: node.id, kind: node.type === "max_pool1d" ? "maxpool1d" : "avgpool1d", inputs: [first.op], params: { kernel, stride: poolStride(c) } } as IrOp, [first], null);
        break;
      }
      case "flatten": {
        const order: Order = first.shape.length === 3 && layout === "NHWC" ? { hwc: [first.shape[0], first.shape[1], first.shape[2]] } : first.order;
        out = emit({ id, nodeId: node.id, kind: "flatten", inputs: [first.op], params: {} }, [first], order);
        break;
      }
      case "lstm":
      case "gru":
      case "simple_rnn": {
        const plan = recurrentPlan(node)!;
        const units = setting(c.hidden_size, node.type === "simple_rnn" ? 64 : 128);
        if (!wholeNumber(units, "Hidden Size")) break;
        const rate = node.type === "lstm" ? Number(c.dropout || 0) : 0;
        if (!(rate >= 0 && rate < 1)) {
          bad("bad-setting", `${label}: the dropout rate must be at least 0 and below 1.`);
          break;
        }
        const kernelInit = String(c.kernelInitializer ?? DEFAULT_KERNEL_INIT);
        const recurrentInit = String(c.recurrentInitializer ?? "orthogonal");
        const biasInit = String(c.biasInitializer ?? DEFAULT_BIAS_INIT);
        if (kernelInit !== DEFAULT_KERNEL_INIT || recurrentInit !== "orthogonal" || biasInit !== DEFAULT_BIAS_INIT) {
          note(node, "initializer", `${label} starts from its own initializers. The portable format starts a recurrent layer from Glorot-uniform and orthogonal weights, so a run on the other runtime starts from those.`);
        }
        const gates = node.type === "lstm" ? 4 : node.type === "gru" ? 3 : 1;
        let current: Tensor = first;
        for (let step = 0; step < plan.stacked; step++) {
          const opName = step === 0 ? id : `${id}_${step + 1}`;
          takenIds.add(opName);
          const tfLayerName = step === 0 ? layer : `${layer}_${step + 1}`;
          const returnSequences = step === plan.stacked - 1 ? c.return_sequences === "true" : true;
          const features = current.shape[1];
          const next = emit({ id: opName, nodeId: node.id, kind: node.type, inputs: [current.op], params: { units, returnSequences, bidirectional: plan.bidirectional, dropout: rate } } as IrOp, [current], null);
          if (!next) break;
          for (const side of plan.bidirectional ? ["forward", "backward"] : [""]) {
            const prefix = side ? `${side}_` : "";
            const tfVar = (name: string) => (side ? `${side}/${name}` : name);
            params([
              f32(`${opName}.${prefix}kernel`, [features, gates * units], { layer: tfLayerName, var: tfVar("kernel") }),
              f32(`${opName}.${prefix}recurrent_kernel`, [units, gates * units], { layer: tfLayerName, var: tfVar("recurrent_kernel") }),
              f32(`${opName}.${prefix}bias`, [gates * units], { layer: tfLayerName, var: tfVar("bias") }),
            ]);
          }
          current = next;
          out = next;
        }
        break;
      }
      case "mish":
        out = emit({ id, nodeId: node.id, kind: "mish", inputs: [first.op], params: {} }, [first], first.order);
        break;
      case "group_norm":
      case "instance_norm":
      case "rms_norm": {
        if (first.order) {
          bad("norm-after-flatten", `${label} right after a Flatten of a feature map is not in the portable subset yet: its per-feature numbers are kept in a different order by the two libraries. Put it before the Flatten, or after a Dense layer.`);
          break;
        }
        const channels = first.shape[featureAxis(first.shape, layout)];
        if (c.num_channels !== undefined && node.type === "group_norm" && Number(c.num_channels) !== channels) {
          note(node, "size-from-input", `${label} says ${c.num_channels} channels, but the layer before it makes ${channels}. The portable model takes the number from the layer before it.`);
        }
        if (c.num_features !== undefined && node.type === "instance_norm" && Number(c.num_features) !== channels) {
          note(node, "size-from-input", `${label} says ${c.num_features} features, but the layer before it makes ${channels}. The portable model takes the number from the layer before it.`);
        }
        if (node.type === "group_norm") {
          const groups = setting(c.num_groups, 32);
          if (!wholeNumber(groups, "Groups")) break;
          out = emit({ id, nodeId: node.id, kind: "groupnorm", inputs: [first.op], params: { groups, epsilon: 1e-5 } }, [first], null);
        } else if (node.type === "instance_norm") {
          out = emit({ id, nodeId: node.id, kind: "instancenorm", inputs: [first.op], params: { epsilon: 1e-5 } }, [first], null);
        } else {
          out = emit({ id, nodeId: node.id, kind: "rmsnorm", inputs: [first.op], params: { epsilon: 1e-6 } }, [first], null);
        }
        if (out && channels !== undefined) params(node.type === "rms_norm" ? [f32(`${id}.weight`, [channels])] : [f32(`${id}.weight`, [channels]), f32(`${id}.bias`, [channels])]);
        break;
      }
      case "adaptive_avg_pool2d": {
        const sizes = String(c.output_size ?? "1,1").split(",").map((part) => parseInt(part.trim(), 10)).filter((n) => !Number.isNaN(n));
        if ((sizes.length !== 1 && sizes.length !== 2) || sizes.some((n) => n < 1)) {
          bad("bad-setting", `${label}: the Output Size is one or two sizes of at least 1, such as 2,2.`);
          break;
        }
        out = emit({ id, nodeId: node.id, kind: "adaptiveavgpool2d", inputs: [first.op], params: { output: [sizes[0], sizes[sizes.length - 1]] } }, [first], null);
        break;
      }
      case "permute": {
        if (first.shape.length !== 2) {
          bad("unsupported-setting", `${label} of ${first.shape.length === 3 ? "a feature map" : "a vector"} is not in the portable subset: it reorders the two axes of a sequence ([steps, features]).`);
          break;
        }
        // The axes after the batch, counted from 1; a leading 0 (the batch itself) is accepted and ignored, as the Keras code does.
        const dims = String(c.dims ?? "0,2,1").split(",").map((part) => parseInt(part.trim(), 10)).filter((n) => !Number.isNaN(n) && n !== 0);
        out = emit({ id, nodeId: node.id, kind: "permute", inputs: [first.op], params: { dims } }, [first], null);
        break;
      }
      case "repeat_vector": {
        const n = setting(c.n, 32);
        if (!wholeNumber(n, "Repeats")) break;
        if (first.order) {
          bad("norm-after-flatten", `${label} right after a Flatten of a feature map is not in the portable subset: the order of its numbers differs between the two libraries. Put a Dense layer between them.`);
          break;
        }
        out = emit({ id, nodeId: node.id, kind: "repeatvector", inputs: [first.op], params: { n } }, [first], null);
        break;
      }
      case "time_distributed": {
        const units = setting(c.units, 64);
        if (!wholeNumber(units, "Units")) break;
        out = emit({ id, nodeId: node.id, kind: "timedense", inputs: [first.op], params: { units, bias: true } }, [first], null);
        if (out) params([f32(`${id}.weight`, [units, first.shape[1]]), f32(`${id}.bias`, [units])]);
        break;
      }
      case "bidirectional": {
        const units = setting(c.hidden_size, 128);
        if (!wholeNumber(units, "Hidden Size")) break;
        const kind = String(c.rnn_type) === "gru" ? "gru" : "lstm";
        const gates = kind === "lstm" ? 4 : 3;
        const features = first.shape[1];
        out = emit({ id, nodeId: node.id, kind, inputs: [first.op], params: { units, returnSequences: false, bidirectional: true, dropout: 0 } } as IrOp, [first], null);
        if (out) {
          for (const side of ["forward", "backward"]) {
            params([f32(`${id}.${side}_kernel`, [features, gates * units]), f32(`${id}.${side}_recurrent_kernel`, [units, gates * units]), f32(`${id}.${side}_bias`, [gates * units])]);
          }
        }
        break;
      }
      case "conv1d_transpose": {
        const filters = setting(c.out_channels, 64);
        const kernel = setting(c.kernel_size, 3);
        const stride = setting(c.stride, 2);
        if (![wholeNumber(filters, "Filters"), wholeNumber(kernel, "Kernel"), wholeNumber(stride, "Stride")].every(Boolean)) break;
        // Keras's Conv1DTranspose with padding "same" (what the Python code of this layer writes): `size · stride` steps out.
        const edges = transposeEdges("same", kernel, stride);
        out = emit({ id, nodeId: node.id, kind: "convtranspose1d", inputs: [first.op], params: { filters, kernel, stride, crop: { mode: "explicit", pads: edges.crop }, outputPadding: edges.extra, bias: true } }, [first], null);
        if (out) params([f32(`${id}.weight`, [first.shape[1], filters, kernel]), f32(`${id}.bias`, [filters])]);
        break;
      }
      case "multi_head_attention":
      case "self_attention":
      case "cross_attention": {
        const cross = node.type === "cross_attention";
        const { heads, dim, dropout } = cross ? { heads: setting(c.num_heads, 8), dim: setting(c.embed_dim, 512), dropout: 0 } : attentionSettings(node);
        const features = first.shape[1];
        const memoryFeatures = cross ? sources[1]?.shape[1] : features;
        const made3 = cross
          ? emit({ id, nodeId: node.id, kind: "crossattention", inputs: sources.map((s) => s.op), params: { heads, dim } }, sources, null)
          : emit({ id, nodeId: node.id, kind: "attention", inputs: [first.op], params: { heads, dim, dropout } }, [first], null);
        if (!made3 || memoryFeatures === undefined) break;
        const size = dim / heads;
        const projections: Parameter[] = [];
        for (let h = 0; h < heads; h++) {
          const tfLayerOf = (letter: string) => `${layer}_${letter}${h}`;
          projections.push(
            f32(`${id}.q.${h}.weight`, [size, features], cross ? undefined : { layer: tfLayerOf("q"), var: "kernel", perm: [1, 0] }),
            f32(`${id}.q.${h}.bias`, [size], cross ? undefined : { layer: tfLayerOf("q"), var: "bias" }),
            f32(`${id}.k.${h}.weight`, [size, memoryFeatures], cross ? undefined : { layer: tfLayerOf("k"), var: "kernel", perm: [1, 0] }),
            f32(`${id}.k.${h}.bias`, [size], cross ? undefined : { layer: tfLayerOf("k"), var: "bias" }),
            f32(`${id}.v.${h}.weight`, [size, memoryFeatures], cross ? undefined : { layer: tfLayerOf("v"), var: "kernel", perm: [1, 0] }),
            f32(`${id}.v.${h}.bias`, [size], cross ? undefined : { layer: tfLayerOf("v"), var: "bias" }),
          );
        }
        projections.push(f32(`${id}.out.weight`, [dim, dim], cross ? undefined : { layer, var: "kernel", perm: [1, 0] }), f32(`${id}.out.bias`, [dim], cross ? undefined : { layer, var: "bias" }));
        params(projections);
        out = made3;
        break;
      }
      case "positional_encoding": {
        const maxLen = setting(c.max_len, 512);
        if (!wholeNumber(maxLen, "Max Length")) break;
        if (c.d_model !== undefined && first.shape[1] !== undefined && Number(c.d_model) !== first.shape[1]) {
          note(node, "size-from-input", `${label} says D Model ${c.d_model}, but the layer before it makes ${first.shape[1]} features. The portable model takes the number from the layer before it.`);
        }
        out = emit({ id, nodeId: node.id, kind: "positionalencoding", inputs: [first.op], params: { maxLen } }, [first], null);
        break;
      }
      case "transformer_encoder":
      case "transformer_decoder": {
        const decoder = node.type === "transformer_decoder";
        const dModel = setting(c.d_model, 512);
        const heads = setting(c.nhead, 8);
        const layers = setting(c.num_layers, 6);
        const ff = setting(c.dim_feedforward, 2048);
        const dropout = Number(c.dropout ?? 0.1);
        if (![wholeNumber(dModel, "D Model"), wholeNumber(heads, "Num Heads"), wholeNumber(layers, "Num Layers"), wholeNumber(ff, "FFN Dim")].every(Boolean)) break;
        if (!(dropout >= 0 && dropout < 1)) {
          bad("bad-setting", `${label}: the dropout rate must be at least 0 and below 1.`);
          break;
        }
        const made4 = emit({ id, nodeId: node.id, kind: decoder ? "transformerdecoder" : "transformerencoder", inputs: sources.map((s) => s.op), params: { dModel, heads, layers, ff, dropout } } as IrOp, sources, null);
        if (!made4) break;
        const attention = (prefix: string) => [
          f32(`${prefix}.in_proj_weight`, [3 * dModel, dModel]), f32(`${prefix}.in_proj_bias`, [3 * dModel]),
          f32(`${prefix}.out_proj.weight`, [dModel, dModel]), f32(`${prefix}.out_proj.bias`, [dModel]),
        ];
        const norm = (prefix: string) => [f32(`${prefix}.weight`, [dModel]), f32(`${prefix}.bias`, [dModel])];
        for (let n = 0; n < layers; n++) {
          const at = `${id}.layers.${n}`;
          params([
            ...attention(`${at}.self_attn`),
            ...(decoder ? attention(`${at}.multihead_attn`) : []),
            f32(`${at}.linear1.weight`, [ff, dModel]), f32(`${at}.linear1.bias`, [ff]),
            f32(`${at}.linear2.weight`, [dModel, ff]), f32(`${at}.linear2.bias`, [dModel]),
            ...norm(`${at}.norm1`), ...norm(`${at}.norm2`), ...(decoder ? norm(`${at}.norm3`) : []),
          ]);
        }
        out = made4;
        break;
      }
      case "feed_forward": {
        const dModel = setting(c.d_model, 512);
        const ff = setting(c.d_ff, 2048);
        const dropout = Number(c.dropout ?? 0.1);
        const activation = String(c.activation || "gelu");
        if (![wholeNumber(dModel, "D Model"), wholeNumber(ff, "FFN Dim")].every(Boolean)) break;
        if (!(dropout >= 0 && dropout < 1)) {
          bad("bad-setting", `${label}: the dropout rate must be at least 0 and below 1.`);
          break;
        }
        if (!["relu", "gelu", "silu", "sigmoid", "tanh", "mish", "none"].includes(activation)) {
          bad("unsupported-setting", `${label} with a ${activation} activation is not in the portable subset yet.`);
          break;
        }
        if (first.order) {
          bad("norm-after-flatten", `${label} right after a Flatten of a feature map is not in the portable subset: the order of its numbers differs between the two libraries. Put a Dense layer between them.`);
          break;
        }
        out = emit({ id, nodeId: node.id, kind: "feedforward", inputs: [first.op], params: { dModel, ff, activation: activation as "relu", dropout } }, [first], null);
        if (out) params([f32(`${id}.linear1.weight`, [ff, first.shape[first.shape.length - 1]]), f32(`${id}.linear1.bias`, [ff]), f32(`${id}.linear2.weight`, [dModel, ff]), f32(`${id}.linear2.bias`, [dModel])]);
        break;
      }
      case "reshape": {
        if (first.shape.length > 2 || first.order) {
          bad("unsupported-setting", `${label} of a feature map is not in the portable subset: the two libraries order it differently. Reshape a vector or a sequence only.`);
          break;
        }
        const asked = String(c.shape ?? "").split(",").map((part) => parseInt(part.trim(), 10)).filter((n) => !Number.isNaN(n));
        const size = first.shape.reduce((a, b) => a * b, 1);
        const free = asked.filter((n) => n === -1).length;
        const known = asked.filter((n) => n !== -1).reduce((a, b) => a * b, 1);
        const target = free === 1 && known > 0 && size % known === 0 ? asked.map((n) => (n === -1 ? size / known : n)) : asked;
        if (target.length < 1 || target.length > 2 || target.some((n) => n <= 0)) {
          bad("bad-setting", `${label}: the portable format reads a Target Shape of one or two sizes, such as 3,2.`);
          break;
        }
        out = emit({ id, nodeId: node.id, kind: "reshape", inputs: [first.op], params: { shape: target } }, [first], null);
        break;
      }
      case "batch_norm":
      case "layer_norm": {
        if (first.shape.length === 2 && node.type === "batch_norm") {
          bad("unsupported-setting", `${label} over a sequence is not in the portable subset yet: the two libraries take different axes as the features. Use Layer Norm, or put it after the recurrent layers.`);
          break;
        }
        if (first.order) {
          bad("norm-after-flatten", `${label} right after a Flatten of a feature map is not in the portable subset yet: its per-feature numbers are kept in a different order by the two libraries. Put it before the Flatten, or after a Dense layer.`);
          break;
        }
        const features = first.shape[featureAxis(first.shape, layout)];
        if (node.type === "batch_norm") {
          // The canvas's Momentum is PyTorch's (the weight a batch gets); TensorFlow.js's, and the IR's running-average decay, is what the old average keeps.
          const decay = tfBatchNormMomentum(c.momentum);
          if (!(decay >= 0 && decay < 1)) {
            bad("bad-setting", `${label}: momentum must be above 0 and at most 1.`);
            break;
          }
          if (c.num_features !== undefined && Number(c.num_features) !== features) {
            note(node, "size-from-input", `${label} says ${c.num_features} features, but the layer before it makes ${features}. The browser takes the number from the layer before it, and so does the portable model.`);
          }
          out = emit({ id, nodeId: node.id, kind: "batchnorm", inputs: [first.op], params: { epsilon: 0.001, runningAverageDecay: decay } }, [first], null);
          if (out) {
            params([
              f32(`${id}.weight`, [features], { layer, var: "gamma" }),
              f32(`${id}.bias`, [features], { layer, var: "beta" }),
              f32(`${id}.running_mean`, [features], { layer, var: "moving_mean" }, true),
              f32(`${id}.running_var`, [features], { layer, var: "moving_variance" }, true),
            ]);
          }
        } else {
          if (c.normalized_shape !== undefined && String(c.normalized_shape).trim() !== String(features)) {
            note(node, "size-from-input", `${label} says Norm Shape ${c.normalized_shape}, but the last axis of the layer before it is ${features}. The browser normalises over the last axis, and so does the portable model.`);
          }
          out = emit({ id, nodeId: node.id, kind: "layernorm", inputs: [first.op], params: { epsilon: 0.001 } }, [first], null);
          if (out) params([f32(`${id}.weight`, [features], { layer, var: "gamma" }), f32(`${id}.bias`, [features], { layer, var: "beta" })]);
        }
        break;
      }
      case "dropout": {
        const rate = Number(c.p ?? 0.5);
        if (!(rate >= 0 && rate < 1)) {
          bad("bad-setting", `${label}: the rate must be at least 0 and below 1.`);
          break;
        }
        out = emit({ id, nodeId: node.id, kind: "dropout", inputs: [first.op], params: { rate } }, [first], first.order);
        break;
      }
      case "spatial_dropout1d":
      case "alpha_dropout": {
        const rate = Number(c.p ?? (node.type === "alpha_dropout" ? 0.1 : 0.2));
        if (!(rate >= 0 && rate < 1)) {
          bad("bad-setting", `${label}: the rate must be at least 0 and below 1.`);
          break;
        }
        out = emit({ id, nodeId: node.id, kind: node.type === "alpha_dropout" ? "alphadropout" : "spatialdropout1d", inputs: [first.op], params: { rate } }, [first], first.order);
        break;
      }
      case "relu":
      case "silu":
      case "sigmoid":
        out = emit({ id, nodeId: node.id, kind: node.type, inputs: [first.op], params: {} } as IrOp, [first], first.order);
        break;
      case "tanh_act":
        out = emit({ id, nodeId: node.id, kind: "tanh", inputs: [first.op], params: {} }, [first], first.order);
        break;
      case "gelu":
        out = emit({ id, nodeId: node.id, kind: "gelu", inputs: [first.op], params: { approximate: "none" } }, [first], first.order);
        break;
      case "leaky_relu":
        out = emit({ id, nodeId: node.id, kind: "leaky_relu", inputs: [first.op], params: { negativeSlope: setting(c.negative_slope, 0.01) } }, [first], first.order);
        break;
      case "softmax": {
        const axis = setting(c.dim, -1);
        if (axis !== -1 && axis !== first.shape.length) {
          bad("unsupported-setting", `${label} over axis ${axis}: the portable format applies Softmax over the last axis only.`);
          break;
        }
        out = emit({ id, nodeId: node.id, kind: "softmax", inputs: [first.op], params: {} }, [first], first.order);
        break;
      }
      case "add":
      case "multiply":
      case "average":
      case "subtract": {
        const orders = sources.map((s) => s.order);
        const same = orders.every((o) => o === null) || (orders.every((o) => o && o !== "mixed") && orders.every((o) => JSON.stringify(o) === JSON.stringify(orders[0])));
        if (!same) {
          bad("mixed-flatten", `${label} joins a flattened feature map with another vector. The two libraries order a flattened map differently, so the sum would pair different elements.`);
          break;
        }
        out = emit({ id, nodeId: node.id, kind: node.type, inputs: sources.map((s) => s.op), params: {} } as IrOp, sources, orders[0]);
        break;
      }
      case "concatenate": {
        const axis = first.shape.length - 1;
        // The browser joins on the Axis field (counted with the batch as axis 0, so -1 or the example's rank is its last axis). The portable model joins on the last axis only.
        const chosen = c.axis === undefined || c.axis === "" ? null : Number(c.axis);
        if (chosen !== null && chosen !== -1 && chosen !== first.shape.length) {
          bad("unsupported-setting", `${label} joins on axis ${chosen}: the portable format joins on the last axis (channels or features) only.`);
          break;
        }
        out = emit({ id, nodeId: node.id, kind: "concat", inputs: sources.map((s) => s.op), params: { axis } }, sources, sources.some((s) => s.order) ? "mixed" : null);
        break;
      }
      default:
        // A type the table calls portable but this switch does not handle is a bug in the compiler, not in the design.
        bad("internal", `${label} is listed as portable, but the compiler has no lowering for it.`);
    }

    if (!ok || !out) {
      poisoned.add(node.id);
      continue;
    }
    tensors.set(node.id, out);
    nodeShapes.set(node.id, out.shape);
    opsOfNode.set(node.id, made);
    // A layer the browser has no TF.js layer for is said so on its ops: the design trains on PyTorch and deploys as ONNX.
    if (isPyTorchOnlyLayerType(node.type)) for (const op of ops) if (made.includes(op.id)) op.pytorchOnly = true;
  }

  // ── Where the model ends ────────────────────────────────────────────────────────────────────────────
  const layerIds = new Set([...tensors.keys()].filter((nodeId) => nodeId !== inputs[0].id));
  const feedsLayer = new Set(connections.filter((c) => layerIds.has(c.toNode) && layerIds.has(c.fromNode)).map((c) => c.fromNode));
  const ends = [...layerIds].filter((nodeId) => !feedsLayer.has(nodeId));
  let output: Lowered["output"] = null;
  if (!diagnostics.some((d) => d.severity === "blocker")) {
    if (layerIds.size === 0) blocker(undefined, "no-layers", "The model has no layers between the Input and the Output.");
    else if (ends.length > 1) blocker(nodes.find((n) => n.id === ends[1]), "many-ends", `${ends.length} layers lead nowhere: a model has one end. Connect them into one, or remove the extra.`);
    else {
      const tensor = tensors.get(ends[0])!;
      const last = ops.find((op) => op.id === tensor.op)!;
      if (tensor.order) {
        blocker(nodes.find((n) => n.id === ends[0]), "mixed-flatten", "The model ends in a flattened feature map, whose element order differs between the runtimes. End it in a Dense layer.");
      }
      output = { opId: tensor.op, nodeId: ends[0], shape: tensor.shape, endsIn: last.kind === "softmax" ? "softmax" : last.kind === "sigmoid" ? "sigmoid" : "other" };
    }
  }

  // ── Optimizer (the last one on the canvas wins, as in the generated code) ────────────────────────────
  let optimizer: Training["optimizer"] = DEFAULT_OPTIMIZER;
  let lossNodeType: Lowered["lossNodeType"] = null;
  for (const node of sorted) {
    const c = node.config;
    switch (node.type) {
      case "cross_entropy":
      case "mse_loss":
      case "bce_loss":
        lossNodeType = node.type;
        if (node.type === "cross_entropy" && Number(c.label_smoothing) > 0) {
          note(node, "browser-ignores-label-smoothing", `${labelOf(node)} has Label Smoothing ${c.label_smoothing}, but the browser's loss does not smooth labels. The portable model does not either.`);
        }
        break;
      case "adam": {
        const [beta1, beta2] = parseBetas(c.betas);
        optimizer = { kind: "adam", lr: setting(c.lr, 0.001), beta1, beta2, epsilon: setting(c.epsilon, 1e-7), weightDecay: 0 };
        if (Number(c.weight_decay) > 0) note(node, "browser-ignores-weight-decay", `${labelOf(node)} has Weight Decay ${c.weight_decay}, but the browser's Adam has none (AdamW does). The portable model does not apply it either.`);
        break;
      }
      case "adamw": {
        const [beta1, beta2] = parseBetas(c.betas);
        optimizer = { kind: "adamw", lr: setting(c.lr, 0.001), beta1, beta2, epsilon: setting(c.epsilon, 1e-7), weightDecay: Number(c.weight_decay) || 0 };
        break;
      }
      case "sgd":
        optimizer = { kind: "sgd", lr: setting(c.lr, 0.01), momentum: Number(c.momentum) || 0, nesterov: false };
        break;
      case "rmsprop":
        // tf.train.rmsprop(lr, decay, momentum, epsilon, centered): the runner reproduces TensorFlow.js's update, which is not PyTorch's (lib/portable/runner/python/common.py).
        optimizer = { kind: "rmsprop", lr: setting(c.lr, 0.001), rho: c.decay !== undefined ? Number(c.decay) : 0.9, momentum: Number(c.momentum) || 0, epsilon: setting(c.epsilon, 1e-7), centered: c.centered === "true" };
        break;
      default:
        break;
    }
  }

  return result({ input, ops, parameters, output, nodeShapes, opsOfNode, optimizer, lossNodeType });
}

/** Whether the design can be handed to another runtime, and what keeps it from being. Needs only the graph. */
export function portabilityOf(graph: ModelGraph): Portability {
  const { diagnostics } = lowerGraph(graph);
  const blockers = diagnostics.filter((d) => d.severity === "blocker");
  const notes = diagnostics.filter((d) => d.severity === "note");
  return { portable: blockers.length === 0, blockers, notes, blockedNodeIds: [...new Set(blockers.flatMap((d) => (d.nodeId ? [d.nodeId] : [])))] };
}

// ─── The whole IR ──────────────────────────────────────────────────────────────────────────────────────

export interface CompileInput {
  graph: ModelGraph;
  /** The design this IR belongs to (a project-format identifier). */
  designId: string;
  /** `sha256:…` of the design's graph.json, recorded as provenance. */
  graphHash: string;
  /** The dataset the design trains on. Without one the IR cannot name its target, classes or split. */
  dataset: SharedDataset | null | undefined;
  /** The Train dialog's settings. */
  training?: Partial<TrainingSettings>;
  seed?: number;
}

export type CompileResult =
  | { ok: true; ir: Ir; notes: PortabilityDiagnostic[]; lowered: Lowered }
  | { ok: false; diagnostics: PortabilityDiagnostic[] };

export function fromBuilderGraph(input: CompileInput): CompileResult {
  const { graph, dataset } = input;
  const lowered = lowerGraph(graph);
  const diagnostics = [...lowered.diagnostics];
  const refuse = (): CompileResult => ({ ok: false, diagnostics });
  const add = (code: string, message: string, nodeId?: string) => diagnostics.push({ id: `${code}:${nodeId ?? "graph"}`, severity: "blocker", code, message, ...(nodeId ? { nodeId } : {}) });
  if (!lowered.ok || !lowered.input || !lowered.output) return refuse();

  const heads = collectOutputHeads(graph.nodes);
  const outputNode = graph.nodes.find((node) => node.type === "output");
  if (!dataset) {
    add("no-dataset", "Bind a dataset first: the portable model names its target column, the order of its classes and its train/validation split.");
    return refuse();
  }
  if (heads.length !== 1) {
    add("no-target", `No Output layer names a target column. Add an Output layer and choose the column of ${dataset.name} to predict.`, outputNode?.id);
    return refuse();
  }
  const head = heads[0];
  const headNode = graph.nodes.find((node) => node.type === "output" && String(node.config.targetColumn ?? "").trim() === head.targetColumn);
  if (!dataset.headers.includes(head.targetColumn)) {
    add("target-missing", `The Output layer targets “${head.targetColumn}”, which is not a column of ${dataset.name}.`, headNode?.id);
    return refuse();
  }

  // The data: what the browser feeds the model, as the generated code builds it.
  const image = isImageManifest(dataset);
  let features: Ir["data"]["features"];
  if (image) {
    if (lowered.input.layout !== "NHWC") add("input-data-mismatch", `${dataset.name} holds images, so the Input must be [height, width, channels]; it is [${lowered.input.shape.join(", ")}].`);
    features = { image: { column: "media_ref", shape: lowered.input.shape.length === 3 ? lowered.input.shape : [1, 1, 1] } };
  } else {
    const columns = fedFeatureColumns(dataset, graph.nodes);
    // A table may feed an image- or sequence-shaped Input whose sizes multiply to its columns: the browser reshapes each row, as the Python runner does.
    const size = lowered.input.shape.reduce((a, b) => a * b, 1);
    if (columns.length === 0) add("no-features", `${dataset.name} has no feature columns left once the target is taken out.`);
    else if (columns.length !== size) add("input-data-mismatch", `Input is [${lowered.input.shape.join(", ")}] (${size} numbers), but ${dataset.name} feeds ${columns.length} feature ${columns.length === 1 ? "column" : "columns"}.`, inputNodeId(graph));
    features = columns.length ? columns : ["?"];
  }

  const task = head.taskType;
  const allowed = LOSS_OPTIONS_BY_TASK_TYPE[task] ?? [];
  if (!allowed.includes(head.lossFn)) add("loss-task-mismatch", `${LOSS_NAMES[head.lossFn] ?? head.lossFn} does not fit a ${task} head. Use ${allowed.map((l) => LOSS_NAMES[l] ?? l).join(" or ")}.`, headNode?.id);
  const classes = task === "regression" ? [] : computeLabelValues(dataset, head.targetColumn);
  if (task === "classification" && classes.length < 2) add("classes", `${head.targetColumn} has ${classes.length} distinct ${classes.length === 1 ? "value" : "values"} in the loaded rows; a classification needs at least two.`, headNode?.id);
  if (task === "binary" && classes.length !== 2) add("classes", `${head.targetColumn} has ${classes.length} distinct values, but a binary task has exactly two.`, headNode?.id);

  // The model's last layer against the head: the size, and what the loss reads.
  const outShape = lowered.output.shape;
  const wantUnits = task === "classification" ? classes.length : 1;
  if (outShape.length !== 1) add("output-shape", `The model ends in [${outShape.join(", ")}]; the last layer must give one number per ${task === "regression" ? "target" : "class"}. End it in a Dense layer.`, lowered.output.nodeId);
  else if (wantUnits > 0 && outShape[0] !== wantUnits) add("output-units", `The last layer has ${outShape[0]} units, but ${head.targetColumn} needs ${wantUnits} (${task}).`, lowered.output.nodeId);
  const endsIn = lowered.output.endsIn;
  const wantEnd = task === "classification" ? "softmax" : task === "binary" ? "sigmoid" : null;
  if (wantEnd && endsIn !== wantEnd) {
    add("loss-reads-probabilities", `A ${task} head's loss reads the model's outputs as probabilities, but the model ends in ${endsIn === "other" ? "a layer that is not " + wantEnd : endsIn}. End it in ${wantEnd}.`, lowered.output.nodeId);
  }
  if (lowered.lossNodeType && !LOSS_NODE_FOR_TASK[lowered.lossNodeType].includes(task)) {
    diagnostics.push({ id: "loss-node-ignored:graph", severity: "note", code: "loss-node-ignored", message: "A loss layer on the canvas is not the one the Output layer's loss names. The browser uses the Output layer's, and so does the portable model." });
  }
  if (diagnostics.some((d) => d.severity === "blocker")) return refuse();

  const settings = { ...DEFAULT_TRAINING, ...input.training };
  const lossKind: Training["loss"]["kind"] = task === "regression" ? (head.lossFn === "mae" ? "mae" : head.lossFn === "huber" ? "huber" : "mse") : task === "binary" ? "bce" : "cross_entropy";
  const training: Training = {
    loss: { kind: lossKind, from: task === "regression" ? "values" : "probabilities", labelSmoothing: 0 },
    optimizer: lowered.optimizer,
    epochs: Math.max(1, Math.floor(settings.epochs)),
    batchSize: Math.max(1, Math.floor(settings.batchSize)),
    shuffle: settings.shuffle,
    seed: input.seed ?? (typeof settings.seed === "number" && Number.isFinite(settings.seed) ? Math.trunc(settings.seed) : DEFAULT_SEED),
    // The browser's early stopping watches the validation loss, or the training loss when no rows are held out (the per-batch image loop has none).
    earlyStopping: settings.earlyStoppingEnabled ? { monitor: image ? "loss" : "val_loss", patience: Math.max(1, Math.floor(settings.earlyStoppingPatience)) } : null,
  };

  const ir: Ir = {
    irVersion: IR_VERSION,
    designId: input.designId,
    input: lowered.input,
    ops: lowered.ops,
    output: { id: lowered.output.opId, kind: task === "regression" ? "values" : "probabilities" },
    parameters: lowered.parameters,
    training,
    data: { task, features, target: head.targetColumn, classes, split: { column: "__split" } },
    provenance: { graphHash: input.graphHash as Ir["provenance"]["graphHash"], compiler: COMPILER_NAME },
  };

  // The compiler checks its own work: the IR must satisfy the schema, and its shapes must come out as the ones the lowering saw.
  const parsed = irSchema.safeParse(ir);
  if (!parsed.success) {
    add("internal", `The compiler produced an IR that does not validate (${parsed.error.issues[0]?.path.join(".") || "root"}: ${parsed.error.issues[0]?.message}). This is a bug, not a problem with the design.`);
    return refuse();
  }
  try {
    const shapes = inferIrShapes(ir);
    for (const [nodeId, shape] of lowered.nodeShapes) {
      const last = lowered.opsOfNode.get(nodeId)?.at(-1);
      const again = last ? shapes.get(last) : undefined;
      if (again && JSON.stringify(again) !== JSON.stringify(shape)) throw new IrShapeError(last!, `came out as [${again.join(", ")}] on re-inference, but [${shape.join(", ")}] while compiling.`);
    }
  } catch (error) {
    if (!(error instanceof IrShapeError)) throw error;
    add("internal", `The compiler's shapes disagree with the IR's (${error.opId} ${error.message}). This is a bug, not a problem with the design.`);
    return refuse();
  }
  return { ok: true, ir: parsed.data, notes: diagnostics.filter((d) => d.severity === "note"), lowered };
}

const LOSS_NAMES: Record<string, string> = {
  categorical_crossentropy: "Categorical crossentropy",
  sparse_categorical_crossentropy: "Sparse categorical crossentropy",
  binary_crossentropy: "Binary crossentropy",
  mse: "Mean squared error",
  mae: "Mean absolute error",
  huber: "Huber",
};

const LOSS_NODE_FOR_TASK: Record<NonNullable<Lowered["lossNodeType"]>, string[]> = {
  cross_entropy: ["classification"],
  bce_loss: ["binary"],
  mse_loss: ["regression"],
};

function inputNodeId(graph: ModelGraph): string | undefined {
  return graph.nodes.find((node) => node.type === "input")?.id;
}
