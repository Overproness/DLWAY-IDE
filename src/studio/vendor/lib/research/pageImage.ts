// Drawing a part of a stored source's page, to put a value beside the picture it was read from.
//
// The PDF is checked against its recorded hash once, opened once, and kept open for a short while so
// that a list of values from the same paper does not open it again for each one. Everything here is
// for the browser; PDF.js is imported when first needed.

import { getBlobByHash } from "@/lib/dataHub/storage/opfs";
import type { ContentHash } from "@/lib/dataHub/model/types";
import { BoundedSlots } from "./concurrency";
import { sha256 } from "./hash";
import type { Region } from "./pageCrop";
import type { PaperDocument } from "./types";

/** The part of PDF.js's document that is used. */
interface PdfHandle {
  getPage(number: number): Promise<{
    getViewport(options: { scale: number }): { width: number; height: number };
    render(options: { canvas: HTMLCanvasElement; canvasContext: CanvasRenderingContext2D; viewport: unknown; transform?: number[] }): { promise: Promise<void> };
  }>;
  destroy(): Promise<void>;
}

interface Open {
  pdf: Promise<PdfHandle>;
  idle?: ReturnType<typeof setTimeout>;
  users: number;
}

const IDLE_MS = 20_000;
const open = new Map<string, Open>();
const slots = new BoundedSlots(1);

async function openPdf(document: PaperDocument): Promise<PdfHandle> {
  if (!document.blobHash) throw new Error("The original PDF is not stored in this browser.");
  const blob = await getBlobByHash(document.projectId, document.blobHash as ContentHash);
  if (!blob) throw new Error("Source PDF bytes are unavailable. Reattach the original PDF.");
  const bytes = await blob.arrayBuffer();
  if ((await sha256(new Uint8Array(bytes))) !== document.hash) throw new Error("Source PDF hash mismatch.");
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { localPdfOptions } = await import("@/lib/dataHub/parse/pdfAssets");
  const task = pdfjs.getDocument({ ...localPdfOptions(), data: bytes });
  const pdf = await task.promise;
  return { getPage: (number) => pdf.getPage(number) as ReturnType<PdfHandle["getPage"]>, destroy: () => task.destroy() };
}

/** Runs `work` with the document's PDF open, and lets it close a little after the last use. */
async function withPdf<T>(document: PaperDocument, work: (pdf: PdfHandle) => Promise<T>): Promise<T> {
  const key = `${document.id}:${document.hash}`;
  let entry = open.get(key);
  if (!entry) {
    entry = { pdf: openPdf(document), users: 0 };
    open.set(key, entry);
    // A PDF that could not be opened is not kept: the next try opens it again.
    entry.pdf.catch(() => open.delete(key));
  }
  const current = entry;
  clearTimeout(current.idle);
  current.users++;
  try {
    return await work(await current.pdf);
  } finally {
    current.users--;
    if (!current.users) {
      current.idle = setTimeout(() => {
        if (open.get(key) === current && !current.users) {
          open.delete(key);
          void current.pdf.then((pdf) => pdf.destroy()).catch(() => {});
        }
      }, IDLE_MS);
    }
  }
}

/**
 * Draws `region` (in page units) of a page onto `canvas` at `scale` pixels per unit, with `mark` (a
 * box in page units) tinted. Reads one at a time, so a long list of values does not render at once.
 */
export function drawPageRegion(document: PaperDocument, pageNumber: number, region: Region, canvas: HTMLCanvasElement, options: { scale?: number; mark?: Region; signal?: AbortSignal } = {}): Promise<void> {
  const scale = options.scale ?? 2;
  return slots.run(
    () =>
      withPdf(document, async (pdf) => {
        options.signal?.throwIfAborted();
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale });
        const context = canvas.getContext("2d");
        if (!context) throw new Error("The page picture could not be drawn.");
        canvas.width = Math.max(1, Math.ceil(region[2] * scale));
        canvas.height = Math.max(1, Math.ceil(region[3] * scale));
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        // The page is drawn shifted so that the region's corner is the canvas's corner.
        await page.render({ canvas, canvasContext: context, viewport, transform: [1, 0, 0, 1, -region[0] * scale, -region[1] * scale] }).promise;
        options.signal?.throwIfAborted();
        if (options.mark) {
          context.fillStyle = "rgba(255,190,0,0.3)";
          context.fillRect((options.mark[0] - region[0]) * scale, (options.mark[1] - region[1]) * scale, options.mark[2] * scale, options.mark[3] * scale);
        }
      }),
    options.signal,
  );
}
