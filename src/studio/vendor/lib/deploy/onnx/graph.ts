// The graph being written: nodes, the weights and constants they read, and the names that keep every tensor and node apart. The layers' converters (layers.ts) only say what
// they need ("a transpose of this, a matrix product of that"); this holds the bookkeeping.

import { attr, type AttributeValue, type ElementType, type NodeData, type TensorData } from "./proto";

/** A tensor in the graph, with the shape it has in the Keras model (a null is a size the model leaves open, as the batch is). */
export interface Tensor {
  name: string;
  shape: (number | null)[];
  type: ElementType;
}

export class Graph {
  readonly nodes: NodeData[] = [];
  readonly initializers: TensorData[] = [];
  private used = new Set<string>();
  private constants = new Map<string, string>();

  /** A name nothing else has, made from `base`. */
  fresh(base: string): string {
    const clean = base.replace(/[^A-Za-z0-9_./-]+/g, "_") || "t";
    let name = clean;
    for (let i = 1; this.used.has(name); i++) name = `${clean}_${i}`;
    this.used.add(name);
    return name;
  }

  /** Adds a node and returns the names of its outputs. */
  node(op: string, inputs: string[], attributes: Record<string, AttributeValue> = {}, hint = op.toLowerCase(), outputCount = 1): string[] {
    const name = this.fresh(`${hint}_node`);
    const outputs = Array.from({ length: outputCount }, (_, i) => this.fresh(outputCount === 1 ? hint : `${hint}_${i}`));
    this.nodes.push({ op, name, inputs, outputs, attributes });
    return outputs;
  }

  /** A node with one output. */
  one(op: string, inputs: string[], attributes: Record<string, AttributeValue> = {}, hint = op.toLowerCase()): string {
    return this.node(op, inputs, attributes, hint)[0];
  }

  /** A weight or constant the graph reads. The same `key` gives back the one made before, so a layer used twice shares its weights. */
  constant(values: ArrayLike<number>, dims: number[], type: ElementType = "float", hint = "const", key?: string): string {
    if (key !== undefined && this.constants.has(key)) return this.constants.get(key)!;
    const name = this.fresh(hint);
    this.initializers.push({ name, type, dims, values });
    if (key !== undefined) this.constants.set(key, name);
    return name;
  }

  /** A one-dimensional list of integers (a shape, axes, repeats). */
  ints(values: number[], hint = "ints"): string {
    return this.constant(values, [values.length], "int64", hint);
  }

  scalar(value: number, type: ElementType = "float", hint = "scalar"): string {
    return this.constant([value], [], type, hint);
  }

  reshape(x: string, shape: number[], hint = "reshape"): string {
    return this.one("Reshape", [x, this.ints(shape, `${hint}_shape`)], {}, hint);
  }

  transpose(x: string, perm: number[], hint = "transpose"): string {
    return this.one("Transpose", [x], { perm: attr.ints(perm) }, hint);
  }

  squeeze(x: string, axes: number[], hint = "squeeze"): string {
    return this.one("Squeeze", [x, this.ints(axes, `${hint}_axes`)], {}, hint);
  }

  unsqueeze(x: string, axes: number[], hint = "unsqueeze"): string {
    return this.one("Unsqueeze", [x, this.ints(axes, `${hint}_axes`)], {}, hint);
  }
}
