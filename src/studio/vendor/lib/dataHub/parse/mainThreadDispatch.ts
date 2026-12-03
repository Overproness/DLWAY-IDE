import type { DataHubCell } from "@/lib/dataHub/types";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
}

/**
 * Formats that need a real DOM (HTML/EPUB via Readability) can't run in a Web
 * Worker, so they're dispatched here on the main thread instead. Callers should
 * `await import()` this module so its DOM-dependent deps stay out of the initial bundle.
 */
export async function dispatchMainThreadParse(formatId: string, file: File): Promise<ParsedTable> {
  if (formatId === "html") {
    const { parseHtml } = await import("./html");
    const text = await file.text();
    return parseHtml(text, file.name);
  }
  if (formatId === "epub") {
    const { parseEpub } = await import("./epub");
    const buffer = await file.arrayBuffer();
    return parseEpub(buffer, file.name);
  }
  if (formatId === "kml") {
    const { parseKml } = await import("./kml");
    const text = await file.text();
    return parseKml(text);
  }
  if (formatId === "kmz") {
    const { parseKmz } = await import("./kmz");
    const buffer = await file.arrayBuffer();
    return parseKmz(buffer);
  }
  throw new Error(`Unsupported format for main-thread parser: "${formatId}"`);
}
