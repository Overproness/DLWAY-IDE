// OCR for Data Hub (OCR plan P4): the pages of an imported PDF that are scans, and pictures, read on this device with the engine Research uses. The result is the shared document table
// (one row per page or picture), with the engine's confidence beside each row that was read this way. No storage here; lib/dataHub/documentOcr.ts keeps the result.

import type { DataHubCell } from "../../types";
import { buildDocumentTable, type ParsedTable } from "../documentRows";
import { buildOcrBlocks } from "./ocrBlocks";
import { ocrDpi } from "./scanMetrics";
import { findTurn, ORIENTATION_DPI } from "./orientation";
import type { OcrEngine, PageRenderer } from "./types";
import type { QuarterTurn } from "./rotation";

export const CONFIDENCE_COLUMN = "ocr_confidence";

export interface OcrTableDeps {
  createEngine: (workers: number) => Promise<OcrEngine>;
  openRenderer: (pdf: ArrayBuffer) => Promise<PageRenderer>;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** A picture turned clockwise, drawn at most `maxSide` pixels on its long side. The browser's canvas unless a test hands one in. */
  turnPicture?: (image: Blob, turn: QuarterTurn, maxSide?: number) => Promise<Blob>;
}

/** The long side a picture is tried turned at: about a letter page at ORIENTATION_DPI, as a PDF page is tried. */
const ORIENTATION_SIDE = Math.round(11 * ORIENTATION_DPI);

export interface OcrTableResult {
  table: ParsedTable;
  /** Rows read now. */
  read: number;
  /** Pages (or pictures) that could not be read, by name. */
  failed: string[];
  /** Mean confidence of the rows read now, 0-100. */
  meanConfidence: number;
}

/** The page numbers of the rows that still need reading, from a document table's "location" (page N) and "needs_ocr". */
export function pagesToRead(table: { headers: string[]; rows: DataHubCell[][] }): number[] {
  const location = table.headers.indexOf("location");
  const needs = table.headers.indexOf("needs_ocr");
  if (location < 0 || needs < 0) return [];
  return table.rows.flatMap((row) => {
    const page = /^page (\d+)$/.exec(String(row[location] ?? ""))?.[1];
    return page && String(row[needs]) === "true" ? [Number(page)] : [];
  });
}

/** One picture's words and how sure the engine was, in the engine's own reading order. */
async function readPicture(engine: OcrEngine, image: Blob): Promise<{ text: string; confidence: number }> {
  const recognition = await engine.recognize(image);
  const built = buildOcrBlocks(recognition.blocks, { page: 1, scale: 1 });
  return { text: built.blocks.map((block) => block.text).join(" ").replace(/\s+/g, " ").trim(), confidence: Math.round(built.meanConfidence * 10) / 10 };
}

/** Reads items with as many lanes as the engine has workers, keeping what was read when one fails. */
async function readAll<T>(items: T[], engine: OcrEngine, deps: OcrTableDeps, name: (item: T) => string, read: (item: T) => Promise<{ text: string; confidence: number }>) {
  const results = new Map<T, { text: string; confidence: number }>();
  const failed: string[] = [];
  const queue = [...items];
  const lane = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      deps.signal?.throwIfAborted();
      try {
        results.set(item, await read(item));
      } catch (error) {
        if (deps.signal?.aborted) throw error;
        failed.push(name(item));
      }
      deps.onProgress?.(results.size + failed.length, items.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, engine.workers) }, lane));
  deps.signal?.throwIfAborted();
  const confidences = [...results.values()].map((r) => r.confidence);
  return { results, failed, meanConfidence: confidences.length ? Math.round((confidences.reduce((a, b) => a + b, 0) / confidences.length) * 10) / 10 : 0 };
}

