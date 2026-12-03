import type { ArchitectureSpec, EffectiveConfig } from '../types';
import { inferShapes } from './shapeInference';
import type { GenerationTarget } from '../types';
/** Builder is a diagram of this pinned IR. Generated source remains authoritative. */
export function researchGraph(architecture: ArchitectureSpec, config: EffectiveConfig, target: GenerationTarget, title: string) {
  const compiled = inferShapes(architecture, target);
  const types: Record<string, string> = { maxpool2d: 'max_pool2d', avgpool2d: 'avg_pool2d', globalavgpool2d: 'global_avg_pool2d', batchnorm: 'batch_norm', tanh: 'tanh_act', concat: 'concatenate', pad_channels: 'lambda' };
  const nodes = [{ id: 'input', type: 'input', x: 40, y: 80, config: { shape: architecture.inputShape.join(',') } as Record<string, string | number> }];
  const connections: { id: string; fromNode: string; fromPort: number; toNode: string; toPort: number }[] = [];
  for (const [index, node] of compiled.operations.entries()) {
    const op = node.operation;
    const values: Record<string, string | number> = Object.fromEntries(Object.entries(op.params).map(([key, value]) => [key, typeof value === 'number' || typeof value === 'string' ? value : String(value)]));
    if (op.kind === 'dense') Object.assign(values, { units: op.params.units, activation: 'linear', use_bias: String(op.params.bias ?? true), kernelInitializer: 'glorotUniform', biasInitializer: 'zeros' });
    if (op.kind === 'conv2d') Object.assign(values, { out_channels: op.params.filters, kernel_size: op.params.kernelSize, stride: op.params.stride, padding: op.params.padding, activation: 'linear', use_bias: String(op.params.bias ?? true) });
    if (op.kind === 'maxpool2d' || op.kind === 'avgpool2d') Object.assign(values, { kernel_size: op.params.kernelSize, stride: op.params.stride, padding: op.params.padding });
    if (op.kind === 'dropout') values.p = Number(op.params.rate);
    if (op.kind === 'pad_channels') values.expression = `zero-pad channels to ${op.params.channels}, keep every ${op.params.stride ?? 1} pixel(s)`;
    nodes.push({ id: op.id, type: types[op.kind] ?? op.kind, x: 40 + (index + 1) * 245, y: 80 + (op.inputs[0] === 'input' && index > 0 ? 170 : 0), config: values });
    op.inputs.forEach((input, port) => connections.push({ id: input + '-' + op.id + '-' + port, fromNode: input, fromPort: 0, toNode: op.id, toPort: port }));
  }
  return { schemaVersion: 1, nodes, connections, viewport: { pan: { x: 0, y: 0 }, zoom: 0.65, gridSnap: true }, training: { modelName: title, checkpointFrequency: 1, resume: false, epochs: Number(config.epochs ?? 1), batchSize: Number(config.batchSize ?? 1), shuffle: config.shuffle === true, earlyStoppingEnabled: Number(config.earlyStoppingPatience) > 0, earlyStoppingPatience: Number(config.earlyStoppingPatience ?? 0) }, research: { authority: 'code', target, layout: architecture.layout, architecture, shapes: compiled.operations.map(node => ({ id: node.operation.id, shape: node.shape })), message: 'Pinned Research architecture. Edit its Configuration or source files; Builder code generation is disabled for this diagram.' } };
}
