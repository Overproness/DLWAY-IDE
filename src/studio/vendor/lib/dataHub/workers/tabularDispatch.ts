import { parseDelimited } from "../parse/csv";
import { parseJSONTable } from "../parse/json";
import { parseJSONL } from "../parse/jsonl";
import { parseXMLTable } from "../parse/xml";
import { parseRtf } from "../parse/rtf";
import { parseSrtTable, parseVttTable } from "../parse/subtitles";
import { parseMarkdown } from "../parse/markdown";
import { parseCoco, parseVocXml, parseYoloLabels, parseLabelMe } from "../parse/annotations";
import { parseGeoJSON } from "../parse/geojson";
import { parseTopoJSON } from "../parse/topojson";
import type { ParsedTableResult } from "./protocol";

/** Pure dispatch table — the worker entry is just a thin postMessage wrapper around this.
 *  `hasHeaderRow`/`inferTypes`/`quoteChar` apply to csv/tsv/psv only (the three delimited
 *  formats) — every other formatId ignores them, matching how `delimiter` itself was already
 *  psv-only before this. `encoding` isn't accepted here at all — it's a file-READING concept
 *  (which byte-decoding to use before any text ever reaches a parser), applied by the caller
 *  before this function is ever called, not something a parser dispatching on already-decoded
 *  text has any use for. */
export function dispatchTabularParse(
  formatId: string,
  text: string,
  options?: { delimiter?: string; recordPath?: string; fileName?: string; hasHeaderRow?: boolean; inferTypes?: boolean; quoteChar?: string | null },
): ParsedTableResult {
  const fileName = options?.fileName ?? formatId;
  const delimitedOptions = { hasHeaderRow: options?.hasHeaderRow, inferTypes: options?.inferTypes, quoteChar: options?.quoteChar };
  if (formatId === "csv") return { kind: "tabular", ...parseDelimited(text, options?.delimiter ?? ",", delimitedOptions) };
  if (formatId === "tsv") return { kind: "tabular", ...parseDelimited(text, options?.delimiter ?? "\t", delimitedOptions) };
  if (formatId === "psv") return { kind: "tabular", ...parseDelimited(text, options?.delimiter ?? "|", delimitedOptions) };
  if (formatId === "json") return { kind: "tabular", ...parseJSONTable(text) };
  if (formatId === "jsonl") return { kind: "tabular", ...parseJSONL(text) };
  if (formatId === "xml") return { kind: "tabular", ...parseXMLTable(text, options?.recordPath) };
  if (formatId === "rtf") return { kind: "tabular", ...parseRtf(text, fileName) };
  if (formatId === "srt") return { kind: "tabular", ...parseSrtTable(text, fileName) };
  if (formatId === "vtt") return { kind: "tabular", ...parseVttTable(text, fileName) };
  if (formatId === "markdown") return { kind: "tabular", ...parseMarkdown(text, fileName) };
  if (formatId === "coco") return { kind: "tabular", ...parseCoco(text) };
  if (formatId === "voc") return { kind: "tabular", ...parseVocXml(text, fileName) };
  if (formatId === "yolo") return { kind: "tabular", ...parseYoloLabels(text, fileName) };
  if (formatId === "labelme") return { kind: "tabular", ...parseLabelMe(text, fileName) };
  if (formatId === "geojson") return { kind: "tabular", ...parseGeoJSON(text) };
  if (formatId === "topojson") return { kind: "tabular", ...parseTopoJSON(text) };
  throw new Error(`Unsupported format for tabular worker: "${formatId}"`);
}
