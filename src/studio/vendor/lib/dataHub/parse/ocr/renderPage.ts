// Pages of a stored PDF as images for the OCR engine, rendered with PDF.js on the page's main thread
// (as the evidence preview already is). A scanned page is one picture, so drawing it is cheap; the
// time goes into reading it, which happens in the engine's own workers.

import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { localPdfOptions } from "../pdfAssets";
import { renderScale } from "./renderScale";
import { turnedSize } from "./rotation";
import { startWithin } from "./startWithin";
import type { PageRenderer, RenderedPage, RenderOptions } from "./types";

export async function openPageRenderer(bytes: ArrayBuffer): Promise<PageRenderer> {
  const task = pdfjs.getDocument({ ...localPdfOptions(), data: bytes });
  const pdf = await startWithin(task.promise, 90_000, "The PDF reader did not start. Check the connection, then try again.").catch(async (error) => {
    await task.destroy().catch(() => {});
    throw error;
  });

  return {
    pageCount: pdf.numPages,
    async renderPage(pageNumber: number, dpi: number, signal?: AbortSignal, options: RenderOptions = {}): Promise<RenderedPage> {
      signal?.throwIfAborted();
      const page = await pdf.getPage(pageNumber);
      const canvas = document.createElement("canvas");
      try {
        const base = page.getViewport({ scale: 1 });
        const turn = options.turn ?? 0;
        // The size to budget pixels for is the page as it will be drawn, which a quarter turn swaps.
        const drawn = turnedSize(base, turn);
        const viewport = page.getViewport({ scale: renderScale(drawn.width, drawn.height, dpi), rotation: (page.rotate + turn) % 360 });
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        const context = canvas.getContext("2d");
        if (!context) throw new Error("A canvas could not be created to read this page.");
        // A page with transparent areas would otherwise come out black behind the text.
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        const render = page.render({ canvas, canvasContext: context, viewport });
        const cancel = () => render.cancel();
        signal?.addEventListener("abort", cancel, { once: true });
        try {
          await render.promise;
        } finally {
          signal?.removeEventListener("abort", cancel);
        }
        signal?.throwIfAborted();
        const jpeg = options.format === "jpeg";
        const image = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The page image could not be encoded."))), jpeg ? "image/jpeg" : "image/png", jpeg ? (options.quality ?? 0.85) : undefined),
        );
        return { image, pixelsPerUnit: canvas.width / drawn.width, width: canvas.width, height: canvas.height };
      } finally {
        // Release the pixels now rather than when the garbage collector gets to them.
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup();
      }
    },
    async destroy() {
      await task.destroy();
    },
  };
}
