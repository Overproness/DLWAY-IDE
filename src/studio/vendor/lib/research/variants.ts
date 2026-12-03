// Editable variants (M9, §4.6): an experiment's network opened as an ordinary Model Builder design, changed there, and brought back as a new experiment beside the paper's, with the
// same data and protocol. The paper's experiment stays as it is. A layer Research cannot build is named rather than dropped or replaced.

import { researchGraph } from "./generation/graph";
import { inferShapes } from "./generation/shapeInference";
import { configuredArchitecture, resolveConfig } from "./config/resolve";
import type { ArchitectureSpec, Experiment, GenerationTarget, Operation, ResearchSpec } from "./types";

export interface DesignGraph {
  nodes: { id: string; type: string; x: number; y: number; config: Record<string, string | number> }[];
  connections: { id: string; fromNode: string; fromPort: number; toNode: string; toPort: number }[];
}

const channelAxis = (layout: ArchitectureSpec["layout"], rank: number) => (layout === "NCHW" ? 0 : rank - 1);

/** The experiment's network, with its configured settings, as a design the Model Builder can edit: pictures channels-last as the canvas reads them, and an output node. */
export function designFromExperiment(experiment: Experiment, target: GenerationTarget): { graph: DesignGraph; training: Record<string, unknown> } {
  const { config } = resolveConfig(experiment, target);
  const architecture = configuredArchitecture(experiment, config);
  const base = researchGraph(architecture, config, target, `Variant of ${experiment.title || experiment.id}`);
  const compiled = inferShapes(architecture, target);
  const shape = architecture.layout === "NCHW" ? [architecture.inputShape[1], architecture.inputShape[2], architecture.inputShape[0]] : architecture.inputShape;
  const nodes: DesignGraph["nodes"] = base.nodes.map((node) => (node.type === "input" ? { ...node, config: { shape: shape.join(",") } } : node));
  for (const node of compiled.operations) {
    if (node.operation.kind !== "concat") continue;
    const axis = Number(node.operation.params.axis);
    const rank = node.inputShapes[0].length;
    // The canvas counts from the batch, channels last; -1 is the channels.
    const builderAxis = axis === channelAxis(architecture.layout, rank) ? -1 : architecture.layout === "NCHW" && rank === 3 ? axis : axis + 1;
    nodes.find((n) => n.id === node.operation.id)!.config = { axis: builderAxis };
  }
  const outputId = nodes.some((n) => n.id === "output") ? "dlway_output" : "output";
  const last = nodes.find((n) => n.id === architecture.outputId)!;
  const regression = experiment.task.includes("regression");
  nodes.push({ id: outputId, type: "output", x: last.x + 245, y: last.y, config: { name: "output", targetColumn: "", taskType: regression ? "regression" : "classification", lossFn: regression ? "mse" : "categorical_crossentropy" } });
  const connections = [...base.connections, { id: `${architecture.outputId}-${outputId}-0`, fromNode: architecture.outputId, fromPort: 0, toNode: outputId, toPort: 0 }];
  return { graph: { nodes, connections }, training: base.training };
}

const ANNOTATIONS = new Set(["comment", "group_box"]);
const ACTIVATIONS: Record<string, string> = { relu: "relu", tanh: "tanh", tanh_act: "tanh", sigmoid: "sigmoid", softmax: "softmax" };

function number(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : undefined;
}
const padding = (value: unknown) => (value === "same" || value === "valid" ? value : number(value));
const bool = (value: unknown) => value !== false && value !== "false";
const defined = (params: Record<string, unknown>) => Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined)) as Operation["params"];

