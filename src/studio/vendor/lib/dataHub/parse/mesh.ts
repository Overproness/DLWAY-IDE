import type { DataHubCell } from "../types";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
}

function table(rows: [string, DataHubCell][]): ParsedTable {
  return { headers: ["property", "value"], rows: rows.map(([k, v]) => [k, v]) };
}

/** Counts vertex/face/normal/texcoord lines — no geometry is loaded into memory. */
export function parseObjMeta(text: string): ParsedTable {
  let vertices = 0;
  let faces = 0;
  let normals = 0;
  let texcoords = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("v ")) vertices++;
    else if (line.startsWith("f ")) faces++;
    else if (line.startsWith("vn ")) normals++;
    else if (line.startsWith("vt ")) texcoords++;
  }
  return table([
    ["format", "OBJ (ASCII)"],
    ["vertex_count", vertices],
    ["face_count", faces],
    ["normal_count", normals],
    ["texcoord_count", texcoords],
  ]);
}

/** Binary STL: 80-byte header + uint32 triangle count + 50 bytes/triangle. ASCII STL: text scan. */
export function parseStlMeta(buffer: ArrayBuffer): ParsedTable {
  if (buffer.byteLength >= 84) {
    const view = new DataView(buffer);
    const triangleCount = view.getUint32(80, true);
    if (84 + triangleCount * 50 === buffer.byteLength) {
      return table([
        ["format", "STL (binary)"],
        ["triangle_count", triangleCount],
        ["vertex_count", triangleCount * 3],
      ]);
    }
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  const triangleCount = (text.match(/facet normal/g) ?? []).length;
  return table([
    ["format", "STL (ASCII)"],
    ["triangle_count", triangleCount],
    ["vertex_count", triangleCount * 3],
  ]);
}

/** PLY's header is always plain ASCII text, even for binary-payload files. */
export function parsePlyMeta(buffer: ArrayBuffer): ParsedTable {
  const bytes = new Uint8Array(buffer);
  const headEnd = Math.min(bytes.length, 8192);
  const head = new TextDecoder("ascii", { fatal: false }).decode(bytes.subarray(0, headEnd));
  if (!head.startsWith("ply")) {
    throw new Error("Not a valid PLY file (missing \"ply\" magic).");
  }
  const formatMatch = head.match(/format\s+(\S+)\s+([\d.]+)/);
  const vertexMatch = head.match(/element vertex (\d+)/);
  const faceMatch = head.match(/element face (\d+)/);
  return table([
    ["format", `PLY (${formatMatch?.[1] ?? "unknown"})`],
    ["vertex_count", vertexMatch ? parseInt(vertexMatch[1], 10) : 0],
    ["face_count", faceMatch ? parseInt(faceMatch[1], 10) : 0],
  ]);
}

interface GltfDoc {
  asset?: { version?: string; generator?: string };
  meshes?: unknown[];
  accessors?: { count?: number }[];
  materials?: unknown[];
  scenes?: unknown[];
  animations?: unknown[];
}

function summarizeGltf(doc: GltfDoc, format: string): ParsedTable {
  const vertexCount = (doc.accessors ?? []).reduce((sum, a) => sum + (a.count ?? 0), 0);
  return table([
    ["format", format],
    ["generator", doc.asset?.generator ?? ""],
    ["mesh_count", doc.meshes?.length ?? 0],
    ["material_count", doc.materials?.length ?? 0],
    ["animation_count", doc.animations?.length ?? 0],
    ["accessor_element_count", vertexCount],
  ]);
}

export function parseGltfMeta(text: string): ParsedTable {
  let doc: GltfDoc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error("Not a valid glTF file (invalid JSON).");
  }
  return summarizeGltf(doc, "glTF (JSON)");
}

/** GLB: 12-byte header ("glTF" + version + total length) then a JSON chunk. */
export function parseGlbMeta(buffer: ArrayBuffer): ParsedTable {
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== 0x46546c67 /* "glTF" little-endian */) {
    throw new Error("Not a valid GLB file (bad magic).");
  }
  const chunkLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== 0x4e4f534a /* "JSON" little-endian */) {
    throw new Error("Not a valid GLB file (first chunk is not JSON).");
  }
  const jsonBytes = new Uint8Array(buffer, 20, chunkLength);
  const doc = JSON.parse(new TextDecoder("utf-8").decode(jsonBytes)) as GltfDoc;
  return summarizeGltf(doc, "glTF (binary)");
}
