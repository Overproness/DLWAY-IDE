// Writing each kind of layer a TensorFlow.js model can have as ONNX. Every converter is given the layer (its settings and its weights) and the tensors that come in, adds nodes to
// the graph and says what comes out. Tensors stay in Keras's layout (channels last) between layers, so a layer's output is what the next layer of the Keras model reads;
// a convolution or a pool turns its input to the layout ONNX's operators work in and back, and ONNX Runtime removes the turns that cancel.
//
// A layer or a setting that is not here is named and the model is not exported: a model exported wrongly would answer wrongly, and the TF.js targets do not depend on this.

import { Graph, type Tensor } from "./graph";
import { attr, type AttributeValue } from "./proto";
import type { Weight } from "./weights";

export interface LayerSpec {
  name: string;
  className: string;
  // The settings are JSON of any shape; each converter reads the ones it knows and says so when one it needs is missing.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  config: Record<string, any>;
}

export class Unsupported extends Error {
  constructor(
    readonly layer: string,
    readonly className: string,
    readonly reason: string,
  ) {
    super(`${layer} (${className}): ${reason}`);
    this.name = "Unsupported";
  }
}

export interface LayerContext {
  g: Graph;
  layer: LayerSpec;
  /** This layer's weights, by the name each has inside it ("kernel"). */
  weights: Map<string, Weight>;
  /** Every layer's weights, by the group they were saved under: a wrapper's inner layers are found here. */
  groups: Map<string, Map<string, Weight>>;
}

type Converter = (ctx: LayerContext, inputs: Tensor[]) => Tensor[];

const fail = (ctx: LayerContext, reason: string): never => {
  throw new Unsupported(ctx.layer.name, ctx.layer.className, reason);
};

const need = (ctx: LayerContext, short: string, from: Map<string, Weight> = ctx.weights): Weight => {
  const found = from.get(short);
  if (!found) return fail(ctx, `its weights do not include "${short}"`);
  return found;
};

const range = (from: number, to: number): number[] => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);
const product = (shape: number[]): number => shape.reduce((a, b) => a * b, 1);

/** The settings of a layer that may be one number or a list, as a list of `count`. */
function tuple(value: unknown, count: number, fallback: number): number[] {
  if (Array.isArray(value)) return value.length === count ? value.map(Number) : Array.from({ length: count }, (_, i) => Number(value[i] ?? value[0] ?? fallback));
  const n = typeof value === "number" ? value : fallback;
  return Array.from({ length: count }, () => n);
}

/** An array with its axes in another order, as a new array (the way a kernel is laid out for ONNX). */
export function permute(data: Float32Array, shape: number[], perm: number[]): { data: Float32Array; shape: number[] } {
  const rank = shape.length;
  const outShape = perm.map((p) => shape[p]);
  const inStrides = new Array<number>(rank);
  let stride = 1;
  for (let i = rank - 1; i >= 0; i--) {
    inStrides[i] = stride;
    stride *= shape[i];
  }
  const out = new Float32Array(data.length);
  const index = new Array<number>(rank).fill(0);
  for (let o = 0; o < out.length; o++) {
    let source = 0;
    for (let d = 0; d < rank; d++) source += index[d] * inStrides[perm[d]];
    out[o] = data[source];
    for (let d = rank - 1; d >= 0; d--) {
      if (++index[d] < outShape[d]) break;
      index[d] = 0;
    }
  }
  return { data: out, shape: outShape };
}

const floats = (w: Weight): Float32Array => {
  if (w.dtype !== "float32") throw new Error(`The weight ${w.name} is not a float.`);
  return w.data as Float32Array;
};

/** The weight as a graph constant, kept under the layer's name so a layer used twice reads the same one. */
function constantOf(ctx: LayerContext, w: Weight, data: Float32Array = floats(w), shape: number[] = w.shape, tag = ""): string {
  return ctx.g.constant(data, shape, "float", `${ctx.layer.name}/${w.short}${tag}`, `${w.name}${tag}`);
}

// ── Activations ──────────────────────────────────────────────────────────────

const SELU = { alpha: 1.6732632423543772, gamma: 1.0507009873554805 };

