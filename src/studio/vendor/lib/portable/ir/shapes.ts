// Shape inference over the portable IR. Shapes exclude the batch axis and are written in the IR's own layout (`NC`: [features]; `NTC`: [steps, features];
// `NHWC`: [h, w, c]; `NCHW`: [c, h, w]).
//
// The messages of an `IrShapeError` read as what follows the layer's name ("reads [7, 7, 64]; …", "cannot fit a 3×3 window in …").
//
// `opOutputShape` is the transfer function of one op. fromBuilderGraph.ts calls it while it builds the ops (it needs the size of a feature map to write
// a "same" padding down), and `inferIrShapes` calls it over a finished IR, so a compiled IR is checked by the same code that built it. The tests then
// compare both with the shapes TensorFlow.js itself reports for the same layers, which is the check that does not share this file's mistakes.

import type { Ir, IrOp } from "../schema";
import { spatialSize, windowCount } from "./core";

export type IrLayout = Ir["input"]["layout"];

/** An op was handed a tensor it cannot take. `opId` names the op, so a caller can point at the canvas node it came from. */
export class IrShapeError extends Error {
  constructor(
    readonly opId: string,
    message: string,
  ) {
    super(message);
    this.name = "IrShapeError";
  }
}

export function isImageLayout(layout: IrLayout): boolean {
  return layout === "NHWC" || layout === "NCHW";
}

/** The axes of a feature map in a layout. */
export function imageAxes(layout: IrLayout): { h: number; w: number; c: number } {
  return layout === "NCHW" ? { h: 1, w: 2, c: 0 } : { h: 0, w: 1, c: 2 };
}

/** The axis a batch-norm statistic is kept per in a tensor of this shape: the channels of a feature map, or the features of a vector. */
export function featureAxis(shape: readonly number[], layout: IrLayout): number {
  return shape.length === 3 && isImageLayout(layout) ? imageAxes(layout).c : shape.length - 1;
}

const product = (shape: readonly number[]) => shape.reduce((a, b) => a * b, 1);
const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((n, i) => n === b[i]);
const show = (shape: readonly number[]) => `[${shape.join(", ")}]`;

