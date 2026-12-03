// Reading a source's scanned pages with OCR.
//
// The original PDF is rendered page by page and each page image is read by the OCR engine, all on
// this device. A page's result is saved the moment it is read, so a cancel, a closed tab or a
// failure loses at most the pages in flight; the source's own pages are rewritten once, at the end.
// Both the engine and the renderer are passed in (and default to the real ones, loaded lazily), so
// all of this can be tested without a browser.

import { del, get, put } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { getBlobByHash, releaseBlob } from "@/lib/dataHub/storage/opfs";
import type { ContentHash } from "@/lib/dataHub/model/types";
import { findTurn, ORIENTATION_DPI } from "@/lib/dataHub/parse/ocr/orientation";
import { buildOcrBlocks } from "@/lib/dataHub/parse/ocr/ocrBlocks";
import type { QuarterTurn } from "@/lib/dataHub/parse/ocr/rotation";
import { MAX_OCR_DPI, MIN_OCR_DPI, ocrDpi } from "@/lib/dataHub/parse/ocr/scanMetrics";
import type { OcrEngine, PageRenderer } from "@/lib/dataHub/parse/ocr/types";
import { BoundedSlots } from "../concurrency";
import { claimDocument, DOCUMENT_BUSY } from "../documentLock";
import { fingerprint, sha256 } from "../hash";
import { readOcrPreferences } from "../ocrPreferences";
import { assertResearchOwner, listDocuments, saveDocument } from "../repository";
import { loadPages, storePages } from "../storage";
import { detachAnalyses } from "./detach";
import { applyReadings, documentAfterPages, type PageReading } from "./ocrPages";

/** One document at a time: each run starts its own engine, and a few of those at once would exhaust a laptop. */
const slots = new BoundedSlots(1);

export interface OcrEngineRequest {
  languages: string[];
  /** The most pages that can be read at once: the pages still to read. */
  workers: number;
  signal: AbortSignal;
  onStatus?: (status: string, progress: number) => void;
}

export interface OcrOptions {
  signal: AbortSignal;
  languages?: string[];
  /**
   * Read exactly these pages, whatever state they are in, and replace what is on them (an earlier
   * reading, a correction, the text layer of a page that was not a scan). Without it the pages that
   * still need OCR are read and nothing else is touched.
   */
  pages?: number[];
  /** Resolution to read at, instead of the page's own (a scan is read at its own resolution, between 150 and 300). */
  dpi?: number;
  /** Turn the page image clockwise before it is read, for a page that was scanned sideways or upside down. */
  turn?: QuarterTurn;
  /** Progress, as a line for people and the pages read so far out of the pages to read. */
  report?: (stage: string, done: number, total: number) => void;
  createEngine?: (request: OcrEngineRequest) => Promise<OcrEngine>;
  openRenderer?: (pdf: ArrayBuffer) => Promise<PageRenderer>;
}

export interface OcrSummary {
  /** Pages read in this run or an earlier, interrupted one. */
  read: number;
  /** Page numbers that could not be read. */
  failed: number[];
  meanConfidence: number;
}

const defaultCreateEngine = async (request: OcrEngineRequest) => (await import("@/lib/dataHub/parse/ocr/tesseractEngine")).createTesseractEngine(request);
const defaultOpenRenderer = async (pdf: ArrayBuffer) => (await import("@/lib/dataHub/parse/ocr/renderPage")).openPageRenderer(pdf);

export function ocrDocument(projectId: string, documentId: string, options: OcrOptions): Promise<OcrSummary> {
  return slots.run(() => readDocument(projectId, documentId, options), options.signal);
}

async function readDocument(projectId: string, documentId: string, options: OcrOptions): Promise<OcrSummary> {
  assertResearchOwner(projectId);
  const release = claimDocument(documentId);
  if (!release) throw new Error(DOCUMENT_BUSY);
  try {
    return await readClaimedDocument(projectId, documentId, options);
  } finally {
    release();
  }
}

