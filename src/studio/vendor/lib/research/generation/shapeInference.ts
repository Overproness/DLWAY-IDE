import { isMergeOp, outputSize } from "@/lib/portable/ir/core";
import type { ArchitectureSpec, GenerationTarget, Operation } from "../types";

export interface CompiledOperation { operation: Operation; inputShapes: number[][]; shape: number[]; }
export interface CompiledArchitecture { inputShape: number[]; operations: CompiledOperation[]; outputShape: number[]; layout: ArchitectureSpec["layout"]; }
export const SUPPORTED_OPERATIONS = ["dense", "conv2d", "maxpool2d", "avgpool2d", "flatten", "relu", "tanh", "sigmoid", "softmax", "dropout", "batchnorm", "add", "concat", "globalavgpool2d", "pad_channels"];

function numberParam(op: Operation, key: string, fallback?: number): number {
  const value = op.params[key] ?? fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${op.id}.${key}: a concrete number is required.`);
  return value;
}
function count(op: Operation, key: string, fallback?: number): number {
  const value = numberParam(op, key, fallback);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${op.id}.${key}: a positive integer is required.`);
  return value;
}
// The size arithmetic is the portable IR's (lib/portable/ir/core.ts), so Research and the Builder cannot disagree about it.
const dimension = outputSize;

