// Is this PDF page a picture of text rather than text?
//
// A text layer shorter than a couple of lines is easy to call empty. The harder scans carry a real
// text layer of their own: a download banner stamped on every page of an IEEE or JSTOR scan, or the
// leftovers of an old scanner's OCR. Most scan archives (JSTOR, archive.org, Google Books) go further
// and lay a whole OCR reading, drawn invisibly, over the page picture: long, plausible, and often wrong in
// its numbers. So the page is also measured by how much of it is picture, whether its text is drawn at
// all, and whether the text it does have reads as text. All of this is pure arithmetic over what PDF.js
// already reports (text items and the page's drawing operators), so it runs in the parse worker
// and renders nothing.

import type { PaperPage } from "@/lib/research/types";

export type PageScan = NonNullable<PaperPage["scan"]>;
export type ScanReason = NonNullable<PageScan["reason"]>;

/** A page with fewer characters than this has no usable text layer. */
export const MIN_TEXT_CHARS = 20;
/** Share of the page covered by pictures from which a short text layer is taken to be a stamp on a scan. */
export const SCAN_COVERAGE = 0.85;
/** A short text layer on a page that is all picture is a stamp; from this much text it is not. */
export const SCAN_MAX_CHARS = 1500;
/** From this share of its text drawn invisibly, a full-page picture's text is a machine reading of the picture. */
export const HIDDEN_TEXT_SHARE = 0.9;
/** Below this share of word-like tokens the text layer is taken to be garbage. */
export const MIN_TEXT_QUALITY = 0.5;

/** The scale at which a page is read when its picture resolution is unknown. */
export const DEFAULT_OCR_DPI = 300;
export const MIN_OCR_DPI = 150;
export const MAX_OCR_DPI = 300;

/** The resolution to render a page at for reading: the scan's own, because upsampling adds nothing. */
export function ocrDpi(scan: Pick<PageScan, "dpi"> | undefined): number {
  const dpi = scan?.dpi ?? DEFAULT_OCR_DPI;
  return Math.min(MAX_OCR_DPI, Math.max(MIN_OCR_DPI, Math.round(dpi)));
}

export function classifyPage(metrics: Pick<PageScan, "chars" | "imageCoverage" | "textQuality"> & { invisibleText?: number }): ScanReason | null {
  if (metrics.chars < MIN_TEXT_CHARS) return "no-text";
  if ((metrics.invisibleText ?? 0) >= HIDDEN_TEXT_SHARE && metrics.imageCoverage >= SCAN_COVERAGE) return "hidden-text";
  if (metrics.textQuality < MIN_TEXT_QUALITY) return "garbled";
  if (metrics.imageCoverage >= SCAN_COVERAGE && metrics.chars < SCAN_MAX_CHARS) return "scan";
  return null;
}

/* ---------------- text quality ---------------- */

// Replacement and private-use characters, and control characters other than whitespace: what a font
// with a missing or wrong ToUnicode map produces.
const BAD_CHAR = /[�-\u0000-\u0008\u000B\u000C\u000E-\u001F]/;
// Not shared with BAD_CHAR: a global regex remembers where its last match ended.
const BAD_CHARS = new RegExp(BAD_CHAR.source, "g");
const NON_LATIN = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;
const VOWEL = /[aeiouyàáâãäåæèéêëìíîïòóôõöøùúûüýÿœ]/i;

function isWordLike(token: string): boolean {
  if (BAD_CHAR.test(token)) return false;
  const letters = token.replace(/[^\p{L}]/gu, "");
  if (letters.length < 4 || NON_LATIN.test(letters)) return true;
  if (VOWEL.test(letters)) return true;
  // Acronyms and their plurals (CNN, LSTM, CNNs) are words in a paper.
  return letters === letters.toUpperCase() || /^[A-Z]+s$/.test(letters);
}

/**
 * The share of a page's tokens that read as words or numbers, from 0 to 1. A page with too few
 * tokens to tell words from junk is judged on its bad characters alone; the length rule already
 * covers the nearly empty ones.
 */
