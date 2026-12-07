// One rule per layer type: given the shapes of its inputs, what comes out, how many weights the layer holds, and what is wrong with the input.
//
// Each rule mirrors what tfCodeGenerator.ts builds (the code that actually trains), not what the layer is called. A test builds every rule's layer in
// TensorFlow.js itself and requires the same shape, the same weight count, and the same refusal (__tests__/builder/shapes/rules.oracle.test.ts).
//
// Shapes exclude the batch axis. A rule is only called with every input known: an unknown input (an earlier problem) makes the node unknown without a
// mark of its own, so one root cause is one red connection.

import { isPyTorchOnlyLayerType, PYTORCH_ONLY_SENTENCE } from "@/lib/portable/ir/layerSupport";
import { poolStride } from "../layerSettings";
import { attentionSettings, recurrentPlan } from "../tfCodeGenerator";
import type { BuilderNodeData } from "../types";
import { describeShape, elementCount, formatShape } from "./format";
import type { BuildState, Dim, Shape, ShapeContext, ShapeIssueCode } from "./types";

/** A fix as a rule writes it. The engine finds the connection or layer it means and tries it on a copy of the graph. */
export type FixSpec =
  | { kind: "set"; label: string; key: string; value: string | number; nodeId?: string }
  | { kind: "auto"; label: string; key: string; value: string | number }
  | { kind: "insert"; label: string; layer: string; config?: Record<string, string | number>; port: number }
  | { kind: "remove"; label: string }
  /** Set a field on the nearest layer upstream (through `port`) that has it at another value. */
  | { kind: "set-upstream"; label: string; port: number; types: readonly string[]; key: string; value: string | number }
  /** Write out the sizes the nearest Reshape upstream (through `port`) works out for its -1, so TF.js does not build the model with them open. */
  | { kind: "resolve-reshape"; label: string; port: number };

export interface IssueDraft {
  code: ShapeIssueCode;
  severity: "error" | "warning";
  /** The input port whose connection carries the bad tensor. */
  port: number | null;
  message: string;
  detail?: string;
  fails?: boolean;
  fixes?: FixSpec[];
}

export interface RuleInput {
  node: BuilderNodeData;
  /** The layer as the canvas names it: "Dense 2". */
  name: string;
  /** One per input port that has a connection, in port order. Every one is known. */
  inputs: Shape[];
  ctx: ShapeContext;
  /** The name of the layer feeding each of `inputs`. */
  sources: string[];
}

export interface RuleResult {
  output: Shape | null;
  params?: number;
  /** Weights that training changes; defaults to `params`. */
  trainable?: number;
  derived?: Record<string, number | string>;
  build?: BuildState;
  issues?: IssueDraft[];
}

type Rule = (input: RuleInput) => RuleResult;

/** A layer that sizes its weights from the last axis of its input: TF.js refuses to build one when that size is still open. */
function needsLastAxis(rule: Rule, label: string): Rule {
  return (input) => {
    const shape = input.inputs[0];
    if (shape && shape.length > 0 && shape[shape.length - 1] === null) {
      return {
        output: null,
        issues: [
          {
            code: "E9",
            severity: "error",
            port: 0,
            fails: true,
            message: `${input.name} needs to know how many numbers it gets on its last axis, but ${formatShape(shape)} leaves that open (?). ${label} cannot size its weights without it.`,
            fixes: [{ kind: "resolve-reshape", label: "Write out the Reshape's -1", port: 0 }],
          },
        ],
      };
    }
    return rule(input);
  };
}

// ── small helpers ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A whole number setting, with the generator's own fallback when the field is empty or not a number. */
function whole(value: unknown, fallback: number): number {
  const n = Number(value);
  return value === undefined || value === null || value === "" || !Number.isFinite(n) ? fallback : Math.floor(n);
}

/** `x || fallback`, as the generated code reads most size fields. */
function orDefault(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n !== 0 ? Math.floor(n) : fallback;
}

const last = <T,>(items: readonly T[]): T => items[items.length - 1];
const known = (d: Dim): d is number => d !== null;
const times = (a: Dim, b: number): Dim => (a === null ? null : a * b);

/** TF.js's convOutputLength: what a window of `kernel` moving by `stride` leaves of a length. */
export function windowLength(size: Dim, kernel: number, stride: number, padding: "same" | "valid"): Dim {
  if (size === null) return null;
  const span = padding === "same" ? size : size - kernel + 1;
  return Math.floor((span + stride - 1) / stride);
}

