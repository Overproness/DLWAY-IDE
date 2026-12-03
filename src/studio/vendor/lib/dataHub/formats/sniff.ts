import type { FormatDescriptor, MagicMatcher } from "./types";
import { allFormats } from "./registry";

export interface SniffInput {
  name: string;
  size: number;
  /** First N bytes of the file (up to ~4KB is enough for every format table we use). */
  head: Uint8Array;
  /** Last N bytes of the file, for footer magic (Parquet's `PAR1`, ORC's tail, ...). */
  tail?: Uint8Array;
}

export interface DetectionResult {
  formatId: string;
  matchedBy: "magic" | "content" | "extension" | "default";
  mismatchWarning?: string;
}

const WHITESPACE = new Set([0x20, 0x09, 0x0a, 0x0d]);

function extname(name: string): string {
  const idx = name.lastIndexOf(".");
  if (idx <= 0) return "";
  return name.slice(idx).toLowerCase();
}

function magicMatches(matcher: MagicMatcher, head: Uint8Array, tail?: Uint8Array): boolean {
  const source = matcher.offset < 0 ? tail : head;
  if (!source) return false;
  const start = matcher.offset < 0 ? source.length + matcher.offset : matcher.offset;
  if (start < 0 || start + matcher.bytes.length > source.length) return false;
  for (let i = 0; i < matcher.bytes.length; i++) {
    const mask = matcher.mask?.[i] ?? 0xff;
    if ((source[start + i] & mask) !== (matcher.bytes[i] & mask)) return false;
  }
  return true;
}

function sniffJsonSubtype(text: string): "coco" | "labelme" | "geojson" | "topojson" | null {
  if (/"shapes"\s*:/.test(text) && /"imagePath"\s*:/.test(text)) return "labelme";
  if (/"annotations"\s*:/.test(text) && /"images"\s*:/.test(text) && /"categories"\s*:/.test(text)) return "coco";
  if (/"type"\s*:\s*"Topology"/.test(text)) return "topojson";
  if (/"type"\s*:\s*"(FeatureCollection|Feature|Point|LineString|Polygon|MultiPoint|MultiLineString|MultiPolygon|GeometryCollection)"/.test(text)) {
    return "geojson";
  }
  return null;
}

function sniffXmlSubtype(text: string): "voc" | null {
  if (/<annotation>/.test(text) && /<object>/.test(text) && /<bndbox>/.test(text)) return "voc";
  return null;
}

function sniffYoloLabels(text: string): "yolo" | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0).slice(0, 5);
  if (lines.length < 1) return null;
  const yoloLine = /^\d+\s+[01](?:\.\d+)?\s+[01](?:\.\d+)?\s+[01](?:\.\d+)?\s+[01](?:\.\d+)?\s*$/;
  return lines.every((l) => yoloLine.test(l.trim())) ? "yolo" : null;
}

/** Lightweight content heuristics used to disambiguate weak or generic (JSON/XML/plain-text) matches. */
export function sniffTextContent(
  head: Uint8Array,
): "json" | "csv" | "tsv" | "coco" | "labelme" | "geojson" | "topojson" | "voc" | "yolo" | null {
  let i = 0;
  while (i < head.length && WHITESPACE.has(head[i])) i++;

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: false }).decode(head);
  } catch {
    return null;
  }

  if (i < head.length) {
    const first = head[i];
    if (first === 0x7b /* { */) return sniffJsonSubtype(text) ?? "json";
    if (first === 0x5b /* [ */) return "json";
    if (first === 0x3c /* < */) return sniffXmlSubtype(text);
  }

  const yolo = sniffYoloLabels(text);
  if (yolo) return yolo;

  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0).slice(0, 6);
  if (lines.length < 2) return null;
  // Drop the last sampled line: `head` may cut it off mid-row, which would skew the count.
  const sample = lines.length >= 3 ? lines.slice(0, -1) : lines;

  const countChar = (line: string, ch: string) => line.split(ch).length - 1;
  const tabCounts = sample.map((l) => countChar(l, "\t"));
  const commaCounts = sample.map((l) => countChar(l, ","));
  const allSame = (arr: number[]) => arr.every((v) => v === arr[0]);

  if (tabCounts[0] > 0 && allSame(tabCounts)) return "tsv";
  if (commaCounts[0] > 0 && allSame(commaCounts)) return "csv";
  return null;
}

export function sniffFormat(
  input: SniffInput,
  candidates: FormatDescriptor[] = allFormats(),
): DetectionResult {
  const ext = extname(input.name);

  const magicMatch = candidates.find((d) => d.magic?.some((m) => magicMatches(m, input.head, input.tail)));
  const extMatch = candidates.find((d) => d.extensions.includes(ext));

  if (magicMatch) {
    // A generic container's magic (e.g. plain ZIP's "PK\x03\x04") also matches
    // every zip-based container format (xlsx/docx/epub/kmz/npz, ...), none of
    // which register their own magic bytes. When the file's extension names one
    // of those more specific formats, and it declares itself a refinement of the
    // generic match, prefer it — this is specialization, not a real mismatch.
    const refiner = extMatch && extMatch.refines === magicMatch.id ? extMatch : undefined;
    if (refiner) {
      return { formatId: refiner.id, matchedBy: "extension" };
    }

    const mismatchWarning =
      extMatch && extMatch.id !== magicMatch.id
        ? `File extension "${ext}" suggests ${extMatch.label}, but its content matches ${magicMatch.label}.`
        : undefined;
    return { formatId: magicMatch.id, matchedBy: "magic", mismatchWarning };
  }

  const guess = sniffTextContent(input.head);
  if (guess && guess !== extMatch?.id) {
    const guessed = candidates.find((d) => d.id === guess);
    const isWeakOverride = !extMatch || extMatch.weakMatch;
    const isSubtypeOverride = guessed?.refines != null && guessed.refines === extMatch?.id;
    if (guessed && (isWeakOverride || isSubtypeOverride)) {
      const mismatchWarning = extMatch
        ? `File extension "${ext}" suggests ${extMatch.label}, but its content looks like ${guessed.label}.`
        : undefined;
      return { formatId: guessed.id, matchedBy: "content", mismatchWarning };
    }
  }

  if (extMatch) return { formatId: extMatch.id, matchedBy: "extension" };
  return { formatId: "binary", matchedBy: "default" };
}
