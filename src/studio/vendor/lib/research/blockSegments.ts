// Showing one block of a source's text: where its cited span and its doubtful words are, and which
// part of the page image to mark. Pure, so the reader's behaviour can be tested without a browser.

import type { PaperPage } from "./types";

type Block = PaperPage["blocks"][number];
export interface Span {
  start: number;
  end: number;
}

export interface Segment {
  text: string;
  /** Part of the cited quote. */
  cited: boolean;
  /** Read by OCR with doubt: the engine was unsure of it, or it is a shape OCR is known to misread. */
  uncertain: boolean;
}

/** The text of `block` cut wherever its cited span or an uncertain range begins or ends. */
export function blockSegments(block: Pick<Block, "text" | "uncertain">, cited?: Span | null): Segment[] {
  const { text } = block;
  const uncertain = block.uncertain ?? [];
  const cuts = new Set<number>([0, text.length]);
  const cut = (at: number) => {
    if (at > 0 && at < text.length) cuts.add(at);
  };
  for (const [start, end] of uncertain) {
    cut(start);
    cut(end);
  }
  if (cited) {
    cut(cited.start);
    cut(cited.end);
  }
  const points = [...cuts].sort((a, b) => a - b);
  const segments: Segment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i];
    const to = points[i + 1];
    segments.push({
      text: text.slice(from, to),
      cited: !!cited && from >= cited.start && to <= cited.end,
      uncertain: uncertain.some(([start, end]) => from >= start && to <= end),
    });
  }
  return segments;
}

/**
 * The box to mark on the page for a cited span: the lines of an OCR block that the span touches, or
 * the whole block's box when the block has no line geometry (a PDF's own text layer) or no span is given.
 */
export function citedBox(block: Pick<Block, "bbox" | "lines">, cited?: Span | null): Block["bbox"] {
  if (!cited || !block.lines?.length) return block.bbox;
  const touched = block.lines.filter((line) => line.start < cited.end && line.end > cited.start);
  if (!touched.length) return block.bbox;
  const left = Math.min(...touched.map((line) => line.bbox[0]));
  const top = Math.min(...touched.map((line) => line.bbox[1]));
  const right = Math.max(...touched.map((line) => line.bbox[0] + line.bbox[2]));
  const bottom = Math.max(...touched.map((line) => line.bbox[1] + line.bbox[3]));
  return [left, top, right - left, bottom - top];
}
