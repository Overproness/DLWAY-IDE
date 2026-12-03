// Reading an ONNX file that was made somewhere else, as far as deploying it needs: what goes in and out (names, types, shapes), how many numbers it holds, and which operator makes each
// output (a Softmax or a Sigmoid says that the scores are already probabilities). The protocol buffer is read by hand for the same reason it is written by hand (proto.ts): only a few
// fields of it matter here, and the library that would read the rest is a large dependency. The field numbers are those of onnx.proto.

/** The element types an input or output can have that this can feed or read; anything else is "other". */
export type OnnxElement = "float" | "int32" | "int64" | "other";

const ELEMENT_NAMES: Record<number, string> = { 1: "float32", 2: "uint8", 3: "int8", 4: "uint16", 5: "int16", 6: "int32", 7: "int64", 8: "string", 9: "bool", 10: "float16", 11: "float64", 12: "uint32", 13: "uint64", 16: "bfloat16" };

export interface OnnxIo {
  name: string;
  /** What ONNX calls the type of its numbers: "float32", "int64", "float16"… */
  typeName: string;
  type: OnnxElement;
  /** A number for a fixed size, a name for a size that is set by what is given (a batch of any size), or null when it says nothing. */
  shape: (number | string | null)[];
}

export interface OnnxFileInfo {
  irVersion: number;
  /** The opset of the default domain. */
  opset: number;
  producer: string;
  /** The graph's inputs that are not weights. */
  inputs: OnnxIo[];
  outputs: OnnxIo[];
  /** How many numbers the model holds (the sizes of its weights, added up). */
  parameters: number;
  nodes: number;
  /** The operator that produces each output, by the output's name. */
  outputOps: Record<string, string>;
  /** Whether the weights are in files beside this one, which a single file cannot carry. */
  externalData: boolean;
}

/** A reader over a protocol buffer: fields come one at a time, as their number, their kind and their value. */
class Reader {
  private at = 0;
  constructor(
    private readonly bytes: Uint8Array,
    private readonly end = bytes.length,
  ) {}

  get done(): boolean {
    return this.at >= this.end;
  }

  varint(): number {
    let result = 0;
    let scale = 1;
    for (;;) {
      if (this.at >= this.end) throw new Error("The file ends in the middle of a number.");
      const byte = this.bytes[this.at++];
      // Past 2^53 a number loses its low bits; sizes and ids never come near it, and a negative 64-bit number (a size that is open: -1) is read as a huge one the caller discards.
      result += (byte & 0x7f) * scale;
      if (!(byte & 0x80)) return result;
      scale *= 128;
      if (scale > 2 ** 70) throw new Error("A number in the file is too long.");
    }
  }

  /** Reads the next field's number and wire type. */
  tag(): { field: number; wire: number } {
    const value = this.varint();
    return { field: Math.floor(value / 8), wire: value % 8 };
  }

  bytesField(): Uint8Array {
    const length = this.varint();
    if (this.at + length > this.end) throw new Error("A part of the file is shorter than it says.");
    const out = this.bytes.subarray(this.at, this.at + length);
    this.at += length;
    return out;
  }

  /** Steps over a field whose content is of no interest. */
  skip(wire: number): void {
    if (wire === 0) this.varint();
    else if (wire === 1) this.at += 8;
    else if (wire === 2) {
      const length = this.varint();
      this.at += length;
    }
    else if (wire === 5) this.at += 4;
    else throw new Error(`The file holds a field of a kind (${wire}) that this reader does not know.`);
  }
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
/** The signed value of a varint that was written as 64 bits of two's complement (-1 is 2^64 - 1 there). */
const signed = (n: number) => (n >= 2 ** 63 ? -1 : n);

function readDimension(bytes: Uint8Array): number | string | null {
  const reader = new Reader(bytes);
  let out: number | string | null = null;
  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1 && wire === 0) {
      const value = signed(reader.varint());
      out = value >= 0 ? value : null;
    } else if (field === 2 && wire === 2) out = text(reader.bytesField());
    else reader.skip(wire);
  }
  return out;
}

function readShape(bytes: Uint8Array): (number | string | null)[] {
  const reader = new Reader(bytes);
  const dims: (number | string | null)[] = [];
  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1 && wire === 2) dims.push(readDimension(reader.bytesField()));
    else reader.skip(wire);
  }
  return dims;
}

function readTensorType(bytes: Uint8Array): { elem: number; shape: (number | string | null)[] } {
  const reader = new Reader(bytes);
  let elem = 0;
  let shape: (number | string | null)[] = [];
  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1 && wire === 0) elem = reader.varint();
    else if (field === 2 && wire === 2) shape = readShape(reader.bytesField());
    else reader.skip(wire);
  }
  return { elem, shape };
}

function readValueInfo(bytes: Uint8Array): OnnxIo & { tensor: boolean } {
  const reader = new Reader(bytes);
  let name = "";
  let elem = 0;
  let shape: (number | string | null)[] = [];
  let tensor = false;
  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1 && wire === 2) name = text(reader.bytesField());
    else if (field === 2 && wire === 2) {
      // TypeProto: tensor_type is field 1; sequences and maps (fields 4 and 5) are not tensors.
      const type = new Reader(reader.bytesField());
      while (!type.done) {
        const inner = type.tag();
        if (inner.field === 1 && inner.wire === 2) {
          ({ elem, shape } = readTensorType(type.bytesField()));
          tensor = true;
        } else type.skip(inner.wire);
      }
    } else reader.skip(wire);
  }
  const typeName = tensor ? (ELEMENT_NAMES[elem] ?? `type ${elem}`) : "not a tensor";
  return { name, typeName, type: typeName === "float32" ? "float" : typeName === "int32" ? "int32" : typeName === "int64" ? "int64" : "other", shape, tensor };
}