/** Shapes exclude the batch dimension. Operation order is a deterministic topological sort. */
export function inferShapes(architecture: ArchitectureSpec, target: GenerationTarget): CompiledArchitecture {
  if (target === "sklearn") {
    const op = architecture.operations[0], allowed = ['classes', 'C', 'tol', 'maxIter', 'fitIntercept', 'classWeight', 'solver'];
    if (architecture.inputShape.length !== 1 || architecture.layout !== 'NC' || architecture.operations.length !== 1 || op.kind !== 'logistic_regression' || op.inputs.length !== 1 || op.inputs[0] !== 'input' || architecture.outputId !== op.id || Object.keys(op.params).some(key => !allowed.includes(key))) throw new Error('Classical graph must explicitly declare one supported estimator and a numeric feature contract.');
    const shape = [count(op, 'classes')];
    return { inputShape: architecture.inputShape, operations: [{ operation: op, inputShapes: [architecture.inputShape], shape }], outputShape: shape, layout: 'NC' };
  }
  const ids = new Set(["input"]);
  for (const op of architecture.operations) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(op.id) || ids.has(op.id)) throw new Error(`Invalid or duplicate operation ID: ${op.id}`);
    ids.add(op.id);
    if (!SUPPORTED_OPERATIONS.includes(op.kind)) throw new Error(`${op.id}: unsupported operation ${op.kind}.`);
    const fields: Record<string, string[]> = { dense: ['units', 'bias'], conv2d: ['filters', 'kernelSize', 'stride', 'padding', 'bias'], maxpool2d: ['kernelSize', 'stride', 'padding'], avgpool2d: ['kernelSize', 'stride', 'padding'], dropout: ['rate'], batchnorm: ['epsilon', 'momentum', 'affine'], concat: ['axis'], pad_channels: ['channels', 'stride'] };
    const unknown = Object.keys(op.params).filter(key => !(fields[op.kind] ?? []).includes(key));
    if (unknown.length) throw new Error(`${op.id}: parameters have no verified mapping: ${unknown.join(', ')}.`);
    if (op.inputs.length === 0 || op.inputs.some(input => !["input", ...architecture.operations.map(o => o.id)].includes(input))) throw new Error(`${op.id}: missing input port.`);
    if (!isMergeOp(op.kind) && op.inputs.length !== 1) throw new Error(`${op.id}: requires exactly one input.`);
  }
  const image = architecture.inputShape.length === 3;
  if (image && architecture.layout === "NC") throw new Error("Image input requires NCHW or NHWC layout.");
  if (!image && architecture.layout !== "NC") throw new Error("Tabular input requires NC layout.");
  const shapes = new Map<string, number[]>([["input", architecture.inputShape]]);
  const ordered: CompiledOperation[] = [];
  let pending = [...architecture.operations];
  while (pending.length) {
    const next = pending.find(op => op.inputs.every(input => shapes.has(input)));
    if (!next) throw new Error("Architecture contains a cycle or unreachable input.");
    const inputs = next.inputs.map(input => shapes.get(input)!);
    const shape = [...inputs[0]];
    const p = next.params;
    switch (next.kind) {
      case "dense":
        if (shape.length !== 1) throw new Error(`${next.id}: flatten or global pooling before dense.`);
        shape[0] = count(next, "units"); break;
      case "conv2d": case "maxpool2d": case "avgpool2d": {
        if (shape.length !== 3) throw new Error(`${next.id}: expected an image tensor.`);
        const h = architecture.layout === "NCHW" ? 1 : 0;
        const w = h + 1;
        const c = architecture.layout === "NCHW" ? 0 : 2;
        const kernel = count(next, "kernelSize");
        const stride = count(next, "stride", next.kind === "conv2d" ? 1 : kernel);
        const padding = p.padding ?? "valid";
        if (padding !== "same" && padding !== "valid" && !(typeof padding === "number" && Number.isInteger(padding) && padding >= 0)) throw new Error(`${next.id}: unsupported padding.`);
        if (next.kind === "conv2d" && target === "pytorch" && padding === "same" && stride !== 1) throw new Error(`${next.id}: strided same padding requires an explicit verified padding operation.`);
        shape[h] = dimension(shape[h], kernel, stride, padding === "valid" ? 0 : padding);
        shape[w] = dimension(shape[w], kernel, stride, padding === "valid" ? 0 : padding);
        if (next.kind === "conv2d") shape[c] = count(next, "filters");
        if (shape.some(n => n <= 0)) throw new Error(`${next.id}: kernel produces an empty tensor.`);
        if (target === "tfjs" && typeof padding === "number" && padding !== 0) throw new Error(`${next.id}: numeric padding is native-only.`);
        break;
      }
      case "pad_channels": {
        // ResNet's "option A" shortcut: every stride-th pixel is kept, and channels of zeros are added after the ones there are.
        if (shape.length !== 3) throw new Error(`${next.id}: expected an image tensor.`);
        const c = architecture.layout === "NCHW" ? 0 : 2, h = architecture.layout === "NCHW" ? 1 : 0;
        const channels = count(next, "channels"), stride = count(next, "stride", 1);
        if (channels < shape[c]) throw new Error(`${next.id}: zero padding cannot remove channels (${shape[c]} in, ${channels} out).`);
        shape[h] = Math.ceil(shape[h] / stride);
        shape[h + 1] = Math.ceil(shape[h + 1] / stride);
        shape[c] = channels;
        break;
      }
      case "flatten": shape.splice(0, shape.length, shape.reduce((a, b) => a * b, 1)); break;
      case "globalavgpool2d":
        if (shape.length !== 3) throw new Error(`${next.id}: expected image tensor.`);
        shape.splice(0, shape.length, architecture.layout === "NCHW" ? shape[0] : shape[2]); break;
      case "add":
        if (inputs.length < 2 || inputs.some(s => JSON.stringify(s) !== JSON.stringify(shape))) throw new Error(`${next.id}: residual addition requires matching shapes; add a projection shortcut.`);
        break;
      case "concat": {
        const axis = numberParam(next, "axis");
        if (!Number.isInteger(axis) || axis < 0 || axis >= shape.length || inputs.some(s => s.length !== shape.length || s.some((n, i) => i !== axis && n !== shape[i]))) throw new Error(`${next.id}: incompatible concatenation shapes/axis.`);
        shape[axis] = inputs.reduce((sum, s) => sum + s[axis], 0); break;
      }
      case "dropout":
        if (numberParam(next, "rate") < 0 || numberParam(next, "rate") >= 1) throw new Error(`${next.id}: dropout must be in [0,1).`); break;
    }
    shapes.set(next.id, shape); ordered.push({ operation: next, inputShapes: inputs, shape });
    pending = pending.filter(op => op !== next);
  }
  const outputShape = shapes.get(architecture.outputId);
  if (!outputShape || architecture.outputId === "input") throw new Error("Missing model output.");
  const used = new Set<string>();
  const visit = (opId: string) => { if (used.has(opId)) return; used.add(opId); architecture.operations.find(op => op.id === opId)?.inputs.forEach(visit); };
  visit(architecture.outputId);
  if (architecture.operations.some(op => !used.has(op.id))) throw new Error("Architecture contains operations disconnected from the output.");
  return { inputShape: architecture.inputShape, operations: ordered, outputShape, layout: architecture.layout };
}
