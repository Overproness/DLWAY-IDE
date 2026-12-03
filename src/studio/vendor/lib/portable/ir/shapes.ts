// Shape inference over the portable IR. Shapes exclude the batch axis and are written in the IR's own layout (`NC`: [features]; `NTC`: [steps, features];
// `NHWC`: [h, w, c]; `NCHW`: [c, h, w]).
//
// The messages of an `IrShapeError` read as what follows the layer's name ("reads [7, 7, 64]; …", "cannot fit a 3×3 window in …").
//
// `opOutputShape` is the transfer function of one op. fromBuilderGraph.ts calls it while it builds the ops (it needs the size of a feature map to write
// a "same" padding down), and `inferIrShapes` calls it over a finished IR, so a compiled IR is checked by the same code that built it. The tests then
// compare both with the shapes TensorFlow.js itself reports for the same layers, which is the check that does not share this file's mistakes.

import type { Ir, IrOp } from "../schema";
import { spatialSize } from "./core";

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
    case "globalavgpool2d": {
      needsMap();
      return [first[imageAxes(layout).c]];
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
    case "relu":
    case "leaky_relu":
    case "gelu":
    case "silu":
    case "sigmoid":
    case "tanh":
    case "softmax":
      return [...first];
    case "add": {
      if (inputs.length < 2) fail("needs at least two inputs.");
      const bad = inputs.find((shape) => !same(shape, first));
      if (bad) fail(`adds ${show(first)} to ${show(bad)}; the shapes must match, so add a projection on the shortcut.`);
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
