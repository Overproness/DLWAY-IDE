// Correcting the text of one page by hand, and saying how a page's text came to be. No storage in
// here, so every rule can be tested on plain objects.
//
// A correction does not touch what the PDF says: it replaces the blocks of the page that were wrong
// with blocks of origin "manual" that stay on that page, in the place of the block they correct, so a
// quote from one is still pinned to the page and highlights the same lines. That is what separates it
// from pasting text into a source of its own, which has no page to point at.

import { ocrLanguageLabel } from "../ocrPreferences";
import type { PaperPage } from "../types";

type Block = PaperPage["blocks"][number];

export const EDITED_WARNING = "Text on this page was corrected by hand. Quotes from the corrected blocks are labelled as supplied text.";
/** The most text one block may hold (the page schema's own limit). */
export const MAX_BLOCK_CHARS = 100_000;
/** A page may hold this many blocks, which is plenty for a page of paper and keeps the stored pages small. */
export const MAX_PAGE_BLOCKS = 400;

/** One block of the edited page. `id` is the block it started as, or null for a paragraph that was added. */
export interface BlockEdit {
  id: string | null;
  text: string;
}

const NO_BOX: Block["bbox"] = [0, 0, 0, 0];

/** The blocks as the editor shows them: one entry per block, to be changed, emptied (which removes it) or added to. */
export function editsFromPage(page: PaperPage): BlockEdit[] {
  return page.blocks.map((block) => ({ id: block.id, text: block.text }));
}

function nextManualIndex(page: PaperPage): number {
  let highest = -1;
  for (const block of page.blocks) {
    const match = new RegExp(`^p${page.page}-m(\\d+)$`).exec(block.id);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return highest + 1;
}

/** True when `edits` leave the page exactly as it is. */
export function isUnchanged(page: PaperPage, edits: readonly BlockEdit[]): boolean {
  return edits.length === page.blocks.length && edits.every((edit, index) => edit.id === page.blocks[index].id && edit.text === page.blocks[index].text);
}

/**
 * The page with `edits` as its blocks, in that order. A block whose text is unchanged stays as it
 * was, with its geometry, its confidence and its doubtful words. A changed block becomes a manual
 * block with the box of the block it replaces; a paragraph that was added has no box (it was not on
 * the page); a block left empty is dropped. A page that was waiting for OCR is no longer waiting once
 * it has text, since someone supplied it.
 */
export function applyPageEdit(page: PaperPage, edits: readonly BlockEdit[], at: number): PaperPage {
  const known = new Map(page.blocks.map((block) => [block.id, block]));
  let manual = nextManualIndex(page);
  const blocks: Block[] = [];
  for (const edit of edits) {
    const original = edit.id ? known.get(edit.id) : undefined;
    // Text that was not touched stays as it is, byte for byte: evidence quotes address it.
    if (original && original.text === edit.text) {
      if (original.text.trim()) blocks.push(original);
      continue;
    }
    const text = edit.text.replace(/[ \t]+$/gm, "").trim();
    if (!text) continue;
    if (text.length > MAX_BLOCK_CHARS) throw new Error(`A block of text is limited to ${MAX_BLOCK_CHARS.toLocaleString()} characters.`);
    blocks.push({ id: `p${page.page}-m${manual++}`, text, bbox: original?.bbox ?? NO_BOX, origin: "manual" });
  }
  if (blocks.length > MAX_PAGE_BLOCKS) throw new Error(`A page is limited to ${MAX_PAGE_BLOCKS} blocks of text.`);
  const needsOcr = blocks.length ? false : page.needsOcr;
  const warnings = [EDITED_WARNING, ...page.warnings.filter((warning) => warning !== EDITED_WARNING)];
  return { ...page, blocks, needsOcr, editedAt: at, warnings };
}

/** What the reader should know about how a page's text was made, as plain lines. */
export function pageStatusLines(page: PaperPage): { lines: string[]; tone: "ok" | "warn" } {
  const lines: string[] = [];
  let tone: "ok" | "warn" = "ok";
  const scan = page.scan;
  if (page.needsOcr) {
    tone = "warn";
    if (scan?.reason === "garbled") {
      lines.push(`The text layer of this page looks garbled: only ${Math.round(scan.textQuality * 100)}% of it reads as words or numbers. OCR reads the page image instead.`);
    } else if (scan?.reason === "hidden-text") {
      lines.push("This page is a scanned image with an OCR text layer made elsewhere, which can be wrong in its numbers. OCR reads the image here instead, and what is quoted is marked for review.");
    } else if (scan?.reason === "scan") {
      lines.push(`This page is a scanned image (${Math.round(scan.imageCoverage * 100)}% of it is picture) with only ${scan.chars.toLocaleString()} characters of text, such as a stamp. OCR reads the image.`);
    } else {
      lines.push("This page has no text layer: it is an image. OCR reads it.");
    }
  } else if (page.vision) {
    const { vision } = page;
    lines.push(
      `Read from the page image by ${vision.model} (${vision.provider}). ${vision.numbers ? `${vision.differing} of ${vision.numbers} numbers did not appear in the local OCR reading and are marked.` : "No numbers to compare with a local reading."}`,
    );
  } else if (page.ocr) {
    const { ocr } = page;
    const languages = ocr.languages.map(ocrLanguageLabel).join(" + ");
    lines.push(`Read by OCR (${languages}, ${Math.round(ocr.dpi)} dpi, mean confidence ${Math.round(ocr.meanConfidence)}%).`);
  } else if (scan && scan.reason === null && scan.textQuality < 0.75) {
    tone = "warn";
    lines.push(`The text layer of this page may be unreliable: ${Math.round(scan.textQuality * 100)}% of it reads as words or numbers. If it looks wrong, read the page with OCR.`);
  }
  if (page.editedAt !== undefined) lines.push("Corrected by hand.");
  return { lines, tone };
}
