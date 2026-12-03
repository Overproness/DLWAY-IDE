// What a model's reading of a page becomes: blocks of the page, each marked as read by a model, with
// the boxes borrowed from the local OCR reading and the numbers that reading does not contain marked
// as doubtful. No network and no storage in here, so every rule can be tested on plain objects.
//
// The model is told to transcribe, and its text is stored as it answered (evidence quotes the stored
// text). Its text is still a second reading of a picture, so a number in it is trusted only as far as
// the other reading agrees with it. A model can also "fix" what it reads, and a fixed digit looks just
// as right as a read one, so a number the local engine did not see is exactly the one to look at.

import { mergeRanges, suspectNumericRanges, type PaperBlock } from "@/lib/dataHub/parse/ocr/ocrBlocks";
import type { PaperPage } from "../types";
import { isDuplicateText } from "./ocrPages";

type Range = [number, number];
type Box = PaperBlock["bbox"];

/** What a model answers for a page with nothing on it, and what it writes for text it could not read. */
export const BLANK_PAGE = /^\[blank page\]\.?$/i;
export const ILLEGIBLE = "[illegible]";

/** The paragraphs of a transcription, separated by blank lines. A blank page has none. */
export function transcriptionParagraphs(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed || BLANK_PAGE.test(trimmed)) return [];
  return trimmed
    .split(/\n[ \t]*\n+/)
    .map((paragraph) => paragraph.replace(/[ \t]+$/gm, "").trim())
    .filter(Boolean);
}

// A number as it appears in a paper: 64, 0.001, 1e-3, 2.5E-05, 10^-3, 85.3%. Optionally signed, with a
// decimal point or comma. Letters stuck to a number (a unit, an index) are not part of it.
const NUMBER = /(?<![\p{L}\p{N}_.])[-+−–]?\d+(?:[.,]\d+)*(?:[eE][-+−–]?\d+)?(?![\p{L}\p{N}_])/gu;

/** A number in one canonical spelling, so that "1E-3", "1e−3" and "1e-3" are the same number to compare. */
export function normalizeNumber(token: string): string {
  return token.toLowerCase().replace(/[−–]/g, "-").replace(/^\+/, "").replace(/,/g, ".");
}

/** The numbers of `text`, each with where it is. */
export function numbersIn(text: string): { value: string; start: number; end: number }[] {
  return [...text.matchAll(NUMBER)].map((match) => ({ value: normalizeNumber(match[0]), start: match.index!, end: match.index! + match[0].length }));
}

export interface Agreement {
  /** The ranges of the model's text to double-check. */
  uncertain: Range[];
  /** Numbers in the model's text that there was a local reading to compare with. */
  numbers: number;
  /** Of those, the ones the local reading does not contain. */
  differing: number;
}

/**
 * The numbers of the model's `paragraph` that the local reading of the page does not contain, the
 * places it could not read, and the shapes OCR is known to misread. Without a local reading there is
 * nothing to compare numbers with, so none are marked for differing (the page as a whole is still
 * read from an image, which is what puts its values up for review).
 */
export function compareWithLocal(paragraph: string, local: string | null): Agreement {
  const ranges: Range[] = [];
  let at = paragraph.indexOf(ILLEGIBLE);
  while (at !== -1) {
    ranges.push([at, at + ILLEGIBLE.length]);
    at = paragraph.indexOf(ILLEGIBLE, at + ILLEGIBLE.length);
  }
  ranges.push(...suspectNumericRanges(paragraph));
  let numbers = 0;
  let differing = 0;
  if (local && local.trim()) {
    // A number counts as seen as often as the local reading has it: the same number can be misread once and right once.
    const available = new Map<string, number>();
    for (const { value } of numbersIn(local)) available.set(value, (available.get(value) ?? 0) + 1);
    for (const { value, start, end } of numbersIn(paragraph)) {
      numbers++;
      const left = available.get(value) ?? 0;
      if (left > 0) available.set(value, left - 1);
      else {
        differing++;
        ranges.push([start, end]);
      }
    }
  }
  return { uncertain: mergeRanges(ranges), numbers, differing };
}

const words = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** How much of `part` is in `whole`, from 0 to 1, by words. */
function containment(part: string[], whole: Set<string>): number {
  if (!part.length) return 0;
  return part.filter((word) => whole.has(word)).length / part.length;
}

