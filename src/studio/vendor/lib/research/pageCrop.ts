// Which part of a page to show to let someone check one cited value against the page. Pure, so the
// geometry can be tested without a browser.

import { citedBox, type Span } from "./blockSegments";
import type { PaperPage } from "./types";

type Block = PaperPage["blocks"][number];
export type Region = [number, number, number, number];

export interface CropOptions {
  /** How far to show beyond the cited line on each side, in page units. */
  marginX?: number;
  /** ... and above and below it, as a share of the line's height (at least `minMarginY`). */
  marginYLines?: number;
  minMarginY?: number;
  /** The narrowest the region may be, so a short cited word still shows some of the line around it. */
  minWidth?: number;
}

/**
 * The region of the page around the line a value was read from: the cited line (or the whole block
 * when it has no line geometry), with room around it, kept inside the page. Null when the block has
 * no place on the page (a block that was typed in, or a model's text that could not be placed).
 */
export function cropRegion(block: Pick<Block, "bbox" | "lines">, span: Span | null, page: Pick<PaperPage, "width" | "height">, options: CropOptions = {}): Region | null {
  const { marginX = 14, marginYLines = 0.5, minMarginY = 6, minWidth = 220 } = options;
  const [x, y, w, h] = citedBox(block, span);
  if (!(w > 0) || !(h > 0)) return null;
  const marginY = Math.max(minMarginY, h * marginYLines);
  let left = x - marginX;
  let right = x + w + marginX;
  if (right - left < minWidth) {
    const extra = (minWidth - (right - left)) / 2;
    left -= extra;
    right += extra;
  }
  left = Math.max(0, left);
  right = Math.min(page.width, right);
  const top = Math.max(0, y - marginY);
  const bottom = Math.min(page.height, y + h + marginY);
  if (right <= left || bottom <= top) return null;
  return [left, top, right - left, bottom - top];
}

/** True when the cited span touches text that was marked doubtful (OCR was unsure of it, or two readings disagreed). */
export function touchesDoubt(block: Pick<Block, "uncertain">, span: Span): boolean {
  return (block.uncertain ?? []).some(([start, end]) => start < span.end && end > span.start);
}