/** The design as a Research network, or what stands in the way. `parent` gives the layout, the input's meaning and the output head. */
export function architectureFromDesign(parent: Experiment, graph: DesignGraph, target: GenerationTarget): { architecture: ArchitectureSpec | null; issues: string[] } {
  const issues: string[] = [];
  const nodes = graph.nodes.filter((n) => !ANNOTATIONS.has(n.type));
  const inputs = nodes.filter((n) => n.type === "input");
  const outputs = nodes.filter((n) => n.type === "output");
  if (inputs.length !== 1) issues.push("The design needs exactly one Input.");
  if (outputs.length !== 1) issues.push("The design needs exactly one Output.");
  if (issues.length) return { architecture: null, issues };

  const parts = String(inputs[0].config.shape ?? "").split(",").map((p) => Number(p.trim()));
  if (!parts.every((n) => Number.isInteger(n) && n > 0)) return { architecture: null, issues: ["The Input's shape is not a list of sizes."] };
  const layout = parent.architecture.layout;
  const inputShape = layout === "NCHW" && parts.length === 3 ? [parts[2], parts[0], parts[1]] : parts;

  const incoming = (id: string) => graph.connections.filter((c) => c.toNode === id && nodes.some((n) => n.id === c.fromNode)).sort((a, b) => a.toPort - b.toPort).map((c) => c.fromNode);
  // The layers between the Input and the Output, in an order where each comes after what it reads.
  const wanted = new Set<string>();
  const order: string[] = [];
  const visit = (id: string, path: Set<string>) => {
    if (wanted.has(id)) return;
    if (path.has(id)) {
      issues.push("The design has a loop.");
      return;
    }
    const next = new Set(path).add(id);
    for (const source of incoming(id)) visit(source, next);
    wanted.add(id);
    order.push(id);
  };
  visit(outputs[0].id, new Set());
  const loose = nodes.filter((n) => !wanted.has(n.id) && n.type !== "input");
  if (loose.length) issues.push(`${loose.length} layer(s) are not connected to the Output.`);

  const ids = new Map<string, string>([[inputs[0].id, "input"]]);
  const taken = new Set(["input"]);
  const unique = (wantedId: string) => {
    let id = wantedId.replace(/[^a-zA-Z0-9_]/g, "_").replace(/^[^a-zA-Z]+/, "") || "layer";
    for (let k = 2; taken.has(id); k++) id = `${id.replace(/_\d+$/, "")}_${k}`;
    taken.add(id);
    return id;
  };
  const operations: Operation[] = [];
  const shapes = new Map<string, number>([["input", inputShape.length]]);
  const evidenceOf = (id: string) => parent.architecture.operations.find((op) => op.id === id)?.evidence ?? [];
  for (const nodeId of order) {
    const node = nodes.find((n) => n.id === nodeId)!;
    if (node.type === "input" || node.type === "output") continue;
    const sources = incoming(node.id).map((source) => ids.get(source)).filter((v): v is string => !!v);
    if (!sources.length) {
      issues.push(`The ${node.type} layer has nothing connected into it.`);
      continue;
    }
    const c = node.config;
    let kind: string | null = null;
    let params: Operation["params"] = {};
    let activation: string | undefined;
    let rank = shapes.get(sources[0]) ?? inputShape.length;
    if (node.type === "dense") {
      kind = "dense";
      params = defined({ units: number(c.units), bias: bool(c.use_bias) });
      activation = String(c.activation ?? "linear");
      rank = 1;
    } else if (node.type === "conv2d") {
      kind = "conv2d";
      params = defined({ filters: number(c.out_channels), kernelSize: number(c.kernel_size), stride: number(c.stride) ?? 1, padding: padding(c.padding) ?? "valid", bias: bool(c.use_bias) });
      activation = String(c.activation ?? "linear");
    } else if (node.type === "max_pool2d" || node.type === "avg_pool2d") {
      kind = node.type === "max_pool2d" ? "maxpool2d" : "avgpool2d";
      const size = number(c.kernel_size);
      params = defined({ kernelSize: size, stride: number(c.stride) || size, padding: padding(c.padding) ?? "valid" });
    } else if (node.type === "flatten") {
      kind = "flatten";
      rank = 1;
    } else if (node.type === "global_avg_pool2d") {
      kind = "globalavgpool2d";
      rank = 1;
    } else if (node.type === "dropout") {
      kind = "dropout";
      params = defined({ rate: number(c.p) });
    } else if (node.type === "batch_norm") {
      kind = "batchnorm";
      params = defined({ epsilon: number(c.epsilon), momentum: number(c.momentum), affine: c.affine === undefined ? undefined : bool(c.affine) });
    } else if (node.type === "add") kind = "add";
    else if (node.type === "concatenate") {
      kind = "concat";
      const axis = number(c.axis) ?? -1;
      const channel = channelAxis(layout, rank);
      params = { axis: axis === -1 || axis === rank ? channel : layout === "NCHW" && rank === 3 ? axis : axis - 1 };
    } else if (node.type === "lambda") {
      const match = /^zero-pad channels to (\d+), keep every (\d+) pixel/.exec(String(c.expression ?? ""));
      if (match) {
        kind = "pad_channels";
        params = { channels: Number(match[1]), stride: Number(match[2]) };
      }
    } else if (ACTIVATIONS[node.type]) kind = ACTIVATIONS[node.type];
    if (!kind) {
      issues.push(`Research cannot build a ${node.type} layer: use the layers of the paper's kind (dense, convolution, pooling, normalisation, dropout, activations, add, concatenate).`);
      continue;
    }
    const id = unique(node.id);
    operations.push({ id, kind, inputs: sources, params, evidence: evidenceOf(node.id) });
    shapes.set(id, rank);
    let outputOf = id;
    if (activation && activation !== "linear" && activation !== "none") {
      const act = ACTIVATIONS[activation];
      if (!act) issues.push(`Research cannot build a ${activation} activation.`);
      else {
        outputOf = unique(`${id}_${act}`);
        operations.push({ id: outputOf, kind: act, inputs: [id], params: {}, evidence: [] });
        shapes.set(outputOf, rank);
      }
    }
    ids.set(node.id, outputOf);
  }
  const outputId = ids.get(incoming(outputs[0].id)[0] ?? "") ?? "";
  if (!outputId || outputId === "input") issues.push("Nothing is connected into the Output.");
  if (issues.length) return { architecture: null, issues };
  const architecture: ArchitectureSpec = { inputShape, layout, operations, outputId, output: parent.architecture.output };
  try {
    inferShapes(architecture, target);
  } catch (error) {
    return { architecture: null, issues: [error instanceof Error ? error.message : "The shapes do not fit."] };
  }
  return { architecture, issues: [] };
}

