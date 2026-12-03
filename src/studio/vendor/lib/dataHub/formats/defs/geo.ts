import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

export const geojsonFormat: FormatDescriptor = {
  id: "geojson",
  label: "GeoJSON",
  category: "tabular",
  datasetKind: "geo",
  extensions: [".geojson"],
  mimeTypes: ["application/geo+json"],
  refines: "json", // a plain .json that looks like GeoJSON also resolves here
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const topojsonFormat: FormatDescriptor = {
  id: "topojson",
  label: "TopoJSON",
  category: "tabular",
  datasetKind: "geo",
  extensions: [".topojson"],
  mimeTypes: ["application/json"],
  refines: "json",
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "tabular",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const kmlFormat: FormatDescriptor = {
  id: "kml",
  label: "KML",
  category: "tabular",
  datasetKind: "geo",
  extensions: [".kml"],
  mimeTypes: ["application/vnd.google-earth.kml+xml"],
  sizeStrategy: "inline",
  parserLocation: "main",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

export const kmzFormat: FormatDescriptor = {
  id: "kmz",
  label: "KMZ",
  category: "tabular",
  datasetKind: "geo",
  extensions: [".kmz"],
  mimeTypes: ["application/vnd.google-earth.kmz"],
  refines: "zip", // .kmz is itself a ZIP container and shares its magic bytes
  sizeStrategy: "inline",
  parserLocation: "main",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

registerFormat(geojsonFormat);
registerFormat(topojsonFormat);
registerFormat(kmlFormat);
registerFormat(kmzFormat);
