// Writing an ONNX model: the few messages of ONNX's protocol buffer format an exporter needs (a model, its graph, nodes with attributes, tensors that hold weights, and the
// description of what goes in and out), and the bytes they come to. Written by hand because nothing else is needed from the format and the library that would do it is a
// large dependency for a file this small. Held to the real runtime: an exported model is loaded and run by ONNX Runtime in __tests__/deploy/onnxExport.test.ts.
//
// The field numbers are those of onnx.proto (https://github.com/onnx/onnx/blob/main/onnx/onnx.proto3).

/** ONNX's tensor element types, by the number the format gives each. */
export const TENSOR_TYPE = { float: 1, uint8: 2, int8: 3, uint16: 4, int16: 5, int32: 6, int64: 7, bool: 9, float16: 10 } as const;
export type ElementType = keyof typeof TENSOR_TYPE;

/** The opset the exporter writes and the version of the format (IR) that goes with it: opset 17 is IR 8. */
export const OPSET_VERSION = 17;
export const IR_VERSION = 8;

class Writer {
  private chunks: number[] = [];

  /** A base-128 variable-length integer: seven bits at a time, the high bit saying more follows. Handles the 64-bit range through BigInt. */
  private varint(value: number | bigint): void {
    if (typeof value === "number" && value >= 0 && value <= 0x7fffffff) {
      // The common case, in plain numbers.
      let n = value;
      while (n > 0x7f) {
        this.chunks.push((n & 0x7f) | 0x80);
        n = Math.floor(n / 128);
      }
      this.chunks.push(n);
      return;
    }
    // A negative number is written as 64 bits of two's complement, ten bytes, which is why it goes through BigInt.
    let n = BigInt.asUintN(64, BigInt(value));
    const low = BigInt(0x7f);
    const seven = BigInt(7);
    while (n > low) {
      this.chunks.push(Number(n & low) | 0x80);
      n >>= seven;
    }
    this.chunks.push(Number(n));
  }

  private tag(field: number, wire: 0 | 1 | 2 | 5): void {
    this.varint((field << 3) | wire);
  }

  int(field: number, value: number | bigint): this {
    this.tag(field, 0);
    this.varint(value);
    return this;
  }

  float(field: number, value: number): this {
    this.tag(field, 5);
    const bytes = new Uint8Array(new Float32Array([value]).buffer);
    for (const byte of bytes) this.chunks.push(byte);
    return this;
  }

  /** The tag and the length that start a field of bytes. */
  header(field: number, length: number): this {
    this.tag(field, 2);
    this.varint(length);
    return this;
  }

  bytes(field: number, value: Uint8Array): this {
    this.header(field, value.length);
    // A push of a spread value is limited by the stack, which a weight file passes.
    for (let i = 0; i < value.length; i++) this.chunks.push(value[i]);
    return this;
  }

  string(field: number, value: string): this {
    return this.bytes(field, new TextEncoder().encode(value));
  }

  message(field: number, value: Writer): this {
    return this.bytes(field, value.finish());
  }

  /** A list of integers, packed into one field (the form proto3 writes a repeated number in). */
  packedInts(field: number, values: (number | bigint)[]): this {
    const inner = new Writer();
    for (const v of values) inner.varint(v);
    return this.bytes(field, inner.finish());
  }

  packedFloats(field: number, values: number[]): this {
    return this.bytes(field, new Uint8Array(new Float32Array(values).buffer));
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.chunks);
  }
}

// A growing array of numbers is a slow way to hold a weight file of megabytes: the large writer below keeps byte chunks instead.
class BigWriter {
  private parts: Uint8Array[] = [];
  private head = new Writer();

  private flush(): void {
    const bytes = this.head.finish();
    if (bytes.length > 0) this.parts.push(bytes);
    this.head = new Writer();
  }

  with(write: (w: Writer) => void): this {
    write(this.head);
    return this;
  }

  /** A length-delimited field whose body is already bytes, which is not copied through the small writer. */
  raw(field: number, body: Uint8Array): this {
    this.flush();
    this.parts.push(new Writer().header(field, body.length).finish(), body);
    return this;
  }

