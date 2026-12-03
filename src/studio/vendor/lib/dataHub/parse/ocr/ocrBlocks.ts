// An OCR engine's page layout, as the blocks of a research source.
//
// One block per paragraph, in the order the engine read them. A block's text is its lines joined by
// single spaces and is never corrected: evidence quotes the stored text, so the stored text must be
// what the engine returned. What the engine was unsure of is recorded beside it instead, as ranges
// to double-check, and each line keeps its range and box so a cited line can be marked on the page.

import type { PaperPage } from "@/lib/research/types";
import { boxFromTurned, type QuarterTurn } from "./rotation";

export type PaperBlock = PaperPage["blocks"][number];

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The part of tesseract.js's result that is used. Its own types are a superset. */
export interface RawWord {
  text: string;
  confidence: number;
  bbox: Box;
}
export interface RawLine {
  words: RawWord[];
  bbox: Box;
}
export interface RawParagraph {
  lines: RawLine[];
  bbox: Box;
}
export interface RawBlock {
  paragraphs: RawParagraph[];
}

/** Words the engine is less sure of than this (0-100) are marked to be checked. */
export const UNCERTAIN_CONFIDENCE = 60;

type Range = [number, number];

/** Sorts ranges and joins the ones that overlap or touch. */
export function mergeRanges(ranges: Range[]): Range[] {
  const sorted = ranges.filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Range[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }
  return merged;
}

