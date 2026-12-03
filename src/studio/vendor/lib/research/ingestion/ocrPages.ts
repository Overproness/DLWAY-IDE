// What reading a source with OCR does to its pages, and how its state is described. No storage and
// no engine in here, so every rule can be tested on plain objects.

import type { PaperBlock } from "@/lib/dataHub/parse/ocr/ocrBlocks";
import type { PaperDocument, PaperPage } from "../types";

/** The result of reading one page. */
export interface PageReading {
  blocks: PaperBlock[];
  /** Mean word confidence, 0-100. */
  meanConfidence: number;
  /** Resolution the page image was read at. */
  dpi: number;
  /** The engine's version string. */
  version: string;
}

export interface OcrRunInfo {
  engine: string;
  engineVersion: string;
  languages: string[];
  at: number;
}

/** Diagnostics about scanned pages all say OCR (or page images, or hand corrections), which is how a re-run tells them from the others. */
export const OCR_DIAGNOSTIC = /\bOCR\b|page images|corrected by hand/;

export function pagesNeedingOcr(pages: PaperPage[]): number {
  return pages.filter((page) => page.needsOcr).length;
}

const normalize = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = row;
  }
  return previous[b.length];
}

/**
 * True when `read` is the same text as `known` up to what OCR gets wrong: the same words, or all
 * but a few characters of them. Used to leave out of a page what the page's own text layer already
 * says exactly, such as a banner that is both stamped as text and drawn on the page.
 */
export function isDuplicateText(read: string, known: string): boolean {
  const a = normalize(read);
  const b = normalize(known);
  if (!a || !b) return false;
  if (a === b) return true;
  // A short text has to match outright: one wrong character is a different number or word.
  if (Math.min(a.length, b.length) < 20) return false;
  // Long text is compared by edit distance, but only between texts of a similar size.
  const longer = Math.max(a.length, b.length);
  if (Math.min(a.length, b.length) < longer * 0.8 || longer > 1500) return false;
  return editDistance(a, b) <= longer * 0.1;
}

/**
 * The pages with `readings` applied to the ones that need OCR. A page whose text layer is garbage,
 * or is an invisible OCR layer made elsewhere, is replaced by what was read; any other keeps its own text (a banner stamped on a scan, a page
 * number) and the reading follows it, so nothing the PDF itself said is lost. What was read that
 * the text layer already says is left out: the text layer is exact, and saying it twice would only
 * repeat it in the evidence.
 *
 * With `reread`, the pages that were read are the ones a person chose, whatever state they are in:
 * what an earlier reading or a correction left on the page goes, and so does the text layer of a page
 * that was not a scan (it is not a banner on a picture, it is the page), unless that is what the
 * person is replacing. A page that is a scan keeps its stamped text either way.
 */
export function applyReadings(pages: PaperPage[], readings: ReadonlyMap<number, PageReading>, info: OcrRunInfo, options: { reread?: boolean } = {}): PaperPage[] {
  const reread = options.reread ?? false;
  return pages.map((page) => {
    const reading = readings.get(page.page);
    if (!reading || (!page.needsOcr && !reread)) return page;
    const reason = page.scan?.reason;
    const replaceAll = reason === "garbled" || reason === "hidden-text" || (reread && reason !== "scan" && reason !== "no-text");
    // What the PDF itself says on the page: the blocks no reader or engine made.
    const kept = replaceAll ? [] : reread ? page.blocks.filter((block) => !block.origin) : page.blocks;
    const fresh = reading.blocks.filter((block) => !kept.some((known) => isDuplicateText(block.text, known.text)));
    // A new reading is not a model's and not a person's: those marks belong to what they were made of.
    const { vision: _vision, editedAt: _editedAt, ...rest } = page;
    void _vision;
    void _editedAt;
    return {
      ...rest,
      blocks: [...kept, ...fresh],
      needsOcr: false,
      ocr: { ...info, dpi: reading.dpi, meanConfidence: reading.meanConfidence },
      warnings: [reading.blocks.length ? "Read by OCR; check numbers and symbols against the page." : "OCR found no text on this page."],
    };
  });
}