/** The same document table with its scanned pages read. `dpi` per page comes from the scan when it is known. */
export async function readScannedRows(pdf: ArrayBuffer, table: ParsedTable, deps: OcrTableDeps & { scanDpi?: ReadonlyMap<number, number> }): Promise<OcrTableResult> {
  const pages = pagesToRead(table);
  if (!pages.length) return { table, read: 0, failed: [], meanConfidence: 0 };
  const renderer = await deps.openRenderer(pdf);
  let engine: OcrEngine | undefined;
  try {
    engine = await deps.createEngine(pages.length);
    const reader = engine;
    const { results, failed, meanConfidence } = await readAll(pages, reader, deps, (page) => `page ${page}`, async (page) => {
      const dpi = deps.scanDpi?.get(page);
      const rendered = await renderer.renderPage(page, ocrDpi(dpi ? { dpi } : undefined), deps.signal);
      const first = await readPicture(reader, rendered.image);
      const turn = await findTurn(first, async (by) => {
        const small = await renderer.renderPage(page, ORIENTATION_DPI, deps.signal, { turn: by });
        const tried = await readPicture(reader, small.image);
        return { confidence: tried.confidence, words: tried.text.split(/\s+/).filter(Boolean).length };
      });
      return turn ? readPicture(reader, (await renderer.renderPage(page, ocrDpi(dpi ? { dpi } : undefined), deps.signal, { turn })).image) : first;
    });
    const location = table.headers.indexOf("location");
    const rows = table.rows.map((row) => {
      const record = Object.fromEntries(table.headers.map((header, i) => [header, row[i] ?? ""])) as Record<string, DataHubCell>;
      const page = Number(/^page (\d+)$/.exec(String(row[location] ?? ""))?.[1]);
      const reading = results.get(page);
      return {
        ...record,
        ...(reading ? { text: reading.text, needs_ocr: "false" } : {}),
        [CONFIDENCE_COLUMN]: reading ? reading.confidence : (record[CONFIDENCE_COLUMN] ?? ""),
      };
    });
    const extras = [...table.headers.filter((header) => !["doc_id", "source_file", "location", "text", "char_count", "token_estimate", CONFIDENCE_COLUMN].includes(header)), CONFIDENCE_COLUMN];
    return { table: buildDocumentTable(rows as never, extras), read: results.size, failed, meanConfidence };
  } finally {
    await engine?.dispose().catch(() => {});
    await renderer.destroy().catch(() => {});
  }
}

/** A document table of pictures' words: one row per picture, or per page of a picture file with several. */
export async function readPictures(pictures: { name: string; location?: string; load: () => Promise<Blob> }[], deps: OcrTableDeps): Promise<OcrTableResult> {
  const engine = await deps.createEngine(pictures.length);
  try {
    const turnPicture = deps.turnPicture ?? (async (image: Blob, turn: QuarterTurn, maxSide?: number) => (await import("./pictureImages")).turnedImage(image, turn, maxSide));
    const { results, failed, meanConfidence } = await readAll(pictures, engine, deps, (picture) => (picture.location ? `${picture.name} ${picture.location}` : picture.name), async (picture) => {
      const image = await picture.load();
      const first = await readPicture(engine, image);
      // A page photographed or scanned upside down or sideways reads as nonsense: it is tried turned, as a scanned PDF page is.
      const turn = await findTurn(first, async (by) => {
        const tried = await readPicture(engine, await turnPicture(image, by, ORIENTATION_SIDE));
        return { confidence: tried.confidence, words: tried.text.split(/\s+/).filter(Boolean).length };
      });
      return turn ? readPicture(engine, await turnPicture(image, turn)) : first;
    });
    const rows = pictures
      .filter((picture) => results.has(picture))
      .map((picture) => ({ doc_id: picture.name, source_file: picture.name, location: picture.location ?? "picture", text: results.get(picture)!.text, [CONFIDENCE_COLUMN]: results.get(picture)!.confidence }));
    return { table: buildDocumentTable(rows, [CONFIDENCE_COLUMN]), read: results.size, failed, meanConfidence };
  } finally {
    await engine.dispose().catch(() => {});
  }
}