/** The activation applied to a tensor. `linear` (or none) is the tensor itself. */
export function activate(ctx: LayerContext, x: Tensor, name: unknown): Tensor {
  const g = ctx.g;
  const key = typeof name === "string" ? name.toLowerCase() : "linear";
  const out = (value: string): Tensor => ({ ...x, name: value });
  switch (key) {
    case "linear":
    case "":
      return x;
    case "relu":
      return out(g.one("Relu", [x.name], {}, `${ctx.layer.name}/relu`));
    case "relu6":
      return out(g.one("Clip", [x.name, g.scalar(0), g.scalar(6)], {}, `${ctx.layer.name}/relu6`));
    case "sigmoid":
      return out(g.one("Sigmoid", [x.name], {}, `${ctx.layer.name}/sigmoid`));
    case "tanh":
      return out(g.one("Tanh", [x.name], {}, `${ctx.layer.name}/tanh`));
    case "softplus":
      return out(g.one("Softplus", [x.name], {}, `${ctx.layer.name}/softplus`));
    case "softsign":
      return out(g.one("Softsign", [x.name], {}, `${ctx.layer.name}/softsign`));
    case "softmax":
      return out(g.one("Softmax", [x.name], { axis: attr.int(-1) }, `${ctx.layer.name}/softmax`));
    case "elu":
      return out(g.one("Elu", [x.name], { alpha: attr.float(1) }, `${ctx.layer.name}/elu`));
    case "selu":
      return out(g.one("Selu", [x.name], { alpha: attr.float(SELU.alpha), gamma: attr.float(SELU.gamma) }, `${ctx.layer.name}/selu`));
    case "hard_sigmoid":
    case "hardsigmoid":
      return out(g.one("HardSigmoid", [x.name], { alpha: attr.float(0.2), beta: attr.float(0.5) }, `${ctx.layer.name}/hard_sigmoid`));
    case "swish":
      return out(g.one("Mul", [x.name, g.one("Sigmoid", [x.name], {}, `${ctx.layer.name}/swish_sigmoid`)], {}, `${ctx.layer.name}/swish`));
    case "mish": {
      const soft = g.one("Softplus", [x.name], {}, `${ctx.layer.name}/mish_softplus`);
      return out(g.one("Mul", [x.name, g.one("Tanh", [soft], {}, `${ctx.layer.name}/mish_tanh`)], {}, `${ctx.layer.name}/mish`));
    }
    case "gelu": {
      // x * (1 + erf(x / sqrt(2))) / 2
      const scaled = g.one("Mul", [x.name, g.scalar(Math.SQRT1_2)], {}, `${ctx.layer.name}/gelu_scaled`);
      const erf = g.one("Erf", [scaled], {}, `${ctx.layer.name}/gelu_erf`);
      const plusOne = g.one("Add", [erf, g.scalar(1)], {}, `${ctx.layer.name}/gelu_one`);
      return out(g.one("Mul", [g.one("Mul", [x.name, plusOne], {}, `${ctx.layer.name}/gelu_prod`), g.scalar(0.5)], {}, `${ctx.layer.name}/gelu`));
    }
    case "gelu_new": {
      // 0.5 x (1 + tanh(sqrt(2 / pi) (x + 0.044715 x^3)))
      const cube = g.one("Mul", [g.one("Mul", [x.name, x.name], {}, `${ctx.layer.name}/gelu_sq`), x.name], {}, `${ctx.layer.name}/gelu_cube`);
      const inner = g.one("Add", [x.name, g.one("Mul", [cube, g.scalar(0.044715)], {}, `${ctx.layer.name}/gelu_c`)], {}, `${ctx.layer.name}/gelu_inner`);
      const tanh = g.one("Tanh", [g.one("Mul", [inner, g.scalar(Math.sqrt(2 / Math.PI))], {}, `${ctx.layer.name}/gelu_k`)], {}, `${ctx.layer.name}/gelu_tanh`);
      const plusOne = g.one("Add", [tanh, g.scalar(1)], {}, `${ctx.layer.name}/gelu_one`);
      return out(g.one("Mul", [g.one("Mul", [x.name, plusOne], {}, `${ctx.layer.name}/gelu_prod`), g.scalar(0.5)], {}, `${ctx.layer.name}/gelu`));
    }
    default:
      return fail(ctx, `the activation "${String(name)}" is not one the exporter can write`);
  }
}

// ── Layers that do not change shape ──────────────────────────────────────────

const passThrough: Converter = (_ctx, inputs) => [inputs[0]];

const activationLayer: Converter = (ctx, [x]) => [activate(ctx, x, ctx.layer.config.activation)];

const reluLayer: Converter = (ctx, [x]) => {
  const { max_value: max, negative_slope: slope, threshold } = ctx.layer.config;
  if (threshold) return fail(ctx, "a threshold on ReLU is not supported");
  let y: Tensor = x;
  if (slope) y = { ...x, name: ctx.g.one("LeakyRelu", [x.name], { alpha: attr.float(Number(slope)) }, `${ctx.layer.name}/leaky`) };
  else y = { ...x, name: ctx.g.one("Relu", [x.name], {}, `${ctx.layer.name}/relu`) };
  if (typeof max === "number") y = { ...y, name: ctx.g.one("Clip", [y.name, ctx.g.scalar(0), ctx.g.scalar(max)], {}, `${ctx.layer.name}/cap`) };
  return [y];
};

const leakyReluLayer: Converter = (ctx, [x]) => [{ ...x, name: ctx.g.one("LeakyRelu", [x.name], { alpha: attr.float(Number(ctx.layer.config.alpha ?? 0.3)) }, `${ctx.layer.name}/leaky`) }];
const eluLayer: Converter = (ctx, [x]) => [{ ...x, name: ctx.g.one("Elu", [x.name], { alpha: attr.float(Number(ctx.layer.config.alpha ?? 1)) }, `${ctx.layer.name}/elu`) }];
const thresholdedReluLayer: Converter = (ctx, [x]) => [{ ...x, name: ctx.g.one("ThresholdedRelu", [x.name], { alpha: attr.float(Number(ctx.layer.config.theta ?? 1)) }, `${ctx.layer.name}/thresholded`) }];

const softmaxLayer: Converter = (ctx, [x]) => {
  const axis = Number(ctx.layer.config.axis ?? -1);
  return [{ ...x, name: ctx.g.one("Softmax", [x.name], { axis: attr.int(axis) }, `${ctx.layer.name}/softmax`) }];
};

const preluLayer: Converter = (ctx, [x]) => {
  const alpha = need(ctx, "alpha");
  return [{ ...x, name: ctx.g.one("PRelu", [x.name, constantOf(ctx, alpha)], {}, `${ctx.layer.name}/prelu`) }];
};

// ── Dense, and layers that reshape ───────────────────────────────────────────

const dense: Converter = (ctx, [x]) => {
  const kernel = need(ctx, "kernel");
  const units = kernel.shape[1];
  if (x.shape.length < 2) fail(ctx, "a dense layer needs at least two dimensions");
  let y = ctx.g.one("MatMul", [x.name, constantOf(ctx, kernel)], {}, `${ctx.layer.name}/matmul`);
  if (ctx.layer.config.use_bias !== false) y = ctx.g.one("Add", [y, constantOf(ctx, need(ctx, "bias"))], {}, `${ctx.layer.name}/bias`);
  return [activate(ctx, { name: y, shape: [...x.shape.slice(0, -1), units], type: "float" }, ctx.layer.config.activation)];
};