export function ocrDiagnostics(pages: PaperPage[]): string[] {
  const pending = pagesNeedingOcr(pages);
  const local = pages.filter((page) => page.ocr && !page.vision);
  const vision = pages.filter((page) => page.vision);
  const edited = pages.filter((page) => page.editedAt !== undefined);
  const diagnostics: string[] = [];
  if (pending) diagnostics.push(`${pending} of ${pages.length} pages are scanned images without usable text and need OCR.`);
  if (local.length) {
    const mean = local.reduce((sum, page) => sum + (page.ocr?.meanConfidence ?? 0), 0) / local.length;
    diagnostics.push(
      `${local.length} ${local.length === 1 ? "page was" : "pages were"} read by OCR (mean confidence ${Math.round(mean)}%). Values read from page images are marked for review.`,
    );
  }
  if (vision.length) {
    const models = [...new Set(vision.map((page) => page.vision!.model))].join(", ");
    diagnostics.push(`${vision.length} ${vision.length === 1 ? "page was" : "pages were"} read from page images by ${models}. Values read from page images are marked for review.`);
  }
  if (edited.length) diagnostics.push(`${edited.length} ${edited.length === 1 ? "page has" : "pages have"} text corrected by hand.`);
  return diagnostics;
}

/** The document's summary of its scanned pages, or none when it never had any. */
export function documentOcrState(pages: PaperPage[]): PaperDocument["ocr"] {
  const pending = pagesNeedingOcr(pages);
  const local = pages.filter((page) => page.ocr && !page.vision);
  const vision = pages.filter((page) => page.vision);
  const edited = pages.filter((page) => page.editedAt !== undefined).length;
  if (!pending && !local.length && !vision.length && !edited) return undefined;
  const state: NonNullable<PaperDocument["ocr"]> = { pending, read: local.length + vision.length };
  if (local.length) {
    const latest = local.reduce((a, b) => ((b.ocr?.at ?? 0) > (a.ocr?.at ?? 0) ? b : a));
    state.engine = latest.ocr!.engine;
    state.at = latest.ocr!.at;
    state.meanConfidence = Math.round((local.reduce((sum, page) => sum + (page.ocr?.meanConfidence ?? 0), 0) / local.length) * 10) / 10;
  }
  if (vision.length) state.vision = vision.length;
  if (edited) state.edited = edited;
  return state;
}

/**
 * The source as it is once its pages have changed: its status, its notes about its pages, its summary
 * and its title follow from the pages, and `parsedHash` is where they are now stored.
 */
export function documentAfterPages(document: PaperDocument, before: PaperPage[], after: PaperPage[], parsedHash: string | null): PaperDocument {
  const next: PaperDocument = {
    ...document,
    parsedHash,
    title: titleAfterOcr(document, before, after),
    status: after.length && after.every((page) => page.needsOcr) ? "needs_ocr" : "ready",
    diagnostics: [...document.diagnostics.filter((line) => !OCR_DIAGNOSTIC.test(line)), ...ocrDiagnostics(after)],
  };
  const ocr = documentOcrState(after);
  if (ocr) next.ocr = ocr;
  else delete next.ocr;
  return next;
}

/** A line of a title is no longer than this, however long the paragraph it was found in. */
const MAX_TITLE = 200;

/**
 * A source's title is its first line of text when nothing better is known, and for a scan that line
 * can be a stamp (a download banner). Once the page itself has been read the title is taken from what
 * was read, but only if it is still the one the parser chose: a title that came with the source (from
 * arXiv) or was typed is never replaced.
 */
export function titleAfterOcr(document: PaperDocument, before: PaperPage[], after: PaperPage[]): string {
  if (document.source !== "pdf") return document.title;
  const derived = before[0]?.blocks.find((block) => block.text.length > 10)?.text ?? document.filename;
  if (document.title !== derived || !after[0]?.ocr) return document.title;
  const block = after[0].blocks.find((item) => item.origin === "ocr" && item.text.length > 10);
  if (!block) return document.title;
  const line = block.lines?.[0];
  return (line ? block.text.slice(line.start, line.end) : block.text).slice(0, MAX_TITLE).trim() || document.title;
}
