"use client";

// One page of a stored source PDF, rendered locally with PDF.js, with the cited line marked on it.
// The stored bytes are checked against the document's recorded hash before anything is drawn, so
// what is shown is the file the evidence was extracted from.

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { getBlobByHash } from "@/lib/dataHub/storage/opfs";
import type { ContentHash } from "@/lib/dataHub/model/types";
import { citedBox, type Span } from "@/lib/research/blockSegments";
import { BoundedSlots } from "@/lib/research/concurrency";
import { sha256 } from "@/lib/research/hash";
import type { PaperDocument, PaperPage } from "@/lib/research/types";

const previews = new BoundedSlots(2);
// Page geometry is stored at scale 1; drawing larger keeps text sharp when the pane is wide.
const SCALE = 1.6;

interface Rendered {
  key: string;
  state: "done" | "error";
  text: string;
}

export function PdfPagePreview({
  document,
  pageNumber,
  page,
  highlightBlockId,
  highlightSpan,
}: {
  document: PaperDocument;
  pageNumber: number;
  page?: PaperPage;
  highlightBlockId?: string;
  /** The cited span within that block: an OCR block marks just the lines it touches, not the whole paragraph. */
  highlightSpan?: Span;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  // Primitives, not the span object: the caller makes a new one on every render.
  const spanStart = highlightSpan?.start;
  const spanEnd = highlightSpan?.end;
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const key = `${document.id}:${pageNumber}:${highlightBlockId ?? ""}:${spanStart ?? ""}-${spanEnd ?? ""}:${page ? "geometry" : "plain"}`;
  const current = rendered?.key === key ? rendered : null;

  useEffect(() => {
    if (!document.blobHash) return;
    let cancelled = false;
    let task: { destroy: () => Promise<void> } | undefined;
    const abort = new AbortController();
    void previews
      .run(async () => {
        try {
          const blob = await getBlobByHash(document.projectId, document.blobHash as ContentHash);
          if (!blob) throw new Error("Source PDF bytes are unavailable. Reattach the original PDF.");
          const bytes = await blob.arrayBuffer();
          if ((await sha256(new Uint8Array(bytes))) !== document.hash) throw new Error("Source PDF hash mismatch.");
          if (cancelled) return;
          const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
          const { localPdfOptions } = await import("@/lib/dataHub/parse/pdfAssets");
          const loading = pdfjs.getDocument({ ...localPdfOptions(), data: bytes });
          task = loading;
          const pdf = await loading.promise;
          const source = await pdf.getPage(pageNumber);
          if (cancelled || !canvas.current) return;
          const viewport = source.getViewport({ scale: SCALE });
          const context = canvas.current.getContext("2d");
          if (!context) throw new Error("Source page canvas is unavailable.");
          canvas.current.width = viewport.width;
          canvas.current.height = viewport.height;
          await source.render({ canvas: canvas.current, canvasContext: context, viewport }).promise;
          const block = highlightBlockId ? page?.blocks.find((item) => item.id === highlightBlockId) : undefined;
          const span = spanStart !== undefined && spanEnd !== undefined ? { start: spanStart, end: spanEnd } : undefined;
          const box = block ? citedBox(block, span) : undefined;
          // A block that was typed in, or a model's text that could not be placed, has no place on the page to mark.
          const placed = !!box && box[2] > 0 && box[3] > 0;
          if (box && placed) {
            context.fillStyle = "rgba(255,190,0,0.3)";
            context.fillRect(...(box.map((value) => value * SCALE) as [number, number, number, number]));
          }
          if (!cancelled) {
            setRendered({
              key,
              state: "done",
              text: placed ? "The highlighted line on this page contains the cited quote." : block ? "The cited text could not be placed on this page, so nothing is highlighted." : "Rendered from the stored PDF.",
            });
          }
        } finally {
          await task?.destroy();
        }
      }, abort.signal)
      .catch((error: unknown) => {
        if (!cancelled) setRendered({ key, state: "error", text: error instanceof Error ? error.message : "The source page could not be rendered." });
      });
    return () => {
      cancelled = true;
      abort.abort();
      void task?.destroy();
    };
  }, [document, pageNumber, page, highlightBlockId, spanStart, spanEnd, key]);

  if (!document.blobHash) {
    return (
      <p className="rounded-[9px] border border-border bg-foreground/[0.03] px-3 py-2.5 text-[12px] leading-relaxed text-muted-foreground">
        The original page image is unavailable for this source. The extracted text is what was analyzed.
      </p>
    );
  }

  return (
    <div>
      <p role="status" className={current?.state === "error" ? "mb-2 text-[12px] text-hub-danger" : "mb-2 flex items-center gap-1.5 text-[12px] text-muted-foreground"}>
        {!current && <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />}
        {current?.text ?? "Loading source page…"}
      </p>
      <canvas
        ref={canvas}
        aria-label={`Source PDF page ${pageNumber}`}
        className={current?.state === "done" ? "h-auto w-full rounded-[7px] border border-border bg-white shadow-sm" : "hidden"}
      />
    </div>
  );
}