const flatten: Converter = (ctx, [x]) => {
  if (x.shape.length < 2) return [x];
  const rest = x.shape.slice(1);
  return [{ name: ctx.g.reshape(x.name, [0, -1], `${ctx.layer.name}/flatten`), shape: [x.shape[0], rest.every((d) => d !== null) ? product(rest as number[]) : null], type: x.type }];
};

const reshapeLayer: Converter = (ctx, [x]) => {
  const target = (ctx.layer.config.target_shape as number[] | undefined) ?? fail(ctx, "it does not say its target shape");
  return [{ name: ctx.g.reshape(x.name, [0, ...target], `${ctx.layer.name}/reshape`), shape: [x.shape[0], ...target.map((d) => (d === -1 ? null : d))], type: x.type }];
};

const permuteLayer: Converter = (ctx, [x]) => {
  const dims = (ctx.layer.config.dims as number[] | undefined) ?? fail(ctx, "it does not say its dimensions");
  return [{ name: ctx.g.transpose(x.name, [0, ...dims], `${ctx.layer.name}/permute`), shape: [x.shape[0], ...dims.map((d) => x.shape[d])], type: x.type }];
};

const repeatVector: Converter = (ctx, [x]) => {
  const n = Number(ctx.layer.config.n);
  const lifted = ctx.g.unsqueeze(x.name, [1], `${ctx.layer.name}/lift`);
  return [{ name: ctx.g.one("Tile", [lifted, ctx.g.ints([1, n, 1], `${ctx.layer.name}/repeats`)], {}, `${ctx.layer.name}/tile`), shape: [x.shape[0], n, x.shape[1]], type: x.type }];
};

// ── Layers that join tensors ─────────────────────────────────────────────────

const merge = (op: string): Converter => (ctx, inputs) => {
  if (inputs.length < 2) fail(ctx, "a merge layer needs at least two inputs");
  let name: string;
  if (op === "Mean" || op === "Max" || op === "Min") name = ctx.g.one(op, inputs.map((t) => t.name), {}, `${ctx.layer.name}/${op.toLowerCase()}`);
  else {
    name = inputs[0].name;
    inputs.slice(1).forEach((t, i) => (name = ctx.g.one(op, [name, t.name], {}, `${ctx.layer.name}/${op.toLowerCase()}${i}`)));
  }
  return [{ ...inputs[0], name }];
};

const subtract: Converter = (ctx, inputs) => {
  if (inputs.length !== 2) fail(ctx, "Subtract takes exactly two inputs");
  return [{ ...inputs[0], name: ctx.g.one("Sub", [inputs[0].name, inputs[1].name], {}, `${ctx.layer.name}/sub`) }];
};

const concatenate: Converter = (ctx, inputs) => {
  const rank = inputs[0].shape.length;
  const raw = Number(ctx.layer.config.axis ?? -1);
  const axis = raw < 0 ? raw + rank : raw;
  const sizes = inputs.map((t) => t.shape[axis]);
  const shape = [...inputs[0].shape];
  shape[axis] = sizes.every((s) => s !== null) ? (sizes as number[]).reduce((a, b) => a + b, 0) : null;
  return [{ name: ctx.g.one("Concat", inputs.map((t) => t.name), { axis: attr.int(axis) }, `${ctx.layer.name}/concat`), shape, type: inputs[0].type }];
};

// The two layers attention is built from here (tfCodeGenerator's ATTENTION_HELPER): a scale, and a batched matrix product.
const rescaling: Converter = (ctx, [x]) => {
  const scale = Number(ctx.layer.config.scale ?? 1), offset = Number(ctx.layer.config.offset ?? 0);
  let name = ctx.g.one("Mul", [x.name, ctx.g.scalar(scale)], {}, `${ctx.layer.name}/scale`);
  if (offset) name = ctx.g.one("Add", [name, ctx.g.scalar(offset)], {}, `${ctx.layer.name}/offset`);
  return [{ ...x, name }];
};

/** Keras's Dot of two rank-3 tensors, on the axes attention uses: [2, 2] multiplies by the second one turned, [2, 1] as they are. */
const dot: Converter = (ctx, inputs) => {
  const [a, b] = inputs;
  const raw = ctx.layer.config.axes;
  const axes = (Array.isArray(raw) ? raw : [raw, raw]).map((axis: unknown, i: number) => (Number(axis) < 0 ? Number(axis) + inputs[i].shape.length : Number(axis)));
  if (inputs.length !== 2 || a.shape.length !== 3 || b.shape.length !== 3 || ctx.layer.config.normalize || axes[0] !== 2 || (axes[1] !== 1 && axes[1] !== 2)) fail(ctx, "this kind of Dot product is not one the exporter can write");
  const second = axes[1] === 2 ? ctx.g.one("Transpose", [b.name], { perm: attr.ints([0, 2, 1]) }, `${ctx.layer.name}/turn`) : b.name;
  const shape = [a.shape[0], a.shape[1], axes[1] === 2 ? b.shape[1] : b.shape[2]];
  return [{ name: ctx.g.one("MatMul", [a.name, second], {}, `${ctx.layer.name}/matmul`), shape, type: a.type }];
};

// ── Normalisation ────────────────────────────────────────────────────────────

