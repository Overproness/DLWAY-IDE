// The `legacy` build, not the default one. pdfjs-dist >= 6.2.108 — the first release
// fixing the "arbitrary JavaScript execution upon opening a malicious PDF" advisory,
// so we can't stay below it — calls `Promise.try`, `Promise.withResolvers`,
// `Uint8Array.prototype.toHex` and the `Iterator` global unguarded in its default
// build. Those land in Chrome 134-140 / Safari 18.2-18.4 / Node 24, which would make
// PDF import fail on otherwise-supported browsers and in the Node test environment.
// The legacy build ships those polyfills itself; it costs ~59 KB minified and is what
// upstream recommends for any non-bleeding-edge target. Fully typed via pdf.d.mts.
import { parsePdfDocument } from "./pdfDocument";
import { buildDocumentTable, type ParsedTable } from "./documentRows";

// No workerSrc configured: pdf.js falls back to "fake worker" (same-thread) mode,
// which is fine here since parsing already runs inside our own dedicated worker.
const MIN_CHARS_FOR_TEXT_LAYER = 20;

interface TextItemLike {
  str?: string;
}

/** Extracts text page-by-page. Pages with a near-empty text layer are flagged `needs_ocr`. */
export async function parsePdf(buffer: ArrayBuffer, fileName: string): Promise<ParsedTable> {
  const pages = await parsePdfDocument(buffer, { maxPages: Infinity });
  return buildDocumentTable(pages.map(page => ({ doc_id: fileName, source_file: fileName, location: `page ${page.page}`, text: page.blocks.map(block => block.text).join(" ").replace(/\s+/g, " ").trim(), needs_ocr: page.needsOcr ? "true" : "false" })), ["needs_ocr"]);
}