/** What a transposed convolution makes of a length (TF.js's deconvLength). */
function transposedLength(size: Dim, kernel: number, stride: number, padding: "same" | "valid"): Dim {
  if (size === null) return null;
  return padding === "same" ? size * stride : size * stride + Math.max(kernel - stride, 0);
}

const paddingOf = (value: unknown): "same" | "valid" => (value === "valid" ? "valid" : "same");

/** The Reshape a flat vector needs before an image layer or a recurrent layer, when a size can be worked out. */
function reshapeFor(length: number | null, ctx: ShapeContext, rank: 3 | 2): { label: string; shape: string } | null {
  if (length === null) return null;
  if (rank === 2) return { label: `Insert Reshape to ${length} × 1`, shape: `${length},1` };
  const picture = ctx.imageShape;
  if (picture && picture[0] * picture[1] * picture[2] === length) return { label: `Insert Reshape to ${picture.join(" × ")}`, shape: picture.join(",") };
  const side = Math.round(Math.sqrt(length));
  if (side * side === length) return { label: `Insert Reshape to ${side} × ${side} × 1`, shape: `${side},${side},1` };
  return { label: `Insert Reshape to ${length} × 1 × 1`, shape: `${length},1,1` };
}

const NEEDS: Record<number, string> = { 1: "a row of numbers", 2: "a sequence (steps × features)", 3: "an image-shaped input (height × width × channels)", 4: "a volume (depth × height × width × channels)" };

function wrongRank(name: string, label: string, needed: 1 | 2 | 3 | 4, input: Shape, fixes: FixSpec[] = []): RuleResult {
  return {
    output: null,
    issues: [
      {
        code: "E1",
        severity: "error",
        port: 0,
        fails: true,
        message: `${name} needs ${NEEDS[needed]}. It gets ${describeShape(input)}.${fixes.length ? " Reshape them first." : ""}`,
        detail: `${label} reads ${needed} ${needed === 1 ? "axis" : "axes"} per example; this input has ${input.length}.`,
        fixes,
      },
    ],
  };
}

/** The problem of a window that does not fit what it moves over: a size of nothing is left. `kernel` is the window's side. */
function windowIssue(name: string, input: Shape, outputs: Dim[], kernel: number, what: string): IssueDraft | null {
  if (!outputs.some((d) => d !== null && d <= 0)) return null;
  const window = outputs.map(() => kernel).join(" × ");
  return {
    code: "E3",
    severity: "error",
    port: 0,
    fails: true,
    message: `${name} gets ${describeShape(input)}, smaller than its ${window} window, so nothing is left ${what}.`,
    detail: `A window of ${window} does not fit in ${formatShape(input)}.`,
    fixes: [{ kind: "remove", label: `Remove ${name}` }],
  };
}

// ── rules ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const input: Rule = ({ node, name, ctx }) => {
  const text = String(node.config.shape ?? "");
  const parts = text.split(",").map((part) => part.trim()).filter((part) => part !== "");
  const parsed = parts.map((part) => parseInt(part, 10)).filter((n) => !isNaN(n) && n > 0);
  const issues: IssueDraft[] = [];
  if (parsed.length < parts.length) {
    issues.push({
      code: "E9",
      severity: "warning",
      port: null,
      message: `${name}'s shape “${text}” has a size that is not a positive whole number. The browser leaves it out and builds the model for ${parsed.length ? parsed.join(" × ") : "no shape"}.`,
      fixes: [],
    });
  }
  const shape: Shape | null = parsed.length > 0 ? parsed : ctx.fedFeatures ? [ctx.fedFeatures] : null;
  if (shape && ctx.imageShape && shape.length === 3 && shape.some((d, i) => d !== ctx.imageShape![i])) {
    const [h, w, c] = ctx.imageShape;
    issues.push({
      code: "E7",
      severity: "warning",
      port: null,
      fails: true,
      message: `${name} is ${formatShape(shape)}, but the pictures in ${ctx.datasetName ?? "the dataset"} are ${h} × ${w} × ${c}. Training would fail with a shape mismatch.`,
      fixes: [{ kind: "set", label: `Set shape to ${ctx.imageShape.join(",")}`, key: "shape", value: ctx.imageShape.join(",") }],
    });
  }
  return { output: shape, issues };
};

