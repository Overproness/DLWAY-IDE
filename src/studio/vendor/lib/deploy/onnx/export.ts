// A TensorFlow.js model as an ONNX file: the model's layers are read from its topology, each is written by its converter (layers.ts), and the weights go into the file as constants. What
// comes out is a model that takes the same input the TF.js one does and gives the same outputs; whether it does is checked by running both (parity.ts), and an export that cannot be
// written (a layer the exporter does not know) is not a failure of the model: it is a list of what is not known, and the TF.js targets are unaffected.

import { Graph, type Tensor } from "./graph";
import { CONVERTERS, Unsupported, type LayerSpec } from "./layers";
import { modelBytes, type ElementType } from "./proto";
import { readWeights, weightsByLayer, type Weight, type WeightSpec } from "./weights";

export const EXPORTER_VERSION = "1";

/** What goes in or comes out of the exported model. */
export interface OnnxPort {
  name: string;
  type: ElementType;
  /** The shape in the Keras model: null is a size left open (the batch). */
  shape: (number | null)[];
}

export interface UnsupportedLayer {
  layer: string;
  className: string;
  reason: string;
}

export type OnnxExport =
  | {
      ok: true;
      bytes: Uint8Array;
      inputs: OnnxPort[];
      outputs: OnnxPort[];
      /** How many layers of the model were written. */
      layers: number;
    }
  | { ok: false; unsupported: UnsupportedLayer[] };

interface InboundRef {
  layer: string;
  node: number;
  tensor: number;
}

/** A model's topology, whichever way TensorFlow.js wrote it. */
interface Topology {
  className: string;
  name: string;
  layers: { spec: LayerSpec; inbound: InboundRef[][] }[];
  inputs: InboundRef[];
  outputs: InboundRef[];
}

// The topology is JSON of any shape; what is read from it is checked where it is read.
/* eslint-disable @typescript-eslint/no-explicit-any */

function asRef(entry: any): InboundRef {
  return { layer: String(entry[0]), node: Number(entry[1] ?? 0), tensor: Number(entry[2] ?? 0) };
}

export function readTopology(topology: any): Topology {
  const className = String(topology?.class_name ?? "");
  const config = topology?.config;
  const layers: any[] = Array.isArray(config) ? config : (config?.layers ?? []);
  const toSpec = (l: any): LayerSpec => ({ name: String(l?.config?.name ?? l?.name ?? "layer"), className: String(l?.class_name ?? ""), config: l?.config ?? {} });
  if (className === "Sequential") {
    return { className, name: String(config?.name ?? "model"), layers: layers.map((l) => ({ spec: toSpec(l), inbound: [] })), inputs: [], outputs: [] };
  }
  if (className === "Model" || className === "Functional") {
    return {
      className,
      name: String(config?.name ?? "model"),
      layers: layers.map((l) => ({ spec: toSpec(l), inbound: (l.inbound_nodes ?? []).map((node: any[]) => node.map(asRef)) })),
      inputs: (config?.input_layers ?? []).map(asRef),
      outputs: (config?.output_layers ?? []).map(asRef),
    };
  }
  throw new Error(`The model is a ${className || "something"}, which the exporter cannot read.`);
}

/** The layers of a model the exporter has no converter for, by name, without needing the weights. A layer it can write but not with these settings is found by trying (`exportOnnx`). */
export function unsupportedLayers(topology: unknown): UnsupportedLayer[] {
  const out: UnsupportedLayer[] = [];
  const known = (c: string) => c === "InputLayer" || c in CONVERTERS;
  for (const { spec } of readTopology(topology).layers) {
    if (!known(spec.className)) out.push({ layer: spec.name, className: spec.className, reason: `the exporter does not know how to write a ${spec.className} layer` });
  }
  return out;
}

const dtypeOf = (spec: LayerSpec): ElementType => (spec.className === "Embedding" ? "int32" : "float");

function inputShapeOf(spec: LayerSpec): (number | null)[] | null {
  const c = spec.config;
  if (Array.isArray(c.batch_input_shape)) return c.batch_input_shape.map((d: number | null) => (d === null || d === undefined ? null : Number(d)));
  if (Array.isArray(c.input_shape)) return [null, ...c.input_shape.map(Number)];
  if (typeof c.input_dim === "number") return [null, c.input_dim];
  return null;
}

export interface ExportInput {
  name: string;
  topology: unknown;
  weightSpecs: WeightSpec[];
  weightData: Uint8Array;
}

