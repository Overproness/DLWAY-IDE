import { unzipSync } from "fflate";
import { parseKml } from "./kml";
import type { ParsedTable } from "./geoRows";

// Zip + KML — must run on the main thread (parseKml needs DOMParser).
export function parseKmz(buffer: ArrayBuffer): ParsedTable {
  const files = unzipSync(new Uint8Array(buffer));
  const kmlEntry = Object.entries(files).find(([name]) => name.toLowerCase().endsWith(".kml"));
  if (!kmlEntry) throw new Error("Not a valid KMZ: no .kml file found inside the archive");
  const text = new TextDecoder().decode(kmlEntry[1]);
  return parseKml(text);
}
