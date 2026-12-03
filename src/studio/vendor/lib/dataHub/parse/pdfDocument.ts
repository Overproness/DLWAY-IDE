import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PaperPage } from "@/lib/research/types";
import { localPdfOptions } from './pdfAssets';
import { analyzeOperators, classifyPage, textQuality, type PageScan, type ScanReason } from "./ocr/scanMetrics";

const SCAN_WARNING: Record<ScanReason, string> = {
  "no-text": "No usable text layer; read this page with OCR or exclude it.",
  scan: "This page is a scanned image with little real text; read it with OCR.",
  garbled: "The text layer of this page is garbled; read the page with OCR.",
  "hidden-text": "This page is a scanned image with an OCR text layer made elsewhere; read it with OCR, and check its numbers against the page.",
};
const round = (value: number) => Math.round(value * 100) / 100;

/** How much of a page its pictures cover, and their resolution; zero when the drawing operators cannot be read. */
async function measurePictures(page: { getOperatorList(): Promise<{ fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> }> }, width: number, height: number) {
  try {
    const { fnArray, argsArray } = await page.getOperatorList();
    const { OPS } = pdfjs;
    const images = new Set<number>([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject]);
    const texts = new Set<number>([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
    return analyzeOperators(fnArray, argsArray, { save: OPS.save, restore: OPS.restore, transform: OPS.transform, images, renderingMode: OPS.setTextRenderingMode, texts }, { width, height });
  } catch {
    return { coverage: 0, dpi: undefined, invisibleText: 0 };
  }
}

export interface PositionedText { str: string; transform: number[]; width: number; height: number; hasEOL?: boolean; }
/** Keep original strings in stable blocks. Offsets never refer to normalized/dehyphenated text. */
export function orderTextItems(items: PositionedText[], width: number): PositionedText[] {
  const positioned = items.filter(item => item.str.trim());
  // Detect a central gutter; wide spanning headings remain before the columns on their row.
  const left = positioned.filter(item => item.transform[4] < width * 0.45 && item.transform[4] + item.width < width * 0.57);
  const right = positioned.filter(item => item.transform[4] > width * 0.48);
  // Two columns have a gutter that text does not cross. A one-column page with a table in the middle has text on both halves too, but its lines and cells run across the centre, and
  // reading it a half at a time would cut every row in two.
  const crossing = positioned.filter(item => item.transform[4] < width / 2 - 4 && item.transform[4] + item.width > width / 2 + 4).length;
  const twoColumns = left.length > 8 && right.length > 8 && crossing <= Math.max(3, positioned.length * 0.05) && !positioned.some(item => item.width > width * 0.75);
  return positioned.sort((a, b) => {
    const ay = a.transform[5], by = b.transform[5];
    if (twoColumns) {
      const ac = a.transform[4] > width * 0.48 ? 1 : 0;
      const bc = b.transform[4] > width * 0.48 ? 1 : 0;
      if (ac !== bc) return ac - bc;
    }
    return Math.abs(ay - by) > 3 ? by - ay : a.transform[4] - b.transform[4];
  });
}
export async function parsePdfDocument(buffer: ArrayBuffer, options: { maxPages?: number; signal?: AbortSignal; onPage?: (page: number, total: number) => void } = {}): Promise<PaperPage[]> {
  options.signal?.throwIfAborted();
  const task = pdfjs.getDocument({ ...localPdfOptions(), data: buffer, stopAtErrors: true });
  const cancel = () => { void task.destroy(); }; options.signal?.addEventListener("abort", cancel, { once: true });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > (options.maxPages ?? 200)) throw new Error(`PDF exceeds the ${options.maxPages ?? 200}-page limit.`);
    const pages: PaperPage[] = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      options.signal?.throwIfAborted(); const page = await pdf.getPage(index);
      try {
        const viewport = page.getViewport({ scale: 1 }); const content = await page.getTextContent();
        const items = orderTextItems(content.items.filter((item): item is typeof item & PositionedText => "str" in item), viewport.width);
        const blocks: PaperPage["blocks"] = [];
        // The baseline of the last piece added, to tell the pieces of one line apart from the next line.
        let baseline = Number.NaN;
        for (const item of items) {
          const y = viewport.height - item.transform[5]; const previous = blocks[blocks.length - 1];
          const size = item.height || 10;
          const gap = previous ? item.transform[4] - (previous.bbox[0] + previous.bbox[2]) : Number.POSITIVE_INFINITY;
          // Pieces on one baseline that touch or are a word space apart are one run of text (a number set as "0", ".", "798"). A column gap is far wider.
          const sameRun = previous && Math.abs(baseline - y) <= 1 && gap > -size / 2 && gap <= size * 0.35;
          if (previous && (sameRun || (Math.abs(previous.bbox[1] - y) < Math.max(3, item.height * 0.4) && item.transform[4] >= previous.bbox[0] && gap < 30))) {
            previous.text += sameRun && (gap <= size * 0.1 || /\s$/.test(previous.text) || /^\s/.test(item.str)) ? item.str : ` ${item.str}`; previous.bbox[2] = Math.max(previous.bbox[2], item.transform[4] + item.width - previous.bbox[0]);
          } else blocks.push({ id: `p${index}-b${blocks.length}`, text: item.str, bbox: [item.transform[4], y - item.height, item.width, item.height] });
          baseline = y;
        }
        const chars = blocks.reduce((n, block) => n + block.text.trim().length, 0);
        // Every page is looked at: an archive's scan can carry a long, invisible OCR layer. This costs less than reading the text did.
        const pictures = await measurePictures(page, viewport.width, viewport.height);
        const metrics = { chars, imageCoverage: pictures.coverage, textQuality: textQuality(blocks.map(block => block.text).join(" ")) };
        const reason = classifyPage({ ...metrics, invisibleText: pictures.invisibleText });
        // The invisible layer is someone's OCR of the picture, so whatever is quoted from it is checked like OCR.
        if (reason === "hidden-text") for (const block of blocks) block.origin = "ocr";
        const scan: PageScan = { ...metrics, imageCoverage: round(metrics.imageCoverage), textQuality: round(metrics.textQuality), ...(pictures.dpi ? { dpi: pictures.dpi } : {}), reason };
        const needsOcr = reason !== null;
        pages.push({ page: index, width: viewport.width, height: viewport.height, rotation: page.rotate, blocks, needsOcr, warnings: needsOcr ? [SCAN_WARNING[reason]] : ["Reading order is heuristic; inspect evidence against the page."], scan });
        options.onPage?.(index, pdf.numPages);
      } finally { page.cleanup(); }
    }
    return pages;
  } finally { options.signal?.removeEventListener("abort", cancel); await task.destroy(); }
}