const batchNormalization: Converter = (ctx, [x]) => {
  const rank = x.shape.length;
  const rawAxis = Array.isArray(ctx.layer.config.axis) ? ctx.layer.config.axis[0] : (ctx.layer.config.axis ?? -1);
  const axis = rawAxis < 0 ? rawAxis + rank : rawAxis;
  const mean = floats(need(ctx, "moving_mean"));
  const variance = floats(need(ctx, "moving_variance"));
  const gamma = ctx.layer.config.scale === false ? null : floats(need(ctx, "gamma"));
  const beta = ctx.layer.config.center === false ? null : floats(need(ctx, "beta"));
  const epsilon = Number(ctx.layer.config.epsilon ?? 0.001);
  // Written out at export time: scale = gamma / sqrt(variance + epsilon) and shift = beta - mean * scale, so the graph holds one multiply and one add.
  const scale = new Float32Array(mean.length);
  const shift = new Float32Array(mean.length);
  for (let i = 0; i < mean.length; i++) {
    scale[i] = (gamma ? gamma[i] : 1) / Math.sqrt(variance[i] + epsilon);
    shift[i] = (beta ? beta[i] : 0) - mean[i] * scale[i];
  }
  // The statistics line up with the channel axis; for a channel axis that is not the last, they are given the shape that lines up.
  const dims = axis === rank - 1 ? [mean.length] : range(0, rank).map((d) => (d === axis ? mean.length : 1));
  const scaled = ctx.g.one("Mul", [x.name, ctx.g.constant(scale, dims, "float", `${ctx.layer.name}/scale`, `${ctx.layer.name}/bn-scale`)], {}, `${ctx.layer.name}/scale`);
  return [{ ...x, name: ctx.g.one("Add", [scaled, ctx.g.constant(shift, dims, "float", `${ctx.layer.name}/shift`, `${ctx.layer.name}/bn-shift`)], {}, `${ctx.layer.name}/shift`) }];
};

const layerNormalization: Converter = (ctx, [x]) => {
  const rank = x.shape.length;
  const axes = ((Array.isArray(ctx.layer.config.axis) ? ctx.layer.config.axis : [ctx.layer.config.axis ?? -1]) as number[]).map((a) => (a < 0 ? a + rank : a)).sort((a, b) => a - b);
  // ONNX normalises from one axis to the last; the layer's axes must be exactly that.
  if (axes.some((a, i) => a !== axes[0] + i) || axes[axes.length - 1] !== rank - 1) return fail(ctx, "it normalises over axes that do not run to the last one");
  const gamma = ctx.layer.config.scale === false ? null : floats(need(ctx, "gamma"));
  const beta = ctx.layer.config.center === false ? null : floats(need(ctx, "beta"));
  const normalised = ctx.weights.get("gamma")?.shape ?? ctx.weights.get("beta")?.shape ?? (x.shape.slice(axes[0]) as number[]);
  if (normalised.some((d) => d === null || d === undefined)) return fail(ctx, "the size it normalises over is not known");
  const ones = new Float32Array(product(normalised)).fill(1);
  const inputs = [x.name, ctx.g.constant(gamma ?? ones, normalised, "float", `${ctx.layer.name}/gamma`, `${ctx.layer.name}/ln-gamma`)];
  if (beta) inputs.push(ctx.g.constant(beta, normalised, "float", `${ctx.layer.name}/beta`, `${ctx.layer.name}/ln-beta`));
  return [{ ...x, name: ctx.g.one("LayerNormalization", inputs, { axis: attr.int(axes[0]), epsilon: attr.float(Number(ctx.layer.config.epsilon ?? 0.001)) }, `${ctx.layer.name}/layernorm`) }];
};

// ── Convolutions and pooling ─────────────────────────────────────────────────

function outLength(length: number | null, kernel: number, stride: number, dilation: number, padding: string): number | null {
  if (length === null) return null;
  const effective = (kernel - 1) * dilation + 1;
  return padding === "valid" ? Math.floor((length - effective) / stride) + 1 : Math.ceil(length / stride);
}

const toChannelsFirst = (rank: number) => [0, rank - 1, ...range(1, rank - 1)];
const toChannelsLast = (rank: number) => [0, ...range(2, rank), 1];

function checkLayout(ctx: LayerContext): void {
  const format = ctx.layer.config.data_format;
  if (format && format !== "channels_last") fail(ctx, `the data format ${String(format)} is not supported (only channels last)`);
}

/**
 * The padding settings of a convolution or a pool as ONNX attributes. "Same" padding is left to the operator (SAME_UPPER puts the extra cell at the end, as TensorFlow does)
 * unless the window is dilated, which ONNX Runtime does not take with automatic padding: then the padding is worked out here, from the size of the input.
 */
function paddingAttributes(ctx: LayerContext, padding: string, kernel: number[], dilation: number[], strides: number[] = kernel.map(() => 1), lengths: (number | null)[] = []): Record<string, AttributeValue> {
  if (padding === "same") {
    if (dilation.every((d) => d === 1)) return { auto_pad: attr.string("SAME_UPPER") };
    if (lengths.length !== kernel.length || lengths.some((l) => l === null)) return fail(ctx, "a dilated window with \"same\" padding needs the size of its input, which is not known");
    const begin: number[] = [];
    const end: number[] = [];
    kernel.forEach((k, i) => {
      const length = lengths[i] as number;
      const total = Math.max((Math.ceil(length / strides[i]) - 1) * strides[i] + (k - 1) * dilation[i] + 1 - length, 0);
      begin.push(Math.floor(total / 2));
      end.push(total - Math.floor(total / 2));
    });
    return { pads: attr.ints([...begin, ...end]) };
  }
  // TensorFlow.js does not implement causal padding, so a model made in it has none; the exporter does not write what it cannot hold to TensorFlow.js's numbers.
  if (padding === "causal") return fail(ctx, "causal padding is not something TensorFlow.js can run, so it is not written");
  if (padding !== "valid") fail(ctx, `the padding "${padding}" is not supported`);
  return {};
}