export function textQuality(text: string): number {
  const tokens = text.split(/\s+/).filter(Boolean);
  const characters = text.replace(/\s+/g, "").length;
  const bad = (text.match(BAD_CHARS) ?? []).length;
  // Replacement and private-use characters are garbage however little text there is.
  const badQuality = Math.max(0, 1 - 3 * (bad / Math.max(1, characters)));
  if (tokens.length < 8) return badQuality;
  let good = 0;
  let singleLetters = 0;
  for (const token of tokens) {
    if (isWordLike(token)) good++;
    if (/^\p{L}$/u.test(token)) singleLetters++;
  }
  const quality = Math.min(good / tokens.length, badQuality);
  // A text layer that spells words out one letter at a time ("T h e  m o d e l") is not readable either.
  const spelledOut = tokens.length >= 20 && singleLetters / tokens.length > 0.6;
  return Math.max(0, spelledOut ? Math.min(quality, 0.3) : quality);
}

/* ---------------- pictures ---------------- */

type Matrix = [number, number, number, number, number, number];

/** `current · next`, with matrices written [a b c d e f] as canvas and PDF.js do. */
function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

/** The operator codes the walk needs, from PDF.js's `OPS`. */
export interface OperatorCodes {
  save: number;
  restore: number;
  transform: number;
  /** Operators that paint one picture into the unit square of the current matrix. */
  images: ReadonlySet<number>;
  /** The operator that sets how text is painted (3 means not at all), and the operators that show text. */
  renderingMode?: number;
  texts?: ReadonlySet<number>;
}

/** The number of glyphs a show-text operator was given; the spacing numbers between them are not glyphs. */
function glyphCount(args: unknown): number {
  if (!Array.isArray(args)) return 0;
  const glyphs = args.find(Array.isArray) as unknown[] | undefined;
  return glyphs ? glyphs.filter((glyph) => typeof glyph !== "number").length : 0;
}

function pixelWidth(args: unknown): number | undefined {
  if (!Array.isArray(args)) return undefined;
  // paintImageXObject: [id, width, height]. Inline images and masks carry an object instead.
  if (typeof args[1] === "number") return args[1];
  const data = args[0] as { width?: unknown } | undefined;
  return typeof data?.width === "number" ? data.width : undefined;
}

/**
 * How much of the page its pictures cover (0 to 1), the resolution of the largest one, and the share
 * of its glyphs that are painted invisibly. A picture is the unit square under the current matrix, so
 * its drawn size follows from the matrices that were applied before it; overlaps and pictures running
 * off the page are clamped, not subtracted.
 */
export function analyzeOperators(
  fnArray: ArrayLike<number>,
  argsArray: ArrayLike<unknown>,
  codes: OperatorCodes,
  page: { width: number; height: number },
): { coverage: number; dpi?: number; invisibleText: number } {
  let matrix: Matrix = [1, 0, 0, 1, 0, 0];
  const saved: { matrix: Matrix; mode: number }[] = [];
  // how text is painted is part of the graphics state that q and Q keep and restore
  let mode = 0;
  let glyphs = 0;
  let invisible = 0;
  let area = 0;
  let largest = 0;
  let dpi: number | undefined;
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    if (fn === codes.save) saved.push({ matrix, mode });
    else if (fn === codes.restore) ({ matrix, mode } = saved.pop() ?? { matrix, mode });
    else if (fn === codes.renderingMode) mode = Number((argsArray[i] as unknown[] | undefined)?.[0] ?? 0);
    else if (codes.texts?.has(fn)) {
      const count = glyphCount(argsArray[i]);
      glyphs += count;
      if (mode === 3) invisible += count;
    } else if (fn === codes.transform) {
      const args = argsArray[i];
      if (Array.isArray(args) && args.length >= 6) matrix = multiply(matrix, args.slice(0, 6) as Matrix);
    } else if (codes.images.has(fn)) {
      const drawn = Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]);
      area += drawn;
      const width = pixelWidth(argsArray[i]);
      const drawnWidth = Math.hypot(matrix[0], matrix[1]);
      if (drawn > largest && width && drawnWidth > 0) {
        largest = drawn;
        dpi = width / (drawnWidth / 72);
      }
    }
  }
  const pageArea = page.width * page.height;
  return { coverage: pageArea > 0 ? Math.min(1, area / pageArea) : 0, dpi: dpi && Number.isFinite(dpi) ? Math.round(dpi) : undefined, invisibleText: glyphs ? invisible / glyphs : 0 };
}