async function readClaimedDocument(projectId: string, documentId: string, options: OcrOptions): Promise<OcrSummary> {
  const { signal } = options;
  const report = options.report ?? (() => {});
  const document = (await listDocuments(projectId)).find((item) => item.id === documentId);
  if (!document) throw new Error("This source was removed.");
  const pages = await loadPages(document);
  const chosen = options.pages ? new Set(options.pages) : null;
  const targets = chosen ? pages.filter((page) => chosen.has(page.page)) : pages.filter((page) => page.needsOcr);
  if (chosen && !targets.length) throw new Error("This source has none of the pages asked for.");
  if (!targets.length) return { read: 0, failed: [], meanConfidence: 0 };
  const dpiChoice = options.dpi ? Math.min(MAX_OCR_DPI, Math.max(MIN_OCR_DPI, Math.round(options.dpi))) : undefined;
  const turn = options.turn ?? 0;

  if (!document.blobHash) throw new Error("The original PDF is not stored in this browser, so its pages cannot be read. Add the PDF again.");
  const blob = await getBlobByHash(projectId, document.blobHash as ContentHash);
  if (!blob) throw new Error("The original PDF is no longer in this browser's storage. Add the PDF again.");
  const bytes = await blob.arrayBuffer();
  if ((await sha256(new Uint8Array(bytes))) !== document.hash) throw new Error("The stored PDF does not match this source. Add the PDF again.");

  const languages = options.languages ?? readOcrPreferences().languages;
  // A saved page only counts for these exact pages and settings.
  // The settings that change what is read are part of the key; the defaults leave it as it always was.
  const signature = await fingerprint({ parsed: document.parsedHash, hash: document.hash, languages, v: 1, ...(chosen ? { chosen: true } : {}), ...(dpiChoice ? { dpi: dpiChoice } : {}), ...(turn ? { turn } : {}) });
  const db = await openStudioDb();
  const keyOf = (page: number) => `research:ocr:${document.id}:${signature}:${page}`;

  const readings = new Map<number, PageReading>();
  for (const page of targets) {
    const saved = await get<{ value: PageReading }>(db, "kv", keyOf(page.page));
    if (saved) readings.set(page.page, saved.value);
  }
  const total = targets.length;
  const failed: number[] = [];
  const queue = targets.filter((page) => !readings.has(page.page));

  let engine: OcrEngine | undefined;
  let renderer: PageRenderer | undefined;
  try {
    if (queue.length) {
      report(readings.size ? `OCR · resuming at page ${queue[0].page}` : "Preparing the OCR engine", readings.size, total);
      renderer = await (options.openRenderer ?? defaultOpenRenderer)(bytes);
      engine = await (options.createEngine ?? defaultCreateEngine)({
        languages,
        workers: queue.length,
        signal,
        onStatus: (status, progress) => report(progress > 0 && progress < 1 ? `${status} ${Math.round(progress * 100)}%` : status, readings.size, total),
      });
      const reader = engine;
      const pageRenderer = renderer;
      const lane = async () => {
        for (let page = queue.shift(); page; page = queue.shift()) {
          signal.throwIfAborted();
          try {
            let rendered = await pageRenderer.renderPage(page.page, dpiChoice ?? ocrDpi(page.scan), signal, turn ? { turn } : undefined);
            let recognition = await reader.recognize(rendered.image);
            let turned = turn;
            // a page that read badly may have gone through the scanner the wrong way round; a turn the person chose is left as it is
            if (!options.turn) {
              const found = await findTurn(recognition, async (by) => {
                const small = await pageRenderer.renderPage(page.page, ORIENTATION_DPI, signal, { turn: by });
                const tried = await reader.recognize(small.image);
                return { confidence: tried.confidence, words: buildOcrBlocks(tried.blocks, { page: page.page, scale: small.pixelsPerUnit }).words };
              });
              if (found) {
                rendered = await pageRenderer.renderPage(page.page, dpiChoice ?? ocrDpi(page.scan), signal, { turn: found });
                recognition = await reader.recognize(rendered.image);
                turned = found;
              }
            }
            const built = buildOcrBlocks(recognition.blocks, { page: page.page, scale: rendered.pixelsPerUnit, ...(turned ? { turned: { by: turned, page: { width: page.width, height: page.height } } } : {}) });
            const reading: PageReading = { blocks: built.blocks, meanConfidence: built.meanConfidence, dpi: Math.round(rendered.pixelsPerUnit * 72), version: recognition.version };
            await put(db, "kv", { key: keyOf(page.page), projectId, value: reading });
            readings.set(page.page, reading);
          } catch (error) {
            if (signal.aborted) throw error;
            failed.push(page.page);
          }
          report(`OCR · page ${readings.size + failed.length} of ${total}`, readings.size + failed.length, total);
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, reader.workers) }, lane));
    }
  } finally {
    await engine?.dispose().catch(() => {});
    await renderer?.destroy().catch(() => {});
  }
  signal.throwIfAborted();
  if (!readings.size) throw new Error("None of the scanned pages could be read.");

  assertResearchOwner(projectId);
  const first = readings.values().next().value as PageReading;
  const merged = applyReadings(pages, readings, { engine: "tesseract.js", engineVersion: first.version.slice(0, 80), languages, at: Date.now() }, { reread: !!chosen });
  const parsedHash = await storePages(projectId, document.id, merged);
  await saveDocument(documentAfterPages(document, pages, merged, parsedHash));
  if (document.parsedHash && document.parsedHash !== parsedHash) await releaseBlob(projectId, document.parsedHash as ContentHash).catch(() => {});
  await Promise.all(targets.map((page) => del(db, "kv", keyOf(page.page)).catch(() => {})));
  await detachAnalyses(projectId, document.id);

  const meanConfidence = [...readings.values()].reduce((sum, reading) => sum + reading.meanConfidence, 0) / readings.size;
  return { read: readings.size, failed, meanConfidence: Math.round(meanConfidence * 10) / 10 };
}