function convolution(spatial: number): Converter {
  return (ctx, [x]) => {
    checkLayout(ctx);
    const c = ctx.layer.config;
    const kernel = need(ctx, "kernel");
    const ks = tuple(c.kernel_size, spatial, 1);
    const ss = tuple(c.strides, spatial, 1);
    const ds = tuple(c.dilation_rate, spatial, 1);
    const padding = String(c.padding ?? "valid");
    const rank = spatial + 2;
    const filters = kernel.shape[spatial + 1];
    // The kernel as ONNX wants it: output channels, input channels, then the window.
    const w = permute(floats(kernel), kernel.shape, [spatial + 1, spatial, ...range(0, spatial)]);
    const inputs = [ctx.g.transpose(x.name, toChannelsFirst(rank), `${ctx.layer.name}/in`), ctx.g.constant(w.data, w.shape, "float", `${ctx.layer.name}/kernel`, `${kernel.name}/onnx`)];
    if (c.use_bias !== false) inputs.push(constantOf(ctx, need(ctx, "bias")));
    const y = ctx.g.one("Conv", inputs, { kernel_shape: attr.ints(ks), strides: attr.ints(ss), dilations: attr.ints(ds), group: attr.int(1), ...paddingAttributes(ctx, padding, ks, ds, ss, x.shape.slice(1, 1 + spatial)) }, `${ctx.layer.name}/conv`);
    const shape = [x.shape[0], ...ks.map((k, i) => outLength(x.shape[i + 1], k, ss[i], ds[i], padding)), filters];
    return [activate(ctx, { name: ctx.g.transpose(y, toChannelsLast(rank), `${ctx.layer.name}/out`), shape, type: "float" }, c.activation)];
  };
}

/** A convolution of each input channel by its own filters: `kernel` is [..window, channels, multiplier]. The multiplier is read from the kernel: TensorFlow.js leaves it out of a separable layer's settings. */
function depthwise(ctx: LayerContext, x: Tensor, kernel: Weight, ks: number[], ss: number[], ds: number[], padding: string, bias: string | null): { name: string; channels: number } {
  const spatial = ks.length;
  const rank = spatial + 2;
  const channels = kernel.shape[spatial];
  const multiplier = kernel.shape[spatial + 1];
  const window = product(ks);
  const source = floats(kernel);
  const data = new Float32Array(channels * multiplier * window);
  for (let c = 0; c < channels; c++) {
    for (let m = 0; m < multiplier; m++) {
      for (let k = 0; k < window; k++) data[(c * multiplier + m) * window + k] = source[(k * channels + c) * multiplier + m];
    }
  }
  const inputs = [ctx.g.transpose(x.name, toChannelsFirst(rank), `${ctx.layer.name}/dw_in`), ctx.g.constant(data, [channels * multiplier, 1, ...ks], "float", `${ctx.layer.name}/depthwise`, `${kernel.name}/onnx`)];
  if (bias) inputs.push(bias);
  const y = ctx.g.one("Conv", inputs, { kernel_shape: attr.ints(ks), strides: attr.ints(ss), dilations: attr.ints(ds), group: attr.int(channels), ...paddingAttributes(ctx, padding, ks, ds, ss, x.shape.slice(1, 1 + spatial)) }, `${ctx.layer.name}/depthwise_conv`);
  return { name: ctx.g.transpose(y, toChannelsLast(rank), `${ctx.layer.name}/dw_out`), channels: channels * multiplier };
}

const depthwiseConv2D: Converter = (ctx, [x]) => {
  checkLayout(ctx);
  const c = ctx.layer.config;
  const ks = tuple(c.kernel_size, 2, 1);
  const ss = tuple(c.strides, 2, 1);
  const ds = tuple(c.dilation_rate, 2, 1);
  const padding = String(c.padding ?? "valid");
  const bias = c.use_bias !== false ? constantOf(ctx, need(ctx, "bias")) : null;
  const out = depthwise(ctx, x, need(ctx, "depthwise_kernel"), ks, ss, ds, padding, bias);
  const shape = [x.shape[0], ...ks.map((k, i) => outLength(x.shape[i + 1], k, ss[i], ds[i], padding)), out.channels];
  return [activate(ctx, { name: out.name, shape, type: "float" }, c.activation)];
};

const separableConv2D: Converter = (ctx, [x]) => {
  checkLayout(ctx);
  const c = ctx.layer.config;
  const ks = tuple(c.kernel_size, 2, 1);
  const ss = tuple(c.strides, 2, 1);
  const ds = tuple(c.dilation_rate, 2, 1);
  const padding = String(c.padding ?? "valid");
  const depth = depthwise(ctx, x, need(ctx, "depthwise_kernel"), ks, ss, ds, padding, null);
  const point = need(ctx, "pointwise_kernel");
  const w = permute(floats(point), point.shape, [3, 2, 0, 1]);
  const inputs = [ctx.g.transpose(depth.name, toChannelsFirst(4), `${ctx.layer.name}/pw_in`), ctx.g.constant(w.data, w.shape, "float", `${ctx.layer.name}/pointwise`, `${point.name}/onnx`)];
  if (c.use_bias !== false) inputs.push(constantOf(ctx, need(ctx, "bias")));
  const y = ctx.g.one("Conv", inputs, { kernel_shape: attr.ints([1, 1]), strides: attr.ints([1, 1]), group: attr.int(1) }, `${ctx.layer.name}/pointwise_conv`);
  const shape = [x.shape[0], ...ks.map((k, i) => outLength(x.shape[i + 1], k, ss[i], ds[i], padding)), point.shape[3]];
  return [activate(ctx, { name: ctx.g.transpose(y, toChannelsLast(4), `${ctx.layer.name}/out`), shape, type: "float" }, c.activation)];
};

