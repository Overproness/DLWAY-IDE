// The part of the portable IR that more than one reader needs: how big a convolution or pooling output is, how TensorFlow pads, and which ops take
// one input or many. Research's shape inference (lib/research/generation/shapeInference.ts) and the Builder's compiler (fromBuilderGraph.ts) both read
// it, so the two cannot disagree about what a "same" convolution with a stride of 2 produces.
//
// No imports: this file is arithmetic, and it is loaded by code that runs in a worker as well as by the page.

/** A padding written out as four amounts: top, left, bottom, right (the order lib/portable/schema.ts's `paddingSchema` uses). */
export type Pads = [top: number, left: number, bottom: number, right: number];

export const NO_PADS: Pads = [0, 0, 0, 0];

/** How many positions a window of `kernel` (spread by `dilation`) can take along `size` cells that are padded by `before` and `after`. 0 or less means the window does not fit. */
export function windowCount(size: number, kernel: number, stride: number, before: number, after: number, dilation = 1): number {
  const span = dilation * (kernel - 1) + 1;
  return Math.floor((size + before + after - span) / stride) + 1;
}

/**
 * The padding TensorFlow's "same" adds along one axis. The output has `ceil(size / stride)` cells, and the padding that makes that so is split with the odd
 * cell on the **after** side (bottom/right): `tf.conv2d` with `pad: "same"` does this, and PyTorch's `padding="same"` refuses a stride above 1. That is why the
 * IR writes the amounts down instead of saying "same".
 */
export function samePads(size: number, kernel: number, stride: number, dilation = 1): [before: number, after: number] {
  const span = dilation * (kernel - 1) + 1;
  const out = Math.ceil(size / stride);
  const total = Math.max((out - 1) * stride + span - size, 0);
  const before = Math.floor(total / 2);
  return [before, total - before];
}

/** Padding along one axis for a canvas `padding` setting. */
export function axisPads(mode: "same" | "valid", size: number, kernel: number, stride: number, dilation = 1): [number, number] {
  return mode === "same" ? samePads(size, kernel, stride, dilation) : [0, 0];
}

/** Both spatial axes of an `[h, w]` map: the four explicit amounts for a canvas `padding` setting. */
export function spatialPads(mode: "same" | "valid", h: number, w: number, kernel: [number, number], stride: [number, number], dilation: [number, number] = [1, 1]): Pads {
  const [top, bottom] = axisPads(mode, h, kernel[0], stride[0], dilation[0]);
  const [left, right] = axisPads(mode, w, kernel[1], stride[1], dilation[1]);
  return [top, left, bottom, right];
}

/**
 * What TensorFlow.js's transposed convolution cuts from, and adds to, one axis of its full result `(size − 1) · stride + kernel`. "valid" keeps all of it; "same"
 * makes `size · stride` cells, cutting `kernel − stride` (the odd cell from the end) when the kernel is the larger. When the stride is the larger the full result is
 * short of `size · stride`, and the cells after it are reached by the bias alone (`extra`).
 */
export function transposeEdges(mode: "same" | "valid", kernel: number, stride: number): { crop: [before: number, after: number]; extra: number } {
  const total = mode === "same" ? Math.max(kernel - stride, 0) : 0;
  const before = Math.floor(total / 2);
  return { crop: [before, total - before], extra: Math.max(stride - kernel, 0) };
}

/** The size of one spatial axis after a convolution or pooling with explicit padding. */
export function spatialSize(size: number, kernel: number, stride: number, before: number, after: number, dilation = 1): number {
  return windowCount(size, kernel, stride, before, after, dilation);
}

/**
 * Output size along an axis for a padding given the way Research and the canvas give it: "same", "valid", or a number of cells on every side.
 * ("same" comes out as `ceil(size / stride)`, which the tests hold equal to what `samePads` and `windowCount` give together.)
 */
export function outputSize(size: number, kernel: number, stride: number, padding: number | string): number {
  if (padding === "same") {
    const [before, after] = samePads(size, kernel, stride);
    return windowCount(size, kernel, stride, before, after);
  }
  const each = padding === "valid" ? 0 : Number(padding);
  return windowCount(size, kernel, stride, each, each);
}

/** Ops that read several tensors; every other op reads exactly one. */
export const MERGE_OPS: readonly string[] = ["add", "concat", "multiply", "average", "subtract"];

export function isMergeOp(kind: string): boolean {
  return MERGE_OPS.includes(kind);
}

/** Ops that hold a learned tensor of their own, and so appear in the IR's `parameters`. */
export const WEIGHTED_OPS: readonly string[] = ["dense", "conv2d", "batchnorm", "layernorm", "lstm", "gru", "simple_rnn", "embedding", "conv1d", "depthwiseconv2d", "separableconv2d", "convtranspose2d", "groupnorm", "instancenorm", "rmsnorm", "timedense", "convtranspose1d", "attention", "crossattention", "transformerencoder", "transformerdecoder", "feedforward"];

/** The ops of a design that the browser has no TF.js layer for: the design trains on PyTorch and deploys as ONNX (plan 19 L, D4). */
export function pytorchOnlyOps(ir: { ops: readonly { id: string; pytorchOnly?: true }[] }): { id: string }[] {
  return ir.ops.filter((op) => op.pytorchOnly === true);
}

/** Ops that read the spatial axes of an image tensor. */
export const SPATIAL_OPS: readonly string[] = ["conv2d", "maxpool2d", "avgpool2d", "globalavgpool2d", "globalmaxpool2d", "depthwiseconv2d", "separableconv2d", "convtranspose2d", "adaptiveavgpool2d"];

/**
 * The ops that end a classifier's forward pass in a probability: what the loss reads, for a loss that takes probabilities.
 * (A sigmoid ends a binary head, a softmax a multi-class one.)
 */
export const PROBABILITY_OPS: readonly string[] = ["softmax", "sigmoid"];