  finish(): Uint8Array {
    this.flush();
    const total = this.parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
}

export interface TensorData {
  name: string;
  type: ElementType;
  dims: number[];
  /** The values, as the numbers they are; written in the type's own bytes. */
  values: ArrayLike<number> | ArrayLike<bigint>;
}

function rawBytes(type: ElementType, values: ArrayLike<number> | ArrayLike<bigint>): Uint8Array {
  switch (type) {
    case "float":
      return new Uint8Array(Float32Array.from(values as ArrayLike<number>).buffer);
    case "int32":
      return new Uint8Array(Int32Array.from(values as ArrayLike<number>).buffer);
    case "int64":
      return new Uint8Array(BigInt64Array.from(Array.from(values as ArrayLike<number | bigint>, (v) => BigInt(v))).buffer);
    case "uint8":
    case "bool":
      return Uint8Array.from(values as ArrayLike<number>);
    case "int8":
      return new Uint8Array(Int8Array.from(values as ArrayLike<number>).buffer);
    case "float16":
    case "uint16":
      return new Uint8Array(Uint16Array.from(values as ArrayLike<number>).buffer);
    case "int16":
      return new Uint8Array(Int16Array.from(values as ArrayLike<number>).buffer);
  }
}

/** A TensorProto: the weights and constants of a graph. The bytes are little-endian, as the format asks. */
export function tensorProto(tensor: TensorData): Uint8Array {
  const bytes = rawBytes(tensor.type, tensor.values);
  return new BigWriter()
    .with((w) => {
      for (const dim of tensor.dims) w.int(1, dim);
      w.int(2, TENSOR_TYPE[tensor.type]);
      w.string(8, tensor.name);
    })
    .raw(9, bytes)
    .finish();
}

export type AttributeValue = { kind: "int"; value: number } | { kind: "float"; value: number } | { kind: "string"; value: string } | { kind: "ints"; value: number[] } | { kind: "floats"; value: number[] } | { kind: "strings"; value: string[] } | { kind: "tensor"; value: TensorData };

export const attr = {
  int: (value: number): AttributeValue => ({ kind: "int", value }),
  float: (value: number): AttributeValue => ({ kind: "float", value }),
  string: (value: string): AttributeValue => ({ kind: "string", value }),
  ints: (value: number[]): AttributeValue => ({ kind: "ints", value }),
  floats: (value: number[]): AttributeValue => ({ kind: "floats", value }),
  strings: (value: string[]): AttributeValue => ({ kind: "strings", value }),
  tensor: (value: TensorData): AttributeValue => ({ kind: "tensor", value }),
};

function attributeProto(name: string, value: AttributeValue): Uint8Array {
  const w = new Writer().string(1, name);
  switch (value.kind) {
    case "float":
      w.float(2, value.value).int(20, 1);
      break;
    case "int":
      w.int(3, value.value).int(20, 2);
      break;
    case "string":
      w.string(4, value.value).int(20, 3);
      break;
    case "tensor":
      w.bytes(5, tensorProto(value.value)).int(20, 4);
      break;
    case "floats":
      for (const v of value.value) w.float(7, v);
      w.int(20, 6);
      break;
    case "ints":
      for (const v of value.value) w.int(8, v);
      w.int(20, 7);
      break;
    case "strings":
      for (const v of value.value) w.string(9, v);
      w.int(20, 8);
      break;
  }
  return w.finish();
}

export interface NodeData {
  op: string;
  name: string;
  inputs: string[];
  outputs: string[];
  attributes?: Record<string, AttributeValue>;
}

function nodeProto(node: NodeData): Uint8Array {
  const w = new Writer();
  for (const input of node.inputs) w.string(1, input);
  for (const output of node.outputs) w.string(2, output);
  w.string(3, node.name).string(4, node.op);
  for (const [name, value] of Object.entries(node.attributes ?? {})) w.bytes(5, attributeProto(name, value));
  return w.finish();
}

export interface ValueInfo {
  name: string;
  type: ElementType;
  /** A number is a fixed size; a string is a size that may change (the batch). Absent: not said. */
  shape?: (number | string)[];
}

function valueInfoProto(info: ValueInfo): Uint8Array {
  const tensorType = new Writer().int(1, TENSOR_TYPE[info.type]);
  if (info.shape) {
    const shape = new Writer();
    for (const dim of info.shape) shape.message(1, typeof dim === "number" ? new Writer().int(1, dim) : new Writer().string(2, dim));
    tensorType.message(2, shape);
  }
  return new Writer().string(1, info.name).message(2, new Writer().message(1, tensorType)).finish();
}

export interface GraphData {
  name: string;
  nodes: NodeData[];
  initializers: TensorData[];
  inputs: ValueInfo[];
  outputs: ValueInfo[];
}

/** The bytes of an ONNX model file. */
export function modelBytes(graph: GraphData, options: { producer: string; producerVersion: string; doc?: string }): Uint8Array {
  const g = new BigWriter();
  g.with((w) => {
    for (const node of graph.nodes) w.bytes(1, nodeProto(node));
    w.string(2, graph.name);
  });
  for (const tensor of graph.initializers) g.raw(5, tensorProto(tensor));
  g.with((w) => {
    for (const input of graph.inputs) w.bytes(11, valueInfoProto(input));
    for (const output of graph.outputs) w.bytes(12, valueInfoProto(output));
  });
  const m = new BigWriter();
  m.with((w) => {
    w.int(1, IR_VERSION);
    w.string(2, options.producer).string(3, options.producerVersion);
    if (options.doc) w.string(6, options.doc);
  });
  m.raw(7, g.finish());
  m.with((w) => w.message(8, new Writer().string(1, "").int(2, OPSET_VERSION)));
  return m.finish();
}
