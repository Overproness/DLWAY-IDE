import type { DataHubCell } from "../types";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
}

interface RawField {
  field: number;
  wireType: number;
  bytes?: Uint8Array;
  varint?: bigint;
}

// Minimal protobuf wire-format walker — decodes tags/varints/length-delimited
// fields generically without a .proto schema. The actual field NUMBERS used
// below (ir_version=1, producer_name=2, ..., graph=7, opset_import=8;
// GraphProto.node=1/name=2/input=11/output=12; ValueInfoProto.name=1;
// OperatorSetIdProto.domain=1/version=2) come from onnx/onnx.proto and are
// stable across ONNX IR versions.
function readVarint(bytes: Uint8Array, offset: number): { value: bigint; next: number } {
  let result = BigInt(0);
  let shift = BigInt(0);
  let i = offset;
  for (;;) {
    if (i >= bytes.length) throw new Error("Truncated protobuf varint.");
    const byte = bytes[i++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += BigInt(7);
  }
  return { value: result, next: i };
}

function* iterFields(bytes: Uint8Array): Generator<RawField> {
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.next;
    const fieldNumber = Number(tag.value >> BigInt(3));
    const wireType = Number(tag.value & BigInt(7));

    if (wireType === 0) {
      const v = readVarint(bytes, offset);
      offset = v.next;
      yield { field: fieldNumber, wireType, varint: v.value };
    } else if (wireType === 2) {
      const len = readVarint(bytes, offset);
      offset = len.next;
      const end = offset + Number(len.value);
      if (end > bytes.length) throw new Error("Truncated protobuf length-delimited field.");
      yield { field: fieldNumber, wireType, bytes: bytes.subarray(offset, end) };
      offset = end;
    } else if (wireType === 1) {
      offset += 8;
    } else if (wireType === 5) {
      offset += 4;
    } else {
      throw new Error(`Unsupported protobuf wire type: ${wireType}`);
    }
  }
}

function utf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

interface ValueInfo {
  name: string;
}

function parseValueInfo(bytes: Uint8Array): ValueInfo {
  let name = "";
  for (const f of iterFields(bytes)) {
    if (f.field === 1 && f.bytes) name = utf8(f.bytes);
  }
  return { name };
}

interface GraphInfo {
  name: string;
  inputs: string[];
  outputs: string[];
  nodeCount: number;
}

function parseGraph(bytes: Uint8Array): GraphInfo {
  const info: GraphInfo = { name: "", inputs: [], outputs: [], nodeCount: 0 };
  for (const f of iterFields(bytes)) {
    if (f.field === 1) info.nodeCount++;
    else if (f.field === 2 && f.bytes) info.name = utf8(f.bytes);
    else if (f.field === 11 && f.bytes) info.inputs.push(parseValueInfo(f.bytes).name);
    else if (f.field === 12 && f.bytes) info.outputs.push(parseValueInfo(f.bytes).name);
  }
  return info;
}

interface OpsetInfo {
  domain: string;
  version: string;
}

function parseOpset(bytes: Uint8Array): OpsetInfo {
  let domain = "";
  let version = "";
  for (const f of iterFields(bytes)) {
    if (f.field === 1 && f.bytes) domain = utf8(f.bytes);
    else if (f.field === 2 && f.varint !== undefined) version = f.varint.toString();
  }
  return { domain: domain || "ai.onnx", version };
}

/**
 * Reads ONNX's top-level ModelProto metadata (IR version, producer, opset
 * imports, graph name, input/output names) without executing anything —
 * ONNX inference/weight import is out of scope, this is metadata-only.
 */
export function parseOnnxMetadata(buffer: ArrayBuffer): ParsedTable {
  const bytes = new Uint8Array(buffer);
  let irVersion = "";
  let producerName = "";
  let producerVersion = "";
  let domain = "";
  const opsets: OpsetInfo[] = [];
  let graph: GraphInfo | null = null;

  for (const f of iterFields(bytes)) {
    if (f.field === 1 && f.varint !== undefined) irVersion = f.varint.toString();
    else if (f.field === 2 && f.bytes) producerName = utf8(f.bytes);
    else if (f.field === 3 && f.bytes) producerVersion = utf8(f.bytes);
    else if (f.field === 4 && f.bytes) domain = utf8(f.bytes);
    else if (f.field === 7 && f.bytes) graph = parseGraph(f.bytes);
    else if (f.field === 8 && f.bytes) opsets.push(parseOpset(f.bytes));
  }

  if (!graph) {
    throw new Error("Not a valid ONNX model (no graph found).");
  }

  const headers = ["property", "value"];
  const rows: DataHubCell[][] = [
    ["ir_version", irVersion],
    ["producer", [producerName, producerVersion].filter(Boolean).join(" ")],
    ["domain", domain],
    ["opset_imports", opsets.map((o) => `${o.domain}=${o.version}`).join(", ")],
    ["graph_name", graph.name],
    ["node_count", graph.nodeCount],
    ["inputs", graph.inputs.join(", ")],
    ["outputs", graph.outputs.join(", ")],
  ];
  return { headers, rows };
}
