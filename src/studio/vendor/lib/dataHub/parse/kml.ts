import { kml } from "@tmcw/togeojson";
import { featuresToTable, type ParsedTable, type GeoFeatureLike } from "./geoRows";

// DOMParser-based — must run on the main thread (no DOM in a Web Worker).
export function parseKml(xmlText: string): ParsedTable {
  const doc = new DOMParser().parseFromString(xmlText, "text/xml");
  const geojson = kml(doc);
  return featuresToTable((geojson.features ?? []) as GeoFeatureLike[]);
}