const dense: Rule = ({ node, name, inputs }) => {
  const [shape] = inputs;
  const units = orDefault(node.config.units, 128);
  const features = last(shape);
  const bias = node.config.use_bias !== "false";
  const output = [...shape.slice(0, -1), units];
  const issues: IssueDraft[] = [];
  if (shape.length > 1) {
    const grid = shape.length === 3 ? describeShape(shape) : formatShape(shape);
    const positions = elementCount(shape.slice(0, -1));
    const flat = elementCount(shape);
    issues.push({
      code: "E2",
      severity: "warning",
      port: 0,
      message: `${name} gets ${grid} and works on each of ${positions === null ? "its positions" : `its ${positions.toLocaleString("en-US")} positions`} separately, so it makes ${formatShape(output)} numbers per example, not ${units}.${flat !== null ? ` Put a Flatten (→ ${flat.toLocaleString("en-US")})${shape.length === 3 ? ` or a GlobalAvgPool2D (→ ${shape[2]})` : ""} before it.` : ""}`,
      fixes: [
        { kind: "insert", label: "Insert Flatten", layer: "flatten", port: 0 },
        ...(shape.length === 3 ? [{ kind: "insert", label: "Insert GlobalAvgPool2D", layer: "global_avg_pool2d", port: 0 } as FixSpec] : []),
      ],
    });
  }
  return { output, params: known(features) ? features * units + (bias ? units : 0) : 0, issues };
};

const embedding: Rule = ({ node, inputs }) => {
  const [shape] = inputs;
  const vocabulary = orDefault(node.config.num_embeddings, 10000);
  const width = orDefault(node.config.embedding_dim, 128);
  return { output: [...shape, width], params: vocabulary * width };
};

const flatten: Rule = ({ name, inputs }) => {
  const [shape] = inputs;
  // TF.js's Flatten wants at least two axes per example: a row of numbers is already flat, and it refuses one.
  if (shape.length === 1) {
    return {
      output: null,
      issues: [{ code: "E1", severity: "error", port: 0, fails: true, message: `${name} gets ${describeShape(shape)}, which is already flat. TF.js's Flatten needs at least two axes per example, so the model would not build. Remove it.`, fixes: [{ kind: "remove", label: `Remove ${name}` }] }],
    };
  }
  const count = elementCount(shape);
  if (count === null) {
    return {
      output: null,
      issues: [
        {
          code: "E9",
          severity: "error",
          port: 0,
          fails: true,
          message: `${name} needs every size to be known, but ${formatShape(shape)} has an open one (?). Give the Input a fixed length, or write out the size a Reshape's -1 stands for.`,
          fixes: [{ kind: "resolve-reshape", label: "Write out the Reshape's -1", port: 0 }],
        },
      ],
    };
  }
  return { output: [count] };
};

/** The nearest Reshape that holds exactly `have` numbers: a square for a 2-axis or 3-axis target, else the same trailing sizes with the first one worked out. */
function nearestReshape(have: number, target: number[]): number[] | null {
  const side = Math.round(Math.sqrt(have));
  if (target.length === 2 && side * side === have) return [side, side];
  if (target.length === 3 && target[2] > 0 && have % target[2] === 0) {
    const area = have / target[2];
    const edge = Math.round(Math.sqrt(area));
    if (edge * edge === area) return [edge, edge, target[2]];
  }
  const rest = target.slice(1);
  const restProduct = rest.reduce((a, b) => a * b, 1);
  return rest.length > 0 && restProduct > 0 && have % restProduct === 0 ? [have / restProduct, ...rest] : null;
}