const conv2DTranspose: Converter = (ctx, [x]) => {
  checkLayout(ctx);
  const c = ctx.layer.config;
  const kernel = need(ctx, "kernel");
  const ks = tuple(c.kernel_size, 2, 1);
  const ss = tuple(c.strides, 2, 1);
  const padding = String(c.padding ?? "valid");
  if (padding !== "same" && padding !== "valid") fail(ctx, `the padding "${padding}" is not supported`);
  // The kernel is [window, filters, input channels]; ONNX's is [input channels, filters, window].
  const w = permute(floats(kernel), kernel.shape, [3, 2, 0, 1]);
  const begin: number[] = [];
  const end: number[] = [];
  const extra: number[] = [];
  for (let i = 0; i < 2; i++) {
    // As the gradient of the convolution TensorFlow has for this padding: the output is `stride` times the input for "same", and what a full transposed convolution gives for "valid".
    const crop = padding === "same" ? Math.max(ks[i] - ss[i], 0) : 0;
    begin.push(Math.floor(crop / 2));
    end.push(crop - Math.floor(crop / 2));
    extra.push(Math.max(ss[i] - ks[i], 0));
  }
  const inputs = [ctx.g.transpose(x.name, toChannelsFirst(4), `${ctx.layer.name}/in`), ctx.g.constant(w.data, w.shape, "float", `${ctx.layer.name}/kernel`, `${kernel.name}/onnx`)];
  if (c.use_bias !== false) inputs.push(constantOf(ctx, need(ctx, "bias")));
  const y = ctx.g.one("ConvTranspose", inputs, { kernel_shape: attr.ints(ks), strides: attr.ints(ss), pads: attr.ints([...begin, ...end]), output_padding: attr.ints(extra), group: attr.int(1) }, `${ctx.layer.name}/convt`);
  const size = (len: number | null, i: number) => (len === null ? null : padding === "same" ? len * ss[i] : len * ss[i] + Math.max(ks[i] - ss[i], 0));
  const shape = [x.shape[0], size(x.shape[1], 0), size(x.shape[2], 1), kernel.shape[2]];
  return [activate(ctx, { name: ctx.g.transpose(y, toChannelsLast(4), `${ctx.layer.name}/out`), shape, type: "float" }, c.activation)];
};

function pooling(spatial: number, op: "MaxPool" | "AveragePool"): Converter {
  return (ctx, [x]) => {
    checkLayout(ctx);
    const c = ctx.layer.config;
    const ps = tuple(c.pool_size, spatial, 2);
    const ss = tuple(c.strides ?? c.pool_size, spatial, 2);
    const padding = String(c.padding ?? "valid");
    if (padding !== "same" && padding !== "valid") fail(ctx, `the padding "${padding}" is not supported`);
    const rank = spatial + 2;
    const y = ctx.g.one(op, [ctx.g.transpose(x.name, toChannelsFirst(rank), `${ctx.layer.name}/in`)], { kernel_shape: attr.ints(ps), strides: attr.ints(ss), ...paddingAttributes(ctx, padding, ps, ps.map(() => 1), ss, x.shape.slice(1, 1 + spatial)) }, `${ctx.layer.name}/pool`);
    const shape = [x.shape[0], ...ps.map((p, i) => outLength(x.shape[i + 1], p, ss[i], 1, padding)), x.shape[rank - 1]];
    return [{ name: ctx.g.transpose(y, toChannelsLast(rank), `${ctx.layer.name}/out`), shape, type: "float" }];
  };
}

function globalPooling(op: "ReduceMean" | "ReduceMax"): Converter {
  return (ctx, [x]) => {
    checkLayout(ctx);
    const rank = x.shape.length;
    const y = ctx.g.one(op, [x.name], { axes: attr.ints(range(1, rank - 1)), keepdims: attr.int(0) }, `${ctx.layer.name}/pool`);
    return [{ name: y, shape: [x.shape[0], x.shape[rank - 1]], type: "float" }];
  };
}

const zeroPadding2D: Converter = (ctx, [x]) => {
  checkLayout(ctx);
  const padding = ctx.layer.config.padding as number | [number, number] | [[number, number], [number, number]];
  const [[top, bottom], [left, right]] = typeof padding === "number" ? [[padding, padding], [padding, padding]] : Array.isArray(padding[0]) ? (padding as [[number, number], [number, number]]) : [[padding[0] as number, padding[0] as number], [padding[1] as number, padding[1] as number]];
  const y = ctx.g.one("Pad", [x.name, ctx.g.ints([0, top, left, 0, 0, bottom, right, 0], `${ctx.layer.name}/pads`), ctx.g.scalar(0)], { mode: attr.string("constant") }, `${ctx.layer.name}/pad`);
  const grow = (len: number | null, by: number) => (len === null ? null : len + by);
  return [{ name: y, shape: [x.shape[0], grow(x.shape[1], top + bottom), grow(x.shape[2], left + right), x.shape[3]], type: "float" }];
};

// ── Embeddings and recurrent layers ──────────────────────────────────────────

const embedding: Converter = (ctx, [x]) => {
  if (ctx.layer.config.mask_zero) fail(ctx, "it masks the padding (mask_zero), which ONNX has no way to carry through the layers after it");
  const table = need(ctx, "embeddings");
  const y = ctx.g.one("Gather", [constantOf(ctx, table), x.name], { axis: attr.int(0) }, `${ctx.layer.name}/gather`);
  return [{ name: y, shape: [...x.shape, table.shape[1]], type: "float" }];
};

const RNN_ACTIVATION: Record<string, string> = { tanh: "Tanh", sigmoid: "Sigmoid", relu: "Relu", hard_sigmoid: "HardSigmoid", softsign: "Softsign", softplus: "Softplus", elu: "Elu" };

function rnnActivation(ctx: LayerContext, name: unknown, fallback: string): string {
  const key = typeof name === "string" ? name.toLowerCase() : fallback;
  const found = RNN_ACTIVATION[key];
  if (!found) return fail(ctx, `the activation "${key}" is not one a recurrent layer can be exported with`);
  return found;
}