/** Writes the model as ONNX, or says which layers it could not write. Never throws for a model: a problem with the model is an answer. */
export function exportOnnx(model: ExportInput): OnnxExport {
  let topology: Topology;
  let weights: Weight[];
  try {
    topology = readTopology(model.topology);
    weights = readWeights(model.weightSpecs, model.weightData);
  } catch (error) {
    return { ok: false, unsupported: [{ layer: model.name, className: "model", reason: error instanceof Error ? error.message : String(error) }] };
  }
  const groups = weightsByLayer(weights);
  const g = new Graph();
  const unsupported: UnsupportedLayer[] = [];
  const known = (c: string) => c === "InputLayer" || c in CONVERTERS;
  for (const { spec } of topology.layers) if (!known(spec.className)) unsupported.push({ layer: spec.name, className: spec.className, reason: `the exporter does not know how to write a ${spec.className} layer` });
  if (unsupported.length > 0) return { ok: false, unsupported };

  const produced = new Map<string, Tensor>();
  const key = (r: InboundRef) => `${r.layer}:${r.node}:${r.tensor}`;
  const inputs: OnnxPort[] = [];
  let converted = 0;

  const run = (spec: LayerSpec, tensors: Tensor[]): Tensor[] => {
    const convert = CONVERTERS[spec.className];
    const out = convert({ g, layer: spec, weights: groups.get(spec.name) ?? new Map(), groups }, tensors);
    converted += 1;
    return out;
  };

  const addInput = (spec: LayerSpec, shape: (number | null)[], type: ElementType, name: string): Tensor => {
    const tensor: Tensor = { name, shape, type };
    inputs.push({ name, type, shape });
    return tensor;
  };

  try {
    let outputTensors: Tensor[];
    if (topology.className === "Sequential") {
      const first = topology.layers[0]?.spec;
      const shape = first ? inputShapeOf(first) : null;
      if (!first || !shape) throw new Unsupported(first?.name ?? model.name, first?.className ?? "model", "the model does not say what shape of input it takes");
      let current = addInput(first, shape, dtypeOf(first), "input");
      for (const { spec } of topology.layers) {
        if (spec.className === "InputLayer") continue;
        current = run(spec, [current])[0];
      }
      outputTensors = [current];
    } else {
      // A graph of layers: each layer is written once its inputs have been, in as many passes as that takes.
      const pending = topology.layers.map((l) => ({ ...l, done: new Set<number>() }));
      for (const input of topology.inputs) {
        const layer = topology.layers.find((l) => l.spec.name === input.layer);
        if (!layer) throw new Unsupported(input.layer, "InputLayer", "an input of the model is not among its layers");
        const shape = inputShapeOf(layer.spec);
        if (!shape) throw new Unsupported(layer.spec.name, layer.spec.className, "the input does not say what shape it takes");
        // The next layer that reads this input is what decides its type: an embedding reads integers.
        const reader = topology.layers.find((l) => l.inbound.some((node) => node.some((r) => r.layer === layer.spec.name)));
        const tensor = addInput(layer.spec, shape, reader ? dtypeOf(reader.spec) : "float", topology.inputs.length === 1 ? "input" : `input_${inputs.length}`);
        produced.set(key({ layer: layer.spec.name, node: input.node, tensor: input.tensor }), tensor);
      }
      for (let pass = 0; pass <= pending.length; pass++) {
        let progressed = false;
        for (const layer of pending) {
          if (layer.spec.className === "InputLayer") continue;
          layer.inbound.forEach((node, index) => {
            if (layer.done.has(index) || !node.every((r) => produced.has(key(r)))) return;
            const outs = run(layer.spec, node.map((r) => produced.get(key(r)) as Tensor));
            outs.forEach((t, i) => produced.set(key({ layer: layer.spec.name, node: index, tensor: i }), t));
            layer.done.add(index);
            progressed = true;
          });
        }
        if (!progressed) break;
      }
      const missing = topology.layers.filter((l) => l.spec.className !== "InputLayer" && l.inbound.some((_, i) => !pendingDone(pending, l.spec.name, i)));
      if (missing.length > 0) throw new Unsupported(missing[0].spec.name, missing[0].spec.className, "the layers it reads from could not be written first, so the graph of layers could not be put in order");
      outputTensors = topology.outputs.map((r) => {
        const t = produced.get(key(r));
        if (!t) throw new Unsupported(r.layer, "model", "an output of the model was not produced");
        return t;
      });
    }

    const outputs: OnnxPort[] = [];
    // The outputs get names of their own, through an Identity, so that they do not change when a layer's own name does.
    const outputNames = outputTensors.map((t, i) => {
      const name = g.fresh(outputTensors.length === 1 ? "output" : `output_${i}`);
      g.nodes.push({ op: "Identity", name: g.fresh(`${name}_identity`), inputs: [t.name], outputs: [name] });
      outputs.push({ name, type: "float", shape: t.shape });
      return name;
    });
    void outputNames;
    const bytes = modelBytes(
      {
        name: model.name,
        nodes: g.nodes,
        initializers: g.initializers,
        inputs: inputs.map((p) => ({ name: p.name, type: p.type, shape: p.shape.map((d, i) => (d === null ? (i === 0 ? "batch" : `d${i}`) : d)) })),
        outputs: outputs.map((p) => ({ name: p.name, type: p.type })),
      },
      { producer: "DLWAY", producerVersion: EXPORTER_VERSION, doc: `${model.name}, exported from a TensorFlow.js model by DLWAY` },
    );
    return { ok: true, bytes, inputs, outputs, layers: converted };
  } catch (error) {
    if (error instanceof Unsupported) return { ok: false, unsupported: [{ layer: error.layer, className: error.className, reason: error.reason }] };
    return { ok: false, unsupported: [{ layer: model.name, className: "model", reason: error instanceof Error ? error.message : String(error) }] };
  }
}

function pendingDone(pending: { spec: LayerSpec; done: Set<number> }[], name: string, index: number): boolean {
  return pending.find((p) => p.spec.name === name)?.done.has(index) ?? false;
}