function union(boxes: Box[]): Box {
  const left = Math.min(...boxes.map((box) => box[0]));
  const top = Math.min(...boxes.map((box) => box[1]));
  const right = Math.max(...boxes.map((box) => box[0] + box[2]));
  const bottom = Math.max(...boxes.map((box) => box[1] + box[3]));
  return [left, top, right - left, bottom - top];
}

/** A box with no area: a block that could not be placed on the page image. */
export const NO_BOX: Box = [0, 0, 0, 0];
export const hasBox = (box: Box): boolean => box[2] > 0 && box[3] > 0;

/**
 * Where on the page a paragraph of the model's text is, taken from the local reading. The engine
 * groups lines into paragraphs of its own and a model's paragraphs are cut differently, so the lines
 * are what is matched when a local block has them: the local lines whose words are mostly in the
 * paragraph (so one line of a long local paragraph gets that line's box, and a paragraph the model
 * joined gets the box of every line it contains), or failing that the one local line or block that
 * shares most of its words with it.
 */
export function borrowBox(paragraph: string, localBlocks: readonly Pick<PaperBlock, "text" | "bbox" | "lines">[]): Box {
  const own = new Set(words(paragraph));
  if (!own.size || !localBlocks.length) return NO_BOX;
  const candidates = localBlocks.flatMap((block) => (block.lines?.length ? block.lines.map((line) => ({ text: block.text.slice(line.start, line.end), bbox: line.bbox })) : [{ text: block.text, bbox: block.bbox }]));
  const inside = candidates.filter((candidate) => {
    const w = words(candidate.text);
    return w.length >= 2 && containment(w, own) >= 0.7;
  });
  if (inside.length) return union(inside.map((candidate) => candidate.bbox));
  let best: { box: Box; score: number } | null = null;
  for (const candidate of candidates) {
    const theirs = words(candidate.text);
    const shared = theirs.filter((word) => own.has(word)).length;
    // How much of the smaller of the two is shared, so a short paragraph inside a long block still finds it.
    const score = shared / Math.max(1, Math.min(own.size, theirs.length));
    if (shared >= 2 && score >= 0.5 && (!best || score > best.score)) best = { box: candidate.bbox, score };
  }
  return best ? best.box : NO_BOX;
}

export interface VisionRunInfo {
  provider: string;
  model: string;
  at: number;
}

/** The text of the local reading of a page: its OCR blocks, or failing those whatever text the page has. Null when there is none. */
export function localReadingText(page: PaperPage): string | null {
  const ocr = page.blocks.filter((block) => block.origin === "ocr");
  const blocks = ocr.length ? ocr : page.blocks.filter((block) => !block.origin);
  const text = blocks.map((block) => block.text).join("\n\n").trim();
  return text || null;
}

/**
 * `page` with the model's `transcription` as its text. What a local reading, an earlier model reading
 * or a correction left on the page is replaced; the stamped text of a page that is a scan stays, and
 * what the model read that the stamp already says is left out, as for a local reading.
 */
export function applyVisionReading(page: PaperPage, transcription: string, info: VisionRunInfo): PaperPage {
  const local = localReadingText(page);
  // Where things are on the page comes from the local reading; a page with none is placed by whatever has a box.
  const ocrBlocks = page.blocks.filter((block) => block.origin === "ocr");
  const placed = ocrBlocks.length ? ocrBlocks : page.blocks.filter((block) => hasBox(block.bbox));
  const kept = page.scan?.reason === "scan" ? page.blocks.filter((block) => !block.origin) : [];
  const blocks: PaperBlock[] = [];
  let numbers = 0;
  let differing = 0;
  for (const paragraph of transcriptionParagraphs(transcription)) {
    if (kept.some((known) => isDuplicateText(paragraph, known.text))) continue;
    const agreement = compareWithLocal(paragraph, local);
    numbers += agreement.numbers;
    differing += agreement.differing;
    const block: PaperBlock = { id: `p${page.page}-v${blocks.length}`, text: paragraph, bbox: borrowBox(paragraph, placed), origin: "vision" };
    if (agreement.uncertain.length) block.uncertain = agreement.uncertain;
    blocks.push(block);
  }
  const { editedAt: _editedAt, ...rest } = page;
  void _editedAt;
  return {
    ...rest,
    blocks: [...kept, ...blocks],
    needsOcr: false,
    vision: { ...info, numbers, differing },
    warnings: [blocks.length ? "Read from the page image by a model; check numbers and symbols against the page." : "The model found no text on this page."],
  };
}