const reshape: Rule = ({ node, name, inputs }) => {
  const [shape] = inputs;
  const target = String(node.config.shape || "").split(",").map((s) => parseInt(s.trim(), 10)).filter((n) => !isNaN(n));
  const holes = target.filter((n) => n === -1).length;
  const have = elementCount(shape);
  const fail = (message: string, fixes: FixSpec[] = []): RuleResult => ({ output: null, issues: [{ code: "E5", severity: "error", port: 0, fails: true, message, fixes }] });
  if (target.length === 0) return fail(`${name} has no target shape. Give it sizes like 28,28,1.`);
  if (holes > 1) return fail(`${name} asks for ${target.join(" × ")}, which has more than one -1. Only one size can be left for the browser to work out.`);
  if (target.some((n) => n === 0 || n < -1)) return fail(`${name} asks for ${target.join(" × ")}, but every size must be a positive whole number (or one -1).`);
  if (have === null) return holes ? { output: target.map((n) => (n === -1 ? null : n)) } : { output: target };
  const fixedProduct = target.filter((n) => n !== -1).reduce((a, b) => a * b, 1);
  if (holes === 1) {
    if (have % fixedProduct !== 0) return fail(`${name} asks for ${target.join(" × ")}, but ${have.toLocaleString("en-US")} numbers do not divide into sizes of ${fixedProduct.toLocaleString("en-US")}.`);
    // TF.js leaves a -1 as an open size when it builds the model and only fills it in when data arrives, so a layer that needs the size fails to build.
    // The shape stays open here too; what the -1 will be is kept so the fix can write it out.
    return { output: target.map((n) => (n === -1 ? null : n)), derived: { resolved: target.map((n) => (n === -1 ? have / fixedProduct : n)).join(",") } };
  }
  if (fixedProduct !== have) {
    const nearest = nearestReshape(have, target);
    return fail(
      `${name} asks for ${target.join(" × ")} (${fixedProduct.toLocaleString("en-US")} numbers) but gets ${have.toLocaleString("en-US")}.${nearest ? ` ${nearest.join(" × ")} would hold them.` : ""}`,
      nearest ? [{ kind: "set", label: `Set shape to ${nearest.join(" × ")}`, key: "shape", value: nearest.join(",") }] : [],
    );
  }
  return { output: target };
};

// Convolutions: rank, kernel, stride, padding. `needed` is the rank of an example (steps × channels = 2, a picture = 3, a volume = 4).
function convolution(type: string, needed: 2 | 3 | 4): Rule {
  const spatial = needed - 1;
  return ({ node, name, inputs, ctx }) => {
    const [shape] = inputs;
    const c = node.config;
    const label = type === "conv1d" ? "Conv1D" : type === "conv3d" ? "Conv3D" : type === "depthwise_conv2d" ? "DepthwiseConv2D" : type === "separable_conv2d" ? "SeparableConv2D" : type === "conv2d_transpose" ? "Conv2DTranspose" : "Conv2D";
    if (shape.length !== needed) {
      const fixes: FixSpec[] = [];
      if (shape.length === 1 && needed === 3) {
        const reshaped = reshapeFor(known(shape[0]) ? shape[0] : null, ctx, 3);
        if (reshaped) fixes.push({ kind: "insert", label: reshaped.label, layer: "reshape", config: { shape: reshaped.shape }, port: 0 });
      }
      if (shape.length === 1 && needed === 2 && known(shape[0])) fixes.push({ kind: "insert", label: `Insert Reshape to ${shape[0]} × 1`, layer: "reshape", config: { shape: `${shape[0]},1` }, port: 0 });
      return wrongRank(name, label, needed, shape, fixes);
    }
    const filters = orDefault(c.out_channels, type === "conv1d" ? 64 : type === "separable_conv2d" || type === "conv2d_transpose" ? 64 : 32);
    const kernel = orDefault(c.kernel_size, 3);
    const stride = orDefault(c.stride, type === "conv2d_transpose" ? 2 : 1);
    const padding = paddingOf(c.padding ?? "same");
    const channels = last(shape);
    const spatialIn = shape.slice(0, spatial);
    const spatialOut = spatialIn.map((size) => (type === "conv2d_transpose" ? transposedLength(size, kernel, stride, padding) : windowLength(size, kernel, stride, padding)));
    const issue = type === "conv2d_transpose" ? null : windowIssue(name, shape, spatialOut, kernel, "to convolve");
    if (issue) {
      const upstream: FixSpec = { kind: "set-upstream", label: "Use same padding in an earlier convolution", port: 0, types: ["conv1d", "conv2d", "conv3d", "depthwise_conv2d", "separable_conv2d"], key: "padding", value: "same" };
      issue.fixes = padding === "valid" ? [{ kind: "set", label: "Set padding to same", key: "padding", value: "same" }, ...(issue.fixes ?? [])] : [upstream, ...(issue.fixes ?? [])];
      return { output: null, issues: [issue] };
    }
    const taps = kernel ** spatial;
    let output: Shape;
    let params = 0;
    if (type === "depthwise_conv2d") {
      output = [...spatialOut, known(channels) ? channels : null];
      params = known(channels) ? taps * channels + channels : 0;
    } else if (type === "separable_conv2d") {
      output = [...spatialOut, filters];
      params = known(channels) ? taps * channels + channels * filters + filters : 0;
    } else {
      output = [...spatialOut, filters];
      params = known(channels) ? taps * channels * filters + filters : 0;
    }
    return { output, params };
  };
}