const settingsOf = (op: Operation) => JSON.stringify(Object.keys(op.params).sort().map((key) => [key, op.params[key]]));

/** What was changed, in a few words: layers added and taken away, and settings changed. */
export function describeChange(before: ArchitectureSpec, after: ArchitectureSpec): string {
  const old = new Map(before.operations.map((op) => [op.id, op]));
  const added = after.operations.filter((op) => !old.has(op.id)).map((op) => `+ ${op.kind}${op.kind === "dropout" ? ` ${op.params.rate}` : ""}`);
  const removed = before.operations.filter((op) => !after.operations.some((n) => n.id === op.id)).map((op) => `− ${op.kind}`);
  const changed: string[] = [];
  for (const op of after.operations) {
    const was = old.get(op.id);
    if (!was || settingsOf(was) === settingsOf(op)) continue;
    for (const key of Object.keys(op.params)) if (was.params[key] !== undefined && String(was.params[key]) !== String(op.params[key])) changed.push(`${op.id} ${key} ${was.params[key]} → ${op.params[key]}`);
  }
  const all = [...added, ...removed, ...changed];
  if (!all.length) return before.operations.length === after.operations.length ? "no change to the layers" : "rewired";
  return all.length > 4 ? `${all.slice(0, 4).join(", ")} and ${all.length - 4} more` : all.join(", ");
}

/** The specification with the variant added: the parent's data, protocol and training settings, and the new network. The paper's experiment is not changed. */
export function addVariant(spec: ResearchSpec, parentId: string, architecture: ArchitectureSpec, target: GenerationTarget): { spec: ResearchSpec; experiment: Experiment } {
  const parent = spec.experiments.find((e) => e.id === parentId);
  if (!parent) throw new Error("The experiment this is a variant of is gone.");
  const root = parent.variantOf ?? parent.id;
  let k = 1;
  while (spec.experiments.some((e) => e.id === `${root}_v${k}`)) k++;
  if (spec.experiments.length >= 20) throw new Error("A specification holds at most 20 experiments.");
  const { config } = resolveConfig(parent, target);
  // Compared with the network as configured: a changed setting is a change too.
  const title = `Variant: ${describeChange(configuredArchitecture(parent, config), architecture)}`.slice(0, 300);
  // Training, data and evaluation settings are the parent's; the network's are read from the design, keeping the paper's evidence where a value is unchanged.
  const parameters = Object.fromEntries(Object.entries(parent.parameters).filter(([path]) => !path.startsWith("model.")));
  for (const op of architecture.operations) {
    for (const [key, value] of Object.entries(op.params)) {
      const was = parent.parameters[`model.${op.id}.${key}`];
      if (was && String(was.effectiveValue) === String(value)) parameters[`model.${op.id}.${key}`] = was;
    }
  }
  const draft: Experiment = { ...parent, id: `${root}_v${k}`, title, variantOf: root, architecture, parameters };
  const experiment: Experiment = { ...draft, parameters: resolveConfig(draft, target).provenance };
  return { spec: { ...spec, experiments: [...spec.experiments, experiment] }, experiment };
}
