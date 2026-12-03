"use client";

// The line of the page a value was read from, cut out of the page image, so it can be checked in
// the list without opening the reader. Shows nothing when the page image is not stored or the quote
// has no place on the page, and says why in a line.

import { useEffect, useRef, useState } from "react";
import { citedBox } from "@/lib/research/blockSegments";
import { cropRegion, touchesDoubt } from "@/lib/research/pageCrop";
import { drawPageRegion } from "@/lib/research/pageImage";
import { loadPages } from "@/lib/research/storage";
import type { EvidenceRef, PaperDocument, PaperPage } from "@/lib/research/types";

// A source's pages are read once for all the values in a list, not once for each.
const pagesOf = new Map<string, Promise<PaperPage[]>>();
function pagesFor(document: PaperDocument): Promise<PaperPage[]> {
  const key = `${document.id}:${document.parsedHash ?? ""}`;
  let pages = pagesOf.get(key);
  if (!pages) {
    if (pagesOf.size >= 6) pagesOf.delete(pagesOf.keys().next().value as string);
    pages = loadPages(document);
    pagesOf.set(key, pages);
    pages.catch(() => pagesOf.delete(key));
  }
  return pages;
}

type State = { key: string; kind: "done"; doubtful: boolean } | { key: string; kind: "none" | "error"; note: string };

export function PageCrop({ document, evidence, onDoubt }: { document: PaperDocument | undefined; evidence: EvidenceRef; onDoubt?: (doubtful: boolean) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<State | null>(null);
  const key = `${document?.id}:${document?.parsedHash}:${evidence.page}:${evidence.blockId}:${evidence.start}-${evidence.end}`;
  const current = state?.key === key ? state : null;

  useEffect(() => {
    if (!document) return;
    const abort = new AbortController();
    void (async () => {
      try {
        const pages = await pagesFor(document);
        const page = pages.find((item) => item.page === evidence.page);
        const block = page?.blocks.find((item) => item.id === evidence.blockId);
        if (!page || !block) return setState({ key, kind: "none", note: "This quote is no longer in the stored text of the page." });
        const span = block.text.slice(evidence.start, evidence.end) === evidence.quote ? { start: evidence.start, end: evidence.end } : null;
        const doubtful = !!span && touchesDoubt(block, span);
        onDoubt?.(doubtful);
        if (!document.blobHash) return setState({ key, kind: "none", note: "The original PDF is not stored in this browser, so there is no page image to show." });
        const region = cropRegion(block, span, page);
        if (!region || !canvas.current) return setState({ key, kind: "none", note: "This quote could not be placed on the page image. Open the page to look for it." });
        await drawPageRegion(document, evidence.page, region, canvas.current, { mark: citedBox(block, span), signal: abort.signal });
        if (!abort.signal.aborted) setState({ key, kind: "done", doubtful });
      } catch (error) {
        if (!abort.signal.aborted) setState({ key, kind: "error", note: error instanceof Error ? error.message : "The page could not be drawn." });
      }
    })();
    return () => abort.abort();
    // `onDoubt` is a callback of the caller's and is not a reason to draw again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [document, evidence.page, evidence.blockId, evidence.start, evidence.end, evidence.quote, key]);

  if (!document) return null;
  return (
    <div>
      {/* The canvas stays mounted so it can be drawn on; it is shown once there is something on it. */}
      <canvas
        ref={canvas}
        aria-label={`Page ${evidence.page}, the line this value was read from`}
        className={current?.kind === "done" ? "block h-auto max-w-full rounded-[6px] border border-border bg-white" : "hidden"}
      />
      {!current && <p className="text-[11px] text-muted-foreground">Loading the page…</p>}
      {current && current.kind !== "done" && <p className={current.kind === "error" ? "text-[11px] text-hub-danger" : "text-[11px] text-muted-foreground"}>{current.note}</p>}
    </div>
  );
}