function readInitializer(bytes: Uint8Array): { name: string; count: number; external: boolean } {
  const reader = new Reader(bytes);
  let name = "";
  let count = 1;
  let dims = 0;
  let external = false;
  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1 && wire === 0) {
      count *= Math.max(1, reader.varint());
      dims += 1;
    } else if (field === 1 && wire === 2) {
      // The dimensions, packed.
      const packed = new Reader(reader.bytesField());
      while (!packed.done) {
        count *= Math.max(1, packed.varint());
        dims += 1;
      }
    } else if (field === 8 && wire === 2) name = text(reader.bytesField());
    else if (field === 13 && wire === 2) {
      // external_data: where the weights are kept, when it is another file.
      external = true;
      reader.bytesField();
    } else if (field === 14 && wire === 0) external = reader.varint() === 1;
    else reader.skip(wire);
  }
  return { name, count: dims === 0 ? 1 : count, external };
}

function readNode(bytes: Uint8Array): { op: string; inputs: string[]; outputs: string[] } {
  const reader = new Reader(bytes);
  let op = "";
  const inputs: string[] = [];
  const outputs: string[] = [];
  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 4 && wire === 2) op = text(reader.bytesField());
    else if (field === 1 && wire === 2) inputs.push(text(reader.bytesField()));
    else if (field === 2 && wire === 2) outputs.push(text(reader.bytesField()));
    else reader.skip(wire);
  }
  return { op, inputs, outputs };
}

/** Operators that pass their input on unchanged in what matters here (the values), so the operator before them is the one that says what the numbers are. */
const PASS_THROUGH = new Set(["Identity", "Flatten", "Reshape", "Squeeze", "Unsqueeze", "Cast", "Dropout"]);

/** What an ONNX file takes, gives and holds. Throws, with a reason a person can read, for bytes that are not an ONNX model. */
export function readOnnxFile(bytes: Uint8Array): OnnxFileInfo {
  let irVersion = 0;
  let producer = "";
  let opset = 0;
  let graph: Uint8Array | null = null;
  try {
    const model = new Reader(bytes);
    while (!model.done) {
      const { field, wire } = model.tag();
      if (field === 1 && wire === 0) irVersion = model.varint();
      else if (field === 2 && wire === 2) producer = text(model.bytesField());
      else if (field === 7 && wire === 2) graph = model.bytesField();
      else if (field === 8 && wire === 2) {
        // OperatorSetIdProto: domain (1), version (2). The default domain is the empty one.
        const entry = new Reader(model.bytesField());
        let domain = "";
        let version = 0;
        while (!entry.done) {
          const inner = entry.tag();
          if (inner.field === 1 && inner.wire === 2) domain = text(entry.bytesField());
          else if (inner.field === 2 && inner.wire === 0) version = entry.varint();
          else entry.skip(inner.wire);
        }
        if (domain === "" || domain === "ai.onnx") opset = Math.max(opset, version);
      } else model.skip(wire);
    }
    if (!graph) throw new Error("it has no graph");
    const reader = new Reader(graph);
    const inputs: (OnnxIo & { tensor: boolean })[] = [];
    const outputs: (OnnxIo & { tensor: boolean })[] = [];
    const initializers = new Map<string, number>();
    const producers = new Map<string, { op: string; inputs: string[] }>();
    let nodes = 0;
    let externalData = false;
    while (!reader.done) {
      const { field, wire } = reader.tag();
      if (field === 11 && wire === 2) inputs.push(readValueInfo(reader.bytesField()));
      else if (field === 12 && wire === 2) outputs.push(readValueInfo(reader.bytesField()));
      else if (field === 5 && wire === 2) {
        const init = readInitializer(reader.bytesField());
        initializers.set(init.name, init.count);
        externalData ||= init.external;
      } else if (field === 1 && wire === 2) {
        const node = readNode(reader.bytesField());
        nodes += 1;
        for (const out of node.outputs) producers.set(out, { op: node.op, inputs: node.inputs });
      } else reader.skip(wire);
    }
    if (inputs.length + outputs.length === 0 && nodes === 0) throw new Error("its graph is empty");
    // Older files list the weights among the inputs too.
    const real = inputs.filter((i) => !initializers.has(i.name));
    const strip = ({ tensor, ...io }: OnnxIo & { tensor: boolean }): OnnxIo => (void tensor, io);
    return {
      irVersion,
      opset,
      producer,
      inputs: real.map(strip),
      outputs: outputs.map(strip),
      parameters: [...initializers.values()].reduce((a, b) => a + b, 0),
      nodes,
      outputOps: Object.fromEntries(
        outputs.map((o) => {
          // The operator that makes the numbers, looking back through the ones that only carry them along.
          let at = producers.get(o.name);
          for (let hops = 0; at && PASS_THROUGH.has(at.op) && hops < 8; hops++) at = producers.get(at.inputs[0]) ?? at;
          return [o.name, at?.op ?? ""];
        }),
      ),
      externalData,
    };
  } catch (error) {
    throw new Error(`This is not an ONNX model: ${error instanceof Error ? error.message : String(error)}.`);
  }
}