// Recurrent layers: a sequence in, one vector (or the steps) out. Num Layers stacks them and Bidirectional reads the steps both ways.
function recurrent(type: "lstm" | "gru" | "simple_rnn"): Rule {
  const gates = type === "lstm" ? 4 : type === "gru" ? 3 : 1;
  const label = type === "lstm" ? "LSTM" : type === "gru" ? "GRU" : "SimpleRNN";
  return ({ node, name, inputs }) => {
    const [shape] = inputs;
    if (shape.length !== 2) {
      const fixes: FixSpec[] = shape.length === 1 && known(shape[0]) ? [{ kind: "insert", label: `Insert Reshape to ${shape[0]} × 1`, layer: "reshape", config: { shape: `${shape[0]},1` }, port: 0 }] : [];
      return wrongRank(name, label, 2, shape, fixes);
    }
    const plan = recurrentPlan(node)!;
    const units = orDefault(node.config.hidden_size, type === "simple_rnn" ? 64 : 128);
    const returnSequences = node.config.return_sequences === "true";
    const directions = plan.bidirectional ? 2 : 1;
    let features: Dim = shape[1];
    let params = 0;
    for (let step = 0; step < plan.stacked; step++) {
      params += known(features) ? directions * gates * units * (features + units + 1) : 0;
      features = units * directions;
    }
    return { output: [...(returnSequences ? [shape[0]] : []), units * directions], params };
  };
}

function batchNorm({ node, name, inputs }: RuleInput): RuleResult {
  const [shape] = inputs;
  const features = last(shape);
  const set = whole(node.config.num_features, 0);
  const issues: IssueDraft[] = [];
  if (known(features) && set > 0 && set !== features) {
    issues.push({
      code: "E7",
      severity: "warning",
      port: null,
      message: `${name} is set to ${set} features, but its input has ${features}${shape.length === 3 ? " channels" : ""}. The browser ignores this setting; the PyTorch export would fail.`,
      fixes: [{ kind: "auto", label: "Let it follow the input", key: "num_features", value: 0 }, { kind: "set", label: `Set to ${features}`, key: "num_features", value: features }],
    });
  }
  return { output: shape, params: known(features) ? 4 * features : 0, trainable: known(features) ? 2 * features : 0, derived: known(features) ? { num_features: features } : undefined, issues };
}

function layerNorm({ node, name, inputs }: RuleInput): RuleResult {
  const [shape] = inputs;
  const features = last(shape);
  const text = String(node.config.normalized_shape ?? "auto").trim();
  const issues: IssueDraft[] = [];
  const set = text === "" || text.toLowerCase() === "auto" ? null : text.split(",").map((s) => parseInt(s.trim(), 10));
  if (known(features) && set && !(set.length === 1 && set[0] === features)) {
    issues.push({
      code: "E7",
      severity: "warning",
      port: null,
      message: `${name} is set to a normalised shape of ${text}, but the last axis of its input is ${features}. The browser normalises over the last axis and ignores this setting; the PyTorch export would fail.`,
      fixes: [{ kind: "auto", label: "Let it follow the input", key: "normalized_shape", value: "auto" }, { kind: "set", label: `Set to ${features}`, key: "normalized_shape", value: String(features) }],
    });
  }
  return { output: shape, params: known(features) ? 2 * features : 0, derived: known(features) ? { normalized_shape: String(features) } : undefined, issues };
}

const same: Rule = ({ inputs }) => ({ output: inputs[0] });

