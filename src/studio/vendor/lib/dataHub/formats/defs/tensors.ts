import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

export const npyFormat: FormatDescriptor = {
  id: "npy",
  label: "NumPy Array",
  category: "tensor",
  datasetKind: "tabular",
  extensions: [".npy"],
  mimeTypes: ["application/x-numpy-data"],
  magic: [{ offset: 0, bytes: [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59] }], // "\x93NUMPY"
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "science",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const npzFormat: FormatDescriptor = {
  id: "npz",
  label: "NumPy Archive",
  category: "tensor",
  datasetKind: "tabular",
  extensions: [".npz"],
  mimeTypes: ["application/zip"],
  refines: "zip", // .npz is itself a ZIP of .npy members and shares its magic bytes
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "science",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const safetensorsFormat: FormatDescriptor = {
  id: "safetensors",
  label: "SafeTensors",
  category: "tensor",
  datasetKind: "tabular",
  extensions: [".safetensors"],
  mimeTypes: [],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "science",
  capabilities: { preview: true, fullParse: true, streaming: false },
  securityNotes: "Lists tensors (name/dtype/shape/bytes) from the file header only, tensor data isn't decoded.",
};

export const onnxFormat: FormatDescriptor = {
  id: "onnx",
  label: "ONNX Model",
  category: "model",
  datasetKind: "tabular",
  extensions: [".onnx"],
  mimeTypes: ["application/x-onnx"],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "science",
  capabilities: { preview: true, fullParse: false, streaming: false },
  securityNotes: "Reads model metadata only (IR version, opset, graph inputs/outputs). No inference or weight import.",
};

export const tfrecordFormat: FormatDescriptor = {
  id: "tfrecord",
  label: "TFRecord",
  category: "tensor",
  datasetKind: "tabular",
  extensions: [".tfrecord", ".tfrecords"],
  mimeTypes: [],
  sizeStrategy: "inline",
  parserLocation: "pyodide",
  capabilities: { preview: true, fullParse: true, streaming: false },
  securityNotes:
    "Decodes tf.Example records via the in-browser Python engine (first use downloads ~20MB); " +
    "your data never leaves the browser. Raw (non-tf.Example) records aren't supported.",
};

const meshDefaults = {
  category: "model" as const,
  datasetKind: "tabular" as const,
  sizeStrategy: "inline" as const,
  parserLocation: "worker" as const,
  workerCategory: "science" as const,
  capabilities: { preview: true, fullParse: false, streaming: false },
  securityNotes: "Reads vertex/face counts only. No 3D viewer or geometry decode.",
};

export const plyFormat: FormatDescriptor = {
  ...meshDefaults,
  id: "ply",
  label: "PLY Mesh",
  extensions: [".ply"],
  mimeTypes: ["application/octet-stream"],
  magic: [{ offset: 0, bytes: [0x70, 0x6c, 0x79] }], // "ply"
};

export const objFormat: FormatDescriptor = {
  ...meshDefaults,
  id: "obj",
  label: "OBJ Mesh",
  extensions: [".obj"],
  mimeTypes: ["model/obj"],
};

export const stlFormat: FormatDescriptor = {
  ...meshDefaults,
  id: "stl",
  label: "STL Mesh",
  extensions: [".stl"],
  mimeTypes: ["model/stl"],
};

export const gltfFormat: FormatDescriptor = {
  ...meshDefaults,
  id: "gltf",
  label: "glTF Scene",
  extensions: [".gltf"],
  mimeTypes: ["model/gltf+json"],
};

export const glbFormat: FormatDescriptor = {
  ...meshDefaults,
  id: "glb",
  label: "glTF Binary Scene",
  extensions: [".glb"],
  mimeTypes: ["model/gltf-binary"],
  magic: [{ offset: 0, bytes: [0x67, 0x6c, 0x54, 0x46] }], // "glTF"
};

registerFormat(npyFormat);
registerFormat(npzFormat);
registerFormat(safetensorsFormat);
registerFormat(onnxFormat);
registerFormat(tfrecordFormat);
registerFormat(plyFormat);
registerFormat(objFormat);
registerFormat(stlFormat);
registerFormat(gltfFormat);
registerFormat(glbFormat);
