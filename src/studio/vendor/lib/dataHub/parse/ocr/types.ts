import type { RawBlock } from "./ocrBlocks";
import type { QuarterTurn } from "./rotation";

/** What reading one page image returns. */
export interface OcrRecognition {
  blocks: RawBlock[];
  /** Engine's own page confidence, 0-100. */
  confidence: number;
  /** The engine's version string, as the engine reports it. */
  version: string;
}

/**
 * A text recogniser for page images. The research module only depends on this, so another engine
 * (a local server, an on-device model) can stand in for tesseract.js without touching the rest.
 */
export interface OcrEngine {
  readonly id: string;
  readonly languages: string[];
  /** How many pages can be read at once. */
  readonly workers: number;
  recognize(image: Blob): Promise<OcrRecognition>;
  dispose(): Promise<void>;
}

/** A page rendered for reading. */
export interface RenderedPage {
  image: Blob;
  /** Pixels of `image` per page unit (the units of every box in a PaperPage). */
  pixelsPerUnit: number;
  width: number;
  height: number;
}

export interface RenderOptions {
  /** Turn the page image clockwise before it is returned; the page's own /Rotate is applied first. */
  turn?: QuarterTurn;
  /** PNG (the default) for reading by the engine, JPEG for sending a page to a model. */
  format?: "png" | "jpeg";
  /** JPEG quality, 0-1. */
  quality?: number;
}

export interface PageRenderer {
  readonly pageCount: number;
  renderPage(pageNumber: number, dpi: number, signal?: AbortSignal, options?: RenderOptions): Promise<RenderedPage>;
  destroy(): Promise<void>;
}