function pooling(rank: 2 | 3, kind: "max" | "avg"): Rule {
  return ({ node, name, inputs }) => {
    const [shape] = inputs;
    const label = `${kind === "max" ? "MaxPool" : "AvgPool"}${rank === 2 ? "1D" : "2D"}`;
    if (shape.length !== rank) return wrongRank(name, label, rank, shape);
    const kernel = orDefault(node.config.kernel_size, 2);
    const stride = poolStride(node.config as Record<string, string | number>);
    const moved = rank - 1;
    const out = shape.slice(0, moved).map((size) => windowLength(size, kernel, stride, "valid"));
    const issue = windowIssue(name, shape, out, kernel, "to pool");
    if (issue) {
      issue.fixes = [{ kind: "remove", label: `Remove ${name}` }, { kind: "set-upstream", label: "Use same padding in the convolution before it", port: 0, types: ["conv1d", "conv2d", "conv3d", "depthwise_conv2d", "separable_conv2d"], key: "padding", value: "same" }];
      return { output: null, issues: [issue] };
    }
    return { output: [...out, shape[moved]] };
  };
}

function globalPool(label: string): Rule {
  return ({ name, inputs }) => {
    const [shape] = inputs;
    if (shape.length !== 3) return wrongRank(name, label, 3, shape);
    return { output: [shape[2]] };
  };
}

/** The shape of two tensors added together: sizes line up from the last axis backwards, and a size of 1 stretches (TF.js's own rule). Null when they do not fit. */
function broadcast(a: Shape, b: Shape): Shape | null {
  const rank = Math.max(a.length, b.length);
  const out: Dim[] = [];
  for (let back = 1; back <= rank; back++) {
    const x = a.length >= back ? a[a.length - back] : 1;
    const y = b.length >= back ? b[b.length - back] : 1;
    if (x === null || y === null) out.unshift(x === 1 ? y : y === 1 ? x : null);
    else if (x === y || y === 1) out.unshift(x);
    else if (x === 1) out.unshift(y);
    else return null;
  }
  return out;
}

/** Add, Multiply and Average: every input must be one shape (a size of 1 may stretch, as TF.js allows). */
function elementwise(label: string): Rule {
  return ({ name, inputs, sources }) => {
    if (inputs.length < 2) return { output: inputs[0] ?? null };
    let output: Shape | null = inputs[0];
    for (let i = 1; i < inputs.length && output; i++) {
      const other = inputs[i];
      const joined: Shape | null = broadcast(output, other);
      if (!joined) {
        const first = inputs[0];
        const spatialMatch = first.length === 3 && other.length === 3 && first[0] === other[0] && first[1] === other[1];
        const fixes: FixSpec[] = [];
        if (spatialMatch && known(first[2]) && known(other[2])) {
          const [fewer, port, more] = first[2] < other[2] ? [first[2], 0, other[2]] : [other[2], i, first[2]];
          fixes.push({ kind: "set-upstream", label: `Give the narrower branch ${more} filters`, port, types: ["conv2d", "conv1d", "conv3d", "separable_conv2d", "conv2d_transpose"], key: "out_channels", value: more });
          fixes.push({ kind: "insert", label: `Insert a 1 × 1 Conv2D with ${more} filters on the ${fewer}-channel input`, layer: "conv2d", config: { out_channels: more, kernel_size: 1, stride: 1, padding: "same", activation: "none" }, port });
        }
        return {
          output: null,
          issues: [
            {
              code: "E4",
              severity: "error",
              port: i,
              fails: true,
              message: `${name} ${label === "Add" ? "adds" : label === "Multiply" ? "multiplies" : "averages"} ${formatShape(first)} ${label === "Add" ? "to" : "with"} ${formatShape(other)}. Both inputs must be the same shape.${sources[i] && sources[0] ? ` (${sources[0]} and ${sources[i]})` : ""}`,
              fixes,
            },
          ],
        };
      }
      output = joined;
    }
    return { output };
  };
}

