import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

export const pdfFormat: FormatDescriptor = {
  id: "pdf",
  label: "PDF",
  category: "document",
  datasetKind: "document",
  extensions: [".pdf"],
  mimeTypes: ["application/pdf"],
  magic: [{ offset: 0, bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] }], // "%PDF-"
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const docxFormat: FormatDescriptor = {
  id: "docx",
  label: "Word Document",
  category: "document",
  datasetKind: "document",
  extensions: [".docx"],
  mimeTypes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  refines: "zip", // .docx is itself a ZIP container and shares its magic bytes
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const rtfFormat: FormatDescriptor = {
  id: "rtf",
  label: "Rich Text",
  category: "document",
  datasetKind: "document",
  extensions: [".rtf"],
  mimeTypes: ["application/rtf"],
  magic: [{ offset: 0, bytes: [0x7b, 0x5c, 0x72, 0x74, 0x66, 0x31] }], // "{\rtf1"
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const srtFormat: FormatDescriptor = {
  id: "srt",
  label: "SubRip Subtitles",
  category: "document",
  datasetKind: "document",
  extensions: [".srt"],
  mimeTypes: ["application/x-subrip"],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const vttFormat: FormatDescriptor = {
  id: "vtt",
  label: "WebVTT Subtitles",
  category: "document",
  datasetKind: "document",
  extensions: [".vtt"],
  mimeTypes: ["text/vtt"],
  magic: [{ offset: 0, bytes: [0x57, 0x45, 0x42, 0x56, 0x54, 0x54] }], // "WEBVTT"
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const markdownFormat: FormatDescriptor = {
  id: "markdown",
  label: "Markdown",
  category: "document",
  datasetKind: "document",
  extensions: [".md", ".markdown"],
  mimeTypes: ["text/markdown"],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const htmlFormat: FormatDescriptor = {
  id: "html",
  label: "HTML",
  category: "document",
  datasetKind: "document",
  extensions: [".html", ".htm"],
  mimeTypes: ["text/html"],
  sizeStrategy: "inline",
  parserLocation: "main",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const epubFormat: FormatDescriptor = {
  id: "epub",
  label: "EPUB",
  category: "document",
  datasetKind: "document",
  extensions: [".epub"],
  mimeTypes: ["application/epub+zip"],
  refines: "zip", // .epub is itself a ZIP container and shares its magic bytes
  sizeStrategy: "inline",
  parserLocation: "main",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

registerFormat(pdfFormat);
registerFormat(docxFormat);
registerFormat(rtfFormat);
registerFormat(srtFormat);
registerFormat(vttFormat);
registerFormat(markdownFormat);
registerFormat(htmlFormat);
registerFormat(epubFormat);