type RecurrentKind = "SimpleRNN" | "LSTM" | "GRU";
const GATES: Record<RecurrentKind, number> = { SimpleRNN: 1, LSTM: 4, GRU: 3 };
/** Keras's order of the gates of each layer, in ONNX's order: LSTM is (input, forget, cell, output) in Keras and (input, output, forget, cell) in ONNX; GRU is (update, reset, hidden) in both. */
const GATE_ORDER: Record<RecurrentKind, number[]> = { SimpleRNN: [0], LSTM: [0, 3, 1, 2], GRU: [0, 1, 2] };

interface Recurrent {
  w: Float32Array;
  r: Float32Array;
  b: Float32Array | null;
}

function recurrentWeights(ctx: LayerContext, kind: RecurrentKind, config: Record<string, unknown>, from: Map<string, Weight>): Recurrent {
  const gates = GATES[kind];
  const kernel = need(ctx, "kernel", from);
  const recurrent = need(ctx, "recurrent_kernel", from);
  const input = kernel.shape[0];
  const units = Number(config.units);
  if (kernel.shape[1] !== gates * units) fail(ctx, `its kernel has ${kernel.shape[1]} columns, not ${gates} gates of ${units} units`);
  const order = GATE_ORDER[kind];
  const w = new Float32Array(gates * units * input);
  const r = new Float32Array(gates * units * units);
  const k = floats(kernel);
  const rk = floats(recurrent);
  order.forEach((keras, g) => {
    for (let u = 0; u < units; u++) {
      for (let i = 0; i < input; i++) w[(g * units + u) * input + i] = k[i * gates * units + keras * units + u];
      for (let j = 0; j < units; j++) r[(g * units + u) * units + j] = rk[j * gates * units + keras * units + u];
    }
  });
  if (config.use_bias === false) return { w, r, b: null };
  const bias = need(ctx, "bias", from);
  const resetAfter = kind === "GRU" && bias.shape.length === 2;
  const b = new Float32Array(2 * gates * units);
  const source = floats(bias);
  order.forEach((keras, g) => {
    for (let u = 0; u < units; u++) {
      b[g * units + u] = source[keras * units + u];
      if (resetAfter) b[gates * units + g * units + u] = source[gates * units + keras * units + u];
    }
  });
  return { w, r, b };
}