const concatenate: Rule = ({ node, name, inputs, sources }) => {
  if (inputs.length < 2) return { output: inputs[0] ?? null };
  const rank = inputs[0].length;
  const axisSetting = node.config.axis === undefined || node.config.axis === "" ? -1 : Number(node.config.axis);
  const withBatch = axisSetting < 0 ? axisSetting + rank + 1 : axisSetting;
  const at = withBatch - 1;
  const fail = (message: string, port: number, fixes: FixSpec[] = []): RuleResult => ({ output: null, issues: [{ code: "E4", severity: "error", port, fails: true, message, fixes }] });
  if (!Number.isFinite(axisSetting) || withBatch < 1 || at >= rank) return fail(`${name} joins on axis ${node.config.axis}, but each example has ${rank} ${rank === 1 ? "axis" : "axes"} (axis 0 is the batch). Use -1 to join channels or features.`, 0, [{ kind: "set", label: "Join the last axis", key: "axis", value: -1 }]);
  let total: Dim = inputs[0][at];
  for (let i = 1; i < inputs.length; i++) {
    const other = inputs[i];
    if (other.length !== rank) return fail(`${name} joins ${formatShape(inputs[0])} with ${formatShape(other)}, which have a different number of axes.`, i);
    for (let axis = 0; axis < rank; axis++) {
      if (axis === at) continue;
      if (other[axis] !== null && inputs[0][axis] !== null && other[axis] !== inputs[0][axis]) {
        const grid = rank === 3 && axis < 2;
        const fixes: FixSpec[] = [];
        if (grid) {
          const bigger = (inputs[0][axis] as number) > (other[axis] as number) ? 0 : i;
          if ((Math.max(inputs[0][axis] as number, other[axis] as number)) === 2 * Math.min(inputs[0][axis] as number, other[axis] as number)) fixes.push({ kind: "insert", label: `Insert MaxPool2D (2) on the larger input`, layer: "max_pool2d", config: { kernel_size: 2, stride: 2 }, port: bigger });
        }
        return fail(`${name} joins ${formatShape(inputs[0])} with ${formatShape(other)}, but everything except the joined axis must match (${sources[0] ?? "the first input"} and ${sources[i] ?? "another"} differ in size ${axis + 1}).`, i, fixes);
      }
    }
    total = total === null || other[at] === null ? null : total + (other[at] as number);
  }
  const output = [...inputs[0]];
  output[at] = total;
  return { output };
};

/** Layers that have no counterpart in TF.js (or whose counterpart is not what they are called): the browser leaves them out. */
function skipped(reason: string, type?: string): Rule {
  return ({ name }) => ({
    output: null,
    build: "skipped",
    issues: [
      {
        code: "E8",
        severity: "error",
        port: null,
        fails: true,
        // A layer the portable format carries is built by PyTorch (the desktop app's Train, when its Python has PyTorch); the browser leaves it out.
        message: type && isPyTorchOnlyLayerType(type)
          ? `${name} is not built in browser training: ${reason} ${PYTORCH_ONLY_SENTENCE} The browser trains without it.`
          : `${name} is not built in browser training: ${reason} The model trains without it.`,
        fixes: [{ kind: "remove", label: `Remove ${name}` }],
      },
    ],
  });
}

/** Attention as the browser builds it (tfCodeGenerator's ATTENTION_HELPER): per head, a query, key and value projection; the heads joined and projected to the embedding size. */
const attention: Rule = ({ node, name, inputs }) => {
  const [shape] = inputs;
  const { heads, dim } = attentionSettings(node);
  const refuse = (message: string): RuleResult => ({ output: null, issues: [{ code: "E5", severity: "error", port: 0, fails: true, message, fixes: [] }] });
  if (shape.length !== 2) return refuse(`${name} reads a sequence (steps × features), and ${describeShape(shape)} is not one. Reshape the input into steps and features first.`);
  if (dim % heads !== 0) return refuse(`${name}: the embedding size (${dim}) has to divide evenly between its ${heads} heads.`);
  const features = shape[1], size = dim / heads;
  return {
    output: [shape[0], dim],
    params: known(features) ? heads * 3 * (features * size + size) + dim * dim + dim : 0,
  };
};

/** Dropout of whole channels reads a layout: a sequence (steps × channels) or a picture (height × width × channels). TF.js would only fail on the first batch. */
const channelDropout = (rank: number, what: string): Rule => ({ name, inputs }) => {
  const [shape] = inputs;
  if (shape.length === rank) return { output: shape };
  return { output: null, issues: [{ code: "E5", severity: "error", port: 0, fails: true, message: `${name} drops whole channels of ${what}, and ${describeShape(shape)} is not one. Use ordinary Dropout here.`, fixes: [] }] };
};

const NO_TFJS_LAYER = "TF.js has no such layer.";

