import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

// These have no extension of their own — they're detected by content-sniffing a
// generic .json/.xml/.txt file (see sniff.ts's `refines` mechanism). A file that
// doesn't match the content signature just stays a plain json/xml/txt import.
export const cocoFormat: FormatDescriptor = {
  id: "coco",
  label: "COCO Annotations",
  category: "annotation",
  datasetKind: "manifest",
  extensions: [],
  mimeTypes: [],
  refines: "json",
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const labelMeFormat: FormatDescriptor = {
  id: "labelme",
  label: "LabelMe Annotations",
  category: "annotation",
  datasetKind: "manifest",
  extensions: [],
  mimeTypes: [],
  refines: "json",
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const vocFormat: FormatDescriptor = {
  id: "voc",
  label: "Pascal VOC Annotations",
  category: "annotation",
  datasetKind: "manifest",
  extensions: [],
  mimeTypes: [],
  refines: "xml",
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const yoloFormat: FormatDescriptor = {
  id: "yolo",
  label: "YOLO Labels",
  category: "annotation",
  datasetKind: "manifest",
  extensions: [],
  mimeTypes: [],
  refines: "txt",
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

registerFormat(cocoFormat);
registerFormat(labelMeFormat);
registerFormat(vocFormat);
registerFormat(yoloFormat);