/** The shape one op produces from the shapes it reads. Throws `IrShapeError` when the op cannot take them. */
export function opOutputShape(op: IrOp, inputs: readonly (readonly number[])[], layout: IrLayout): number[] {
  const fail = (message: string): never => {
    throw new IrShapeError(op.id, message);
  };
  const first = inputs[0] ?? [];
  const image = isImageLayout(layout);
  const needsMap = () => {
    if (!image || first.length !== 3) fail(`reads ${show(first)}, but needs an image (a ${layout === "NCHW" ? "[c, h, w]" : "[h, w, c]"} tensor).`);
  };

  switch (op.kind) {
    case "dense": {
      if (first.length !== 1) fail(`reads ${show(first)}; a Dense layer needs a flat input, so put a Flatten or a global pooling before it.`);
      return [op.params.units];
    }
    case "conv2d":
    case "maxpool2d":
    case "avgpool2d": {
      needsMap();
      const { h, w, c } = imageAxes(layout);
      const [top, left, bottom, right] = op.params.padding.pads;
      const dilation = op.kind === "conv2d" ? op.params.dilation : ([1, 1] as [number, number]);
      const out = [...first];
      out[h] = spatialSize(first[h], op.params.kernel[0], op.params.stride[0], top, bottom, dilation[0]);
      out[w] = spatialSize(first[w], op.params.kernel[1], op.params.stride[1], left, right, dilation[1]);
      if (op.kind === "conv2d") out[c] = op.params.filters;
      if (out[h] <= 0 || out[w] <= 0) fail(`cannot fit a ${op.params.kernel[0]}×${op.params.kernel[1]} window in ${show(first)}.`);
      return out;
    }
    case "depthwiseconv2d":
    case "separableconv2d": {
      needsMap();
      const { h, w, c } = imageAxes(layout);
      const [top, left, bottom, right] = op.params.padding.pads;
      const out = [...first];
      out[h] = spatialSize(first[h], op.params.kernel[0], op.params.stride[0], top, bottom);
      out[w] = spatialSize(first[w], op.params.kernel[1], op.params.stride[1], left, right);
      if (op.kind === "separableconv2d") out[c] = op.params.filters;
      if (out[h] <= 0 || out[w] <= 0) fail(`cannot fit a ${op.params.kernel[0]}×${op.params.kernel[1]} window in ${show(first)}.`);
      return out;
    }
    case "convtranspose2d": {
      needsMap();
      const { h, w, c } = imageAxes(layout);
      const [top, left, bottom, right] = op.params.crop.pads;
      const out = [...first];
      // The full result of a transposed convolution is (size − 1) · stride + kernel wide; the crop and the extra cells come off and on.
      out[h] = (first[h] - 1) * op.params.stride[0] + op.params.kernel[0] - top - bottom + op.params.outputPadding[0];
      out[w] = (first[w] - 1) * op.params.stride[1] + op.params.kernel[1] - left - right + op.params.outputPadding[1];
      out[c] = op.params.filters;
      if (out[h] <= 0 || out[w] <= 0) fail(`makes nothing of ${show(first)}: the crop is larger than the result.`);
      return out;
    }
    case "globalavgpool2d":
    case "globalmaxpool2d": {
      needsMap();
      return [first[imageAxes(layout).c]];
    }
    case "embedding": {
      if (first.length !== 1) fail(`reads ${show(first)}; an Embedding layer needs a flat vector of token ids (one number for each position).`);
      return [first[0], op.params.dim];
    }
    case "conv1d":
    case "maxpool1d":
    case "avgpool1d": {
      if (first.length !== 2) fail(`reads ${show(first)}, but needs a sequence ([steps, channels]).`);
      const [before, after] = op.kind === "conv1d" ? op.params.padding.pads : [0, 0];
      const steps = windowCount(first[0], op.params.kernel, op.params.stride, before, after, op.kind === "conv1d" ? op.params.dilation : 1);
      if (steps <= 0) fail(`cannot fit a window of ${op.params.kernel} in ${show(first)}.`);
      return [steps, op.kind === "conv1d" ? op.params.filters : first[1]];
    }
    case "spatialdropout1d": {
      if (first.length !== 2) fail(`reads ${show(first)}, but needs a sequence ([steps, channels]): it drops whole channels.`);
      return [...first];
    }
    case "flatten":
      return [product(first)];
    case "reshape": {
      if (first.length > 2) fail(`reads ${show(first)}; the portable format reshapes a vector or a sequence only (an image is ordered differently by the two libraries).`);
      if (product(op.params.shape) !== product(first)) fail(`cannot make ${show(op.params.shape)} (${product(op.params.shape)} values) from ${show(first)} (${product(first)}).`);
      return [...op.params.shape];
    }
    case "lstm":
    case "gru":
    case "simple_rnn": {
      if (first.length !== 2) fail(`reads ${show(first)}, but needs a sequence ([steps, features]).`);
      const units = op.params.units * (op.params.bidirectional ? 2 : 1);
      return op.params.returnSequences ? [first[0], units] : [units];
    }
    case "batchnorm":
    case "layernorm":
    case "dropout":
    case "alphadropout":
    case "relu":
    case "leaky_relu":
    case "gelu":
    case "silu":
    case "sigmoid":
    case "tanh":
    case "softmax":
    case "mish":
    case "rmsnorm":
      return [...first];
    case "groupnorm": {
      const channels = first[featureAxis(first, layout)];
      if (channels === undefined || channels % op.params.groups !== 0) fail(`splits ${channels ?? "no"} channels into ${op.params.groups} groups; the groups must divide the channels.`);
      return [...first];
    }
    case "instancenorm": {
      if (first.length < 2) fail(`reads ${show(first)}; an instance is normalised over the steps or the pixels of each channel, so it needs a sequence or an image.`);
      return [...first];
    }
    case "adaptiveavgpool2d": {
      needsMap();
      const { h, w } = imageAxes(layout);
      const out = [...first];
      out[h] = op.params.output[0];
      out[w] = op.params.output[1];
      return out;
    }
    case "permute": {
      if (op.params.dims.length !== first.length) fail(`reorders ${op.params.dims.length} axes, but reads ${show(first)}.`);
      if ([...op.params.dims].sort((a, b) => a - b).some((d, i) => d !== i + 1)) fail(`is given the order ${op.params.dims.join(", ")}, which does not use each of the axes 1 to ${first.length} once.`);
      return op.params.dims.map((d) => first[d - 1]);
    }
    case "repeatvector": {
      if (first.length !== 1) fail(`reads ${show(first)}; it repeats a flat vector.`);
      return [op.params.n, first[0]];
    }
    case "timedense": {
      if (first.length !== 2) fail(`reads ${show(first)}, but needs a sequence ([steps, features]) to apply a layer to every step of.`);
      return [first[0], op.params.units];
    }
    case "convtranspose1d": {
      if (first.length !== 2) fail(`reads ${show(first)}, but needs a sequence ([steps, channels]).`);
      const steps = (first[0] - 1) * op.params.stride + op.params.kernel - op.params.crop.pads[0] - op.params.crop.pads[1] + op.params.outputPadding;
      if (steps <= 0) fail(`makes nothing of ${show(first)}: the crop is larger than the result.`);
      return [steps, op.params.filters];
    }
    case "attention": {
      if (first.length !== 2) fail(`reads ${show(first)}, but attention needs a sequence ([steps, features]).`);
      if (op.params.dim % op.params.heads !== 0) fail(`has an embedding size of ${op.params.dim} that ${op.params.heads} heads do not divide.`);
      return [first[0], op.params.dim];
    }
    case "crossattention": {
      const query = first;
      const memory = inputs[1] ?? [];
      if (inputs.length !== 2 || query.length !== 2 || memory.length !== 2) fail(`reads ${inputs.map(show).join(" and ")}; it needs two sequences ([steps, features]), the first asking and the second answering.`);
      if (op.params.dim % op.params.heads !== 0) fail(`has an embedding size of ${op.params.dim} that ${op.params.heads} heads do not divide.`);
      return [query[0], op.params.dim];
    }
    case "positionalencoding": {
      if (first.length !== 2) fail(`reads ${show(first)}, but needs a sequence ([steps, features]).`);
      if (first[0] > op.params.maxLen) fail(`reads ${first[0]} steps, but its Max Length is ${op.params.maxLen}.`);
      return [...first];
    }
    case "transformerencoder":
    case "transformerdecoder": {
      const target = first;
      const memory = inputs[1] as readonly number[] | undefined;
      if (target.length !== 2 || (op.kind === "transformerdecoder" && (inputs.length !== 2 || memory!.length !== 2))) fail(`reads ${inputs.map(show).join(" and ")}; it needs ${op.kind === "transformerdecoder" ? "two sequences" : "a sequence"} ([steps, features]).`);
      if (target[1] !== op.params.dModel || (memory && memory[1] !== op.params.dModel)) fail(`reads ${inputs.map(show).join(" and ")}, but its D Model is ${op.params.dModel}; the features must match, so put a Dense layer before it.`);
      if (op.params.dModel % op.params.heads !== 0) fail(`has a D Model of ${op.params.dModel} that ${op.params.heads} heads do not divide.`);
      return [...target];
    }
    case "feedforward": {
      if (first.length < 1 || first.length > 2) fail(`reads ${show(first)}; it needs a vector or a sequence.`);
      return [...first.slice(0, -1), op.params.dModel];
    }
    case "add":
    case "multiply":
    case "average": {
      if (inputs.length < 2) fail("needs at least two inputs.");
      const bad = inputs.find((shape) => !same(shape, first));
      const verb = op.kind === "add" ? "adds" : op.kind === "multiply" ? "multiplies" : "averages";
      if (bad) fail(`${verb} ${show(first)} ${op.kind === "add" ? "to" : "with"} ${show(bad)}; the shapes must match${op.kind === "add" ? ", so add a projection on the shortcut" : ""}.`);
      return [...first];
    }
    case "subtract": {
      if (inputs.length !== 2) fail("takes exactly two inputs.");
      if (!same(inputs[0], inputs[1])) fail(`subtracts ${show(inputs[1])} from ${show(inputs[0])}; the shapes must match.`);
      return [...first];
    }
    case "concat": {
      if (inputs.length < 2) fail("needs at least two inputs.");
      const axis = op.params.axis < 0 ? first.length + op.params.axis : op.params.axis;
      if (!Number.isInteger(axis) || axis < 0 || axis >= first.length) fail(`has no axis ${op.params.axis} to join on in ${show(first)}.`);
      const bad = inputs.find((shape) => shape.length !== first.length || shape.some((n, i) => i !== axis && n !== first[i]));
      if (bad) fail(`joins ${show(first)} and ${show(bad)}, which differ on an axis other than ${axis}.`);
      const out = [...first];
      out[axis] = inputs.reduce((sum, shape) => sum + shape[axis], 0);
      return out;
    }
  }
}

/** The shape of the model input, checked against its layout. */
export function checkInputShape(input: Ir["input"]): void {
  const want = isImageLayout(input.layout) ? 3 : input.layout === "NTC" ? 2 : 1;
  if (input.shape.length !== want) {
    throw new IrShapeError("input", `a ${input.layout} input has ${want} axes (without the batch), but the shape is ${show(input.shape)}.`);
  }
}

/** The shape every op of an IR produces, by op id, and `input` for the model input. Throws `IrShapeError` at the first op that cannot read its inputs. */
export function inferIrShapes(ir: Pick<Ir, "input" | "ops">): Map<string, number[]> {
  checkInputShape(ir.input);
  const shapes = new Map<string, number[]>([["input", [...ir.input.shape]]]);
  for (const op of ir.ops) {
    const inputs = op.inputs.map((source) => {
      const shape = shapes.get(source);
      if (!shape) throw new IrShapeError(op.id, `reads "${source}", which is not "input" or an earlier op.`);
      return shape;
    });
    shapes.set(op.id, opOutputShape(op, inputs, ir.input.layout));
  }
  return shapes;
}