/** The layers the code generator has no TF.js layer for (tfLayerCore's default), and why. A test holds this list to the generator. */
const SKIPPED_REASONS: Record<string, string> = {
  lambda: "a Lambda layer holds arbitrary code, which the browser does not run.",
  permute: NO_TFJS_LAYER,
  repeat_vector: NO_TFJS_LAYER,
  conv1d_transpose: NO_TFJS_LAYER,
  bidirectional: `${NO_TFJS_LAYER} Set Bidirectional on an LSTM or GRU layer instead.`,
  time_distributed: NO_TFJS_LAYER,
  cross_attention: NO_TFJS_LAYER,
  positional_encoding: NO_TFJS_LAYER,
  transformer_encoder: NO_TFJS_LAYER,
  transformer_decoder: NO_TFJS_LAYER,
  feed_forward: NO_TFJS_LAYER,
  group_norm: NO_TFJS_LAYER,
  instance_norm: NO_TFJS_LAYER,
  rms_norm: NO_TFJS_LAYER,
  adaptive_avg_pool2d: NO_TFJS_LAYER,
  mish: NO_TFJS_LAYER,
  subtract: NO_TFJS_LAYER,
  split: NO_TFJS_LAYER,
};
export const SKIPPED_TYPES: ReadonlySet<string> = new Set(Object.keys(SKIPPED_REASONS));

const NOT_A_LAYER: Rule = () => ({ output: null, build: "not-a-layer" });

export const RULES: Record<string, Rule> = {
  input,
  dense: needsLastAxis(dense, "A Dense layer"),
  embedding,
  flatten,
  reshape,
  conv1d: needsLastAxis(convolution("conv1d", 2), "A convolution"),
  conv2d: needsLastAxis(convolution("conv2d", 3), "A convolution"),
  conv3d: needsLastAxis(convolution("conv3d", 4), "A convolution"),
  depthwise_conv2d: needsLastAxis(convolution("depthwise_conv2d", 3), "A convolution"),
  separable_conv2d: needsLastAxis(convolution("separable_conv2d", 3), "A convolution"),
  conv2d_transpose: needsLastAxis(convolution("conv2d_transpose", 3), "A convolution"),
  lstm: needsLastAxis(recurrent("lstm"), "An LSTM layer"),
  gru: needsLastAxis(recurrent("gru"), "A GRU layer"),
  simple_rnn: needsLastAxis(recurrent("simple_rnn"), "A SimpleRNN layer"),
  batch_norm: needsLastAxis(batchNorm, "A normalisation layer"),
  layer_norm: needsLastAxis(layerNorm, "A normalisation layer"),
  dropout: same,
  spatial_dropout1d: channelDropout(2, "a sequence (steps × channels)"),
  spatial_dropout2d: channelDropout(3, "pictures (height × width × channels)"),
  alpha_dropout: same,
  max_pool1d: pooling(2, "max"),
  max_pool2d: pooling(3, "max"),
  avg_pool1d: pooling(2, "avg"),
  avg_pool2d: pooling(3, "avg"),
  global_avg_pool2d: globalPool("GlobalAvgPool2D"),
  global_max_pool2d: globalPool("GlobalMaxPool2D"),
  relu: same,
  leaky_relu: same,
  gelu: same,
  silu: same,
  softmax: same,
  sigmoid: same,
  tanh_act: same,
  add: elementwise("Add"),
  multiply: elementwise("Multiply"),
  average: elementwise("Average"),
  concatenate,
  multi_head_attention: attention,
  self_attention: attention,

  ...Object.fromEntries(Object.entries(SKIPPED_REASONS).map(([type, reason]) => [type, skipped(reason, type)])),

  // Not layers: the head, the loss, the optimizer and notes on the canvas.
  output: NOT_A_LAYER,
  cross_entropy: NOT_A_LAYER,
  mse_loss: NOT_A_LAYER,
  bce_loss: NOT_A_LAYER,
  adam: NOT_A_LAYER,
  adamw: NOT_A_LAYER,
  sgd: NOT_A_LAYER,
  rmsprop: NOT_A_LAYER,
  comment: NOT_A_LAYER,
  group_box: NOT_A_LAYER,
};

/** Types the engine cannot check on purpose: classical algorithms and Hugging Face blocks have their own checks and generators. */
export const UNCHECKED_TYPES: ReadonlySet<string> = new Set([
  "linear_regression", "logistic_regression", "decision_tree", "random_forest", "adaboost", "gradient_boosting", "knn", "kmeans", "naive_bayes", "svm", "density_estimation",
  "hf_text", "hf_image", "hf_pretrained", "hf_lora", "hf_head",
]);