// The shapes OCR gives numbers in scientific notation when a serif font is read: a one read as a
// lowercase l, capital I or bar ("1e-3" -> "le-3"), a five as an S ("5e-4" -> "Se-4"), the e as a
// cent sign, and superscript exponents read as a quote or a digit. They are exactly the settings a
// reproduction needs, so they are flagged, not repaired: the text stays what the page was read as.
const SUSPECT_NUMBERS: RegExp[] = [
  /(?<![\p{L}\p{N}.])[lI|SsOo]e[-−–]?\d{1,3}(?![\p{L}\p{N}])/gu,
  /\d[.,]?\d*[¢€][-−–+]?\d{1,3}/gu,
  // After a word break or a digit and an x, which is how the multiplication sign of "3x10^-4" is read.
  /(?<=^|[^\p{L}\p{N}]|\d[xX])10["'”’°][-−–]?\d/gu,
  // A superscript exponent read as ordinary digits: "3x10^-4" comes back as "3x1074" or "3x 104". One digit before the x, so a size such as 1920x1080 is not one.
  /(?<![\p{L}\p{N}.])\d(?:\.\d+)?\s?[xX×]\s?10[-−–]?[1-9]\d?(?![\p{L}\p{N}]|[.,]\d)/gu,
  /(?<=\d)[lIO](?=\d)/gu,
];

/** Ranges of `text` that look like a number the engine may have misread. */
export function suspectNumericRanges(text: string): Range[] {
  const found: Range[] = [];
  for (const pattern of SUSPECT_NUMBERS) {
    for (const match of text.matchAll(pattern)) found.push([match.index!, match.index! + match[0].length]);
  }
  return mergeRanges(found);
}

const HAS_CONTENT = /[\p{L}\p{N}]/u;

export interface OcrBlocksResult {
  blocks: PaperBlock[];
  /** Mean word confidence, 0-100. */
  meanConfidence: number;
  words: number;
}

// ---- tables -----------------------------------------------------------------------------------------------------------------------------
//
// A table the engine reads as a paragraph would be one long run of words, its columns gone. A line of one is words in groups with wide gaps between them; where a block is mostly such lines,
// each group becomes a block of its own, in rows, as a PDF's text layer keeps a table's cells apart, so a number can still be read with its row and its column's heading.

type Words = RawWord[];

/** The groups of a line's words that wide gaps separate. */
function cellsOf(line: RawLine): Words[] {
  const words = line.words.filter((word) => word.text.trim());
  if (words.length < 2) return words.length ? [words] : [];
  const height = line.bbox.y1 - line.bbox.y0;
  const cells: Words[] = [[words[0]]];
  for (let i = 1; i < words.length; i++) {
    if (words[i].bbox.x0 - words[i - 1].bbox.x1 > height * 1.1) cells.push([]);
    cells[cells.length - 1].push(words[i]);
  }
  return cells;
}

const numberish = (cell: Words) => /^[-+−(]?[.\d]/.test(cell[0].text.trim());
/** A line of a table: three groups or more, or two of which one is a number. Justified prose has wide gaps now and then, not groups that are mostly numbers. */
const tabular = (cells: Words[]) => (cells.length >= 3 && cells.filter(numberish).length >= 1) || (cells.length === 2 && cells.some(numberish) && cells.every((c) => c.length <= 4));

/** The lines of a block, if it is a table: mostly lines of groups, at least two of them. */
function tableLines(block: RawBlock): RawLine[] | null {
  const lines = block.paragraphs.flatMap((paragraph) => paragraph.lines).filter((line) => line.words.some((word) => word.text.trim()));
  const rows = lines.filter((line) => tabular(cellsOf(line))).length;
  return rows >= 2 && rows * 2 >= lines.length ? [...lines].sort((a, b) => a.bbox.y0 - b.bbox.y0) : null;
}

/** A table's lines as paragraphs of one group each, in row order, every group of a row given the row's own height so that they read as one row. */
function tableParagraphs(lines: RawLine[]): RawParagraph[] {
  return lines.flatMap((line) =>
    cellsOf(line).map((cell) => {
      const bbox = { x0: cell[0].bbox.x0, x1: cell[cell.length - 1].bbox.x1, y0: line.bbox.y0, y1: line.bbox.y1 };
      return { bbox, lines: [{ bbox, words: cell }] };
    }),
  );
}

/**
 * Turns the engine's blocks into page blocks. `scale` is the rendering's pixels per page unit
 * (dpi / 72), which puts the boxes in the same units as a text layer's, so everything that draws a
 * block's box works unchanged. When the page image was turned before it was read, `turned` says by
 * how much and how big the page is as stored, and the boxes are put back into the stored page's frame.
 */
export function buildOcrBlocks(raw: RawBlock[], options: { page: number; scale: number; turned?: { by: QuarterTurn; page: { width: number; height: number } } }): OcrBlocksResult {
  const { page, scale, turned } = options;
  const toBox = (box: Box): PaperBlock["bbox"] => {
    const inImage: PaperBlock["bbox"] = [box.x0 / scale, box.y0 / scale, (box.x1 - box.x0) / scale, (box.y1 - box.y0) / scale];
    // A page that was turned to be read has its boxes in the turned frame; the stored page is not turned.
    return turned && turned.by ? boxFromTurned(inImage, turned.by, turned.page) : inImage;
  };
  const blocks: PaperBlock[] = [];
  let confidenceSum = 0;
  let words = 0;

  for (const block of raw) {
    const table = tableLines(block);
    for (const paragraph of table ? tableParagraphs(table) : block.paragraphs) {
      let text = "";
      const lines: NonNullable<PaperBlock["lines"]> = [];
      const uncertain: Range[] = [];
      let paragraphConfidence = 0;
      let paragraphWords = 0;

      for (const line of paragraph.lines) {
        const lineWords = line.words.map((word) => ({ ...word, text: word.text.trim() })).filter((word) => word.text);
        const lineText = lineWords.map((word) => word.text).join(" ");
        // Specks and rules the engine took for a character or two.
        if (!lineText || (!HAS_CONTENT.test(lineText) && lineText.length <= 3)) continue;
        if (text) text += " ";
        const start = text.length;
        for (const word of lineWords) {
          if (text.length > start) text += " ";
          const from = text.length;
          text += word.text;
          if (word.confidence < UNCERTAIN_CONFIDENCE && HAS_CONTENT.test(word.text)) uncertain.push([from, text.length]);
          confidenceSum += word.confidence;
          paragraphConfidence += word.confidence;
          paragraphWords++;
          words++;
        }
        lines.push({ start, end: text.length, bbox: toBox(line.bbox) });
      }
      if (!text) continue;

      uncertain.push(...suspectNumericRanges(text));
      const result: PaperBlock = {
        id: `p${page}-o${blocks.length}`,
        text,
        bbox: toBox(paragraph.bbox),
        origin: "ocr",
        confidence: Math.round((paragraphConfidence / paragraphWords) * 10) / 10,
        lines,
      };
      const ranges = mergeRanges(uncertain);
      if (ranges.length) result.uncertain = ranges;
      blocks.push(result);
    }
  }
  return { blocks, meanConfidence: words ? Math.round((confidenceSum / words) * 10) / 10 : 0, words };
}