function concatFloats(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * The ONNX recurrent operator for one or both directions of a layer, and its outputs: Y of every step, [steps, directions, batch, units], and Y_h of the last, [directions, batch, units].
 * The operator is given the steps first (layout 0) because that is the layout every ONNX Runtime has: the batch-first layout the standard allows is refused by its CPU kernels.
 */
function recurrentNode(ctx: LayerContext, kind: RecurrentKind, config: Record<string, unknown>, x: Tensor, directions: { weights: Map<string, Weight>; name: "forward" | "reverse" }[]): { y: string; yh: string; units: number } {
  const g = ctx.g;
  const units = Number(config.units);
  const gates = GATES[kind];
  const input = x.shape[x.shape.length - 1];
  if (x.shape.length !== 3 || input === null) fail(ctx, "it needs input of the form [batch, steps, features]");
  if (config.return_state) fail(ctx, "it returns its state (return_state), which the exporter does not write");
  if (config.stateful) fail(ctx, "it is stateful");
  const pieces = directions.map((d) => recurrentWeights(ctx, kind, config, d.weights));
  const withBias = pieces.every((p) => p.b !== null);
  const base = `${ctx.layer.name}`;
  const key = (s: string) => `${base}/${s}/${directions.map((d) => d.name).join("+")}`;
  const inputs = [
    g.transpose(x.name, [1, 0, 2], `${base}/steps_first`),
    g.constant(concatFloats(pieces.map((p) => p.w)), [directions.length, gates * units, input as number], "float", `${base}/W`, key("W")),
    g.constant(concatFloats(pieces.map((p) => p.r)), [directions.length, gates * units, units], "float", `${base}/R`, key("R")),
  ];
  if (withBias) inputs.push(g.constant(concatFloats(pieces.map((p) => p.b as Float32Array)), [directions.length, 2 * gates * units], "float", `${base}/B`, key("B")));
  const activation = rnnActivation(ctx, config.activation, "tanh");
  const gate = rnnActivation(ctx, config.recurrent_activation, "sigmoid");
  const functions = kind === "SimpleRNN" ? [activation] : kind === "LSTM" ? [gate, activation, activation] : [gate, activation];
  const attributes: Record<string, AttributeValue> = {
    hidden_size: attr.int(units),
    direction: attr.string(directions.length === 2 ? "bidirectional" : directions[0].name),
    activations: attr.strings(directions.flatMap(() => functions)),
  };
  if (kind === "GRU") {
    const resetAfter = pieces.length > 0 && directions[0].weights.get("bias")?.shape.length === 2;
    attributes.linear_before_reset = attr.int(resetAfter ? 1 : 0);
  }
  const outputs = g.node(kind === "SimpleRNN" ? "RNN" : kind, inputs, attributes, `${base}/${kind.toLowerCase()}`, kind === "LSTM" ? 3 : 2);
  return { y: outputs[0], yh: outputs[1], units };
}

const recurrent = (kind: RecurrentKind): Converter => (ctx, [x]) => {
  const c = ctx.layer.config;
  if (c.go_backwards && c.return_sequences) fail(ctx, "it runs backwards and returns the whole sequence, in an order ONNX does not give");
  const { y, yh, units } = recurrentNode(ctx, kind, c, x, [{ weights: ctx.weights, name: c.go_backwards ? "reverse" : "forward" }]);
  if (c.return_sequences) return [{ name: ctx.g.transpose(ctx.g.squeeze(y, [1], `${ctx.layer.name}/steps`), [1, 0, 2], `${ctx.layer.name}/batch_first`), shape: [x.shape[0], x.shape[1], units], type: "float" }];
  return [{ name: ctx.g.squeeze(yh, [0], `${ctx.layer.name}/last`), shape: [x.shape[0], units], type: "float" }];
};

const INNER: Record<string, RecurrentKind> = { SimpleRNN: "SimpleRNN", LSTM: "LSTM", GRU: "GRU" };

const bidirectional: Converter = (ctx, [x]) => {
  const inner = ctx.layer.config.layer as LayerSpec["config"] | undefined;
  const kind = inner ? INNER[inner.class_name as string] : undefined;
  if (!inner || !kind) return fail(ctx, `it wraps ${inner ? String(inner.class_name) : "nothing"}, and only SimpleRNN, LSTM and GRU can be wrapped`);
  const c = inner.config as Record<string, unknown>;
  if (c.go_backwards) fail(ctx, "the layer it wraps runs backwards");
  const innerName = String(c.name);
  const forward = ctx.groups.get(`${ctx.layer.name}/forward_${innerName}`);
  const backward = ctx.groups.get(`${ctx.layer.name}/backward_${innerName}`);
  if (!forward || !backward) return fail(ctx, "its weights for the two directions were not found");
  const { y, yh, units } = recurrentNode(ctx, kind, c, x, [
    { weights: forward, name: "forward" },
    { weights: backward, name: "reverse" },
  ]);
  const mode = ctx.layer.config.merge_mode ?? "concat";
  const sequences = !!c.return_sequences;
  const pick = (index: number, hint: string) => {
    // Of every step, each direction is [steps, batch, units], turned back to batch first; of the last, [batch, units].
    if (!sequences) return ctx.g.one("Gather", [yh, ctx.g.scalar(index, "int64", `${hint}_index`)], { axis: attr.int(0) }, hint);
    const direction = ctx.g.one("Gather", [y, ctx.g.scalar(index, "int64", `${hint}_index`)], { axis: attr.int(1) }, `${hint}_steps`);
    return ctx.g.transpose(direction, [1, 0, 2], hint);
  };
  const f = pick(0, `${ctx.layer.name}/forward`);
  const b = pick(1, `${ctx.layer.name}/backward`);
  const shape = sequences ? [x.shape[0], x.shape[1], units] : [x.shape[0], units];
  const merged = (() => {
    switch (mode) {
      case "concat":
        return { name: ctx.g.one("Concat", [f, b], { axis: attr.int(-1) }, `${ctx.layer.name}/concat`), shape: [...shape.slice(0, -1), units * 2] };
      case "sum":
        return { name: ctx.g.one("Add", [f, b], {}, `${ctx.layer.name}/sum`), shape };
      case "mul":
        return { name: ctx.g.one("Mul", [f, b], {}, `${ctx.layer.name}/mul`), shape };
      case "ave":
        return { name: ctx.g.one("Mean", [f, b], {}, `${ctx.layer.name}/mean`), shape };
      default:
        return fail(ctx, `the way it joins its two directions (${String(mode)}) is not supported`);
    }
  })();
  return [{ name: merged.name, shape: merged.shape, type: "float" }];
};

/** Every kind of layer the exporter can write, by the name TensorFlow.js gives it. */
export const CONVERTERS: Record<string, Converter> = {
  Dense: dense,
  Activation: activationLayer,
  ReLU: reluLayer,
  LeakyReLU: leakyReluLayer,
  ELU: eluLayer,
  ThresholdedReLU: thresholdedReluLayer,
  Softmax: softmaxLayer,
  PReLU: preluLayer,
  Dropout: passThrough,
  SpatialDropout1D: passThrough,
  GaussianNoise: passThrough,
  GaussianDropout: passThrough,
  AlphaDropout: passThrough,
  Flatten: flatten,
  Reshape: reshapeLayer,
  Permute: permuteLayer,
  RepeatVector: repeatVector,
  Add: merge("Add"),
  Subtract: subtract,
  Multiply: merge("Mul"),
  Average: merge("Mean"),
  Maximum: merge("Max"),
  Minimum: merge("Min"),
  Concatenate: concatenate,
  Rescaling: rescaling,
  Dot: dot,
  BatchNormalization: batchNormalization,
  LayerNormalization: layerNormalization,
  Conv1D: convolution(1),
  Conv2D: convolution(2),
  Conv3D: convolution(3),
  DepthwiseConv2D: depthwiseConv2D,
  SeparableConv2D: separableConv2D,
  Conv2DTranspose: conv2DTranspose,
  MaxPooling1D: pooling(1, "MaxPool"),
  MaxPooling2D: pooling(2, "MaxPool"),
  MaxPooling3D: pooling(3, "MaxPool"),
  AveragePooling1D: pooling(1, "AveragePool"),
  AveragePooling2D: pooling(2, "AveragePool"),
  AveragePooling3D: pooling(3, "AveragePool"),
  GlobalAveragePooling1D: globalPooling("ReduceMean"),
  GlobalAveragePooling2D: globalPooling("ReduceMean"),
  GlobalAveragePooling3D: globalPooling("ReduceMean"),
  GlobalMaxPooling1D: globalPooling("ReduceMax"),
  GlobalMaxPooling2D: globalPooling("ReduceMax"),
  GlobalMaxPooling3D: globalPooling("ReduceMax"),
  ZeroPadding2D: zeroPadding2D,
  Embedding: embedding,
  SimpleRNN: recurrent("SimpleRNN"),
  LSTM: recurrent("LSTM"),
  GRU: recurrent("GRU"),
  Bidirectional: bidirectional,
};
