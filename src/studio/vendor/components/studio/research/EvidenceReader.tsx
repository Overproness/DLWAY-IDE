"use client";

// The evidence reader: a pane docked beside the current stage that shows where a claim comes from.
// For a claim it lists the cited spans, shows the quote, and puts the cited line back in its page —
// as extracted text and, when the PDF bytes are stored, on the rendered page. Opened from a source
// instead, it pages through that source's extracted text. Either way the page stepper reads the
// rest of the document, so a quote can be checked against its surroundings.

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { blockSegments } from "@/lib/research/blockSegments";
import { loadPages } from "@/lib/research/storage";
import type { EvidenceRef, PaperDocument, PaperPage } from "@/lib/research/types";
import { cn } from "@/lib/utils";
import { IconButton, Pill, SectionLabel, Segmented, Tag, TypeBadge } from "../datahub/ui/hub";
import { CopyButton } from "./kit";
import { shortHash, sourceBadge } from "./labels";
import { PageTextEditor } from "./PageTextEditor";
import { PageTools } from "./PageTools";
import { PdfPagePreview } from "./PdfPagePreview";
import type { ReaderRequest, ResearchController } from "./useResearch";

type Loaded = { pages: PaperPage[] } | { error: string };

/** Text read by OCR that the engine was unsure of, or in a shape OCR is known to misread. */
const UNCERTAIN_MARK = "underline decoration-hub-warn decoration-wavy underline-offset-[3px]";
const UNCERTAIN_TITLE = "OCR was not sure of this. Check it against the page.";

const METHOD_LABEL: Record<EvidenceRef["method"], string> = {
  text: "extracted text",
  manual: "supplied text",
  ocr: "OCR",
  vision: "vision",
};

export function EvidenceReader({
  request,
  documents,
  onClose,
  r,
}: {
  request: ReaderRequest;
  documents: PaperDocument[];
  onClose: () => void;
  /** What the page tools act through: reading a page again, saving a correction. */
  r: ResearchController;
}) {
  const [index, setIndex] = useState(0);
  const [tab, setTab] = useState<"text" | "pdf">("text");
  // Paging away from the cited page is per evidence item; choosing another item returns to its page.
  const [browse, setBrowse] = useState<{ index: number; page: number } | null>(null);
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  // The page whose text is being corrected, if any: paging away ends it.
  const [editing, setEditing] = useState<number | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const cited = useRef<HTMLParagraphElement>(null);

  const ref = request.kind === "evidence" ? request.refs[Math.min(index, request.refs.length - 1)] : null;
  const documentId = request.kind === "evidence" ? ref!.documentId : request.documentId;
  const document = documents.find((item) => item.id === documentId);
  // A source's pages are read again whenever they are stored again (an OCR reading, a correction).
  const loadKey = document ? `${document.id}:${document.parsedHash ?? ""}` : documentId;
  const entry = loaded[loadKey];
  const pages = entry && "pages" in entry ? entry.pages : null;
  const pageNumber = browse?.index === index ? browse.page : (ref?.page ?? 1);
  const pageCount = pages?.length || document?.pageCount || 1;
  const page = pages?.find((item) => item.page === pageNumber);
  const onCitedPage = !!ref && pageNumber === ref.page;
  const citedBlock = onCitedPage ? page?.blocks.find((block) => block.id === ref.blockId) : undefined;
  // Offsets address the original block text; when they do not select the stored quote, the quote
  // is still shown but nothing in the page text is marked.
  const offsetsMatch = !!citedBlock && !!ref && citedBlock.text.slice(ref.start, ref.end) === ref.quote;

  useEffect(() => {
    closeButton.current?.focus();
  }, []);

  useEffect(() => {
    if (!document || loaded[loadKey]) return;
    let stopped = false;
    loadPages(document)
      .then((value) => {
        if (!stopped) setLoaded((current) => ({ ...current, [loadKey]: { pages: value } }));
      })
      .catch((error: unknown) => {
        if (!stopped) setLoaded((current) => ({ ...current, [loadKey]: { error: error instanceof Error ? error.message : "Source text is unavailable." } }));
      });
    return () => {
      stopped = true;
    };
  }, [document, loaded, loadKey]);

  // Bring the cited line to the middle of the pane. Scrolling the pane itself, not scrollIntoView,
  // which would also move every clipped ancestor of the Studio layout.
  useEffect(() => {
    const line = cited.current;
    const box = scroller.current;
    if (tab !== "text" || !line || !box) return;
    const top = line.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    box.scrollTop = Math.max(0, top - box.clientHeight / 2 + line.offsetHeight / 2);
  }, [tab, citedBlock?.id, index]);

  const goToPage = (next: number) => setBrowse({ index, page: Math.max(1, Math.min(pageCount, next)) });
  const correcting = editing === pageNumber && !!page;

  return (
    <aside
      aria-label="Source evidence"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      className="flex w-[440px] shrink-0 flex-col border-l border-border bg-background max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-20 max-lg:w-[min(100%,480px)] max-lg:shadow-2xl xl:w-[500px]"
    >
      <header className="flex items-start gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <SectionLabel>{request.kind === "evidence" ? "Source evidence" : "Source text"}</SectionLabel>
          <h2 className="mt-0.5 truncate font-display text-[14.5px] font-semibold text-foreground" title={request.label}>
            {request.label}
          </h2>
        </div>
        <IconButton ref={closeButton} onClick={onClose} aria-label="Close" title="Close (Esc)">
          <X className="h-3.5 w-3.5" />
        </IconButton>
      </header>

      {request.kind === "evidence" && request.refs.length > 1 && (
        <nav aria-label="Cited spans" className="flex flex-wrap gap-1.5 border-b border-border px-4 py-2.5">
          {request.refs.map((item, position) => (
            <Pill key={position} size="sm" active={position === index} aria-pressed={position === index} onClick={() => setIndex(position)}>
              <span className="font-mono">{position + 1}</span>
              <span>p. {item.page}</span>
            </Pill>
          ))}
        </nav>
      )}

      {!document ? (
        <div className="px-4 py-4">
          <p role="alert" className="mb-3 text-[12.5px] text-hub-danger">
            Source document is unavailable.
          </p>
          {ref && <Quote text={ref.quote} />}
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2.5 border-b border-border px-4 py-2.5">
            <TypeBadge label={sourceBadge(document.source)} size={24} tone={document.source === "manual" ? "neutral" : "accent"} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[12.5px] font-medium text-foreground" title={document.filename}>
                {document.filename}
              </p>
              <p className="font-mono text-[10.5px] text-muted-foreground">
                page {pageNumber} of {pageCount}
                {ref && onCitedPage ? ` · ${METHOD_LABEL[ref.method]}` : ""}
              </p>
            </div>
            <IconButton aria-label="Previous page" title="Previous page" disabled={pageNumber <= 1} onClick={() => goToPage(pageNumber - 1)}>
              <ChevronLeft className="h-3.5 w-3.5" />
            </IconButton>
            <IconButton aria-label="Next page" title="Next page" disabled={pageNumber >= pageCount} onClick={() => goToPage(pageNumber + 1)}>
              <ChevronRight className="h-3.5 w-3.5" />
            </IconButton>
          </div>

          {page && (
            <PageTools
              key={`${document.id}:${page.page}:${document.parsedHash ?? ""}`}
              r={r}
              document={document}
              page={page}
              onEdit={() => {
                setTab("text");
                setEditing(page.page);
              }}
            />
          )}

          <div className="flex items-center gap-2 px-4 pt-3">
            <Segmented
              size="sm"
              value={tab}
              onChange={setTab}
              options={[
                { value: "text", label: "Extracted text" },
                { value: "pdf", label: "Original PDF page", disabled: !document.blobHash, title: document.blobHash ? undefined : "The PDF bytes are not stored for this source" },
              ]}
            />
            {ref && !onCitedPage && (
              <button type="button" className="text-[11.5px] font-medium text-primary hover:underline" onClick={() => setBrowse(null)}>
                Back to cited page {ref.page}
              </button>
            )}
          </div>

          {/* The quote stays put while the page under it scrolls. */}
          {ref && (
            <div className="px-4 pt-3">
              <Quote text={ref.quote} />
            </div>
          )}

          <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            {tab === "pdf" ? (
              <PdfPagePreview
                document={document}
                pageNumber={pageNumber}
                page={page}
                highlightBlockId={onCitedPage ? ref?.blockId : undefined}
                highlightSpan={onCitedPage && ref && offsetsMatch ? { start: ref.start, end: ref.end } : undefined}
              />
            ) : correcting && page ? (
              <PageTextEditor
                key={`${document.id}:${page.page}`}
                page={page}
                busy={r.busy}
                onCancel={() => setEditing(null)}
                onSave={(edits) => {
                  void r.editPage(document.id, page.page, edits).then((saved) => {
                    if (saved) setEditing(null);
                  });
                }}
              />
            ) : entry && "error" in entry ? (
              <p role="alert" className="text-[12.5px] leading-relaxed text-hub-danger">
                {entry.error}
              </p>
            ) : !pages ? (
              <p className="text-[12.5px] text-muted-foreground">Loading source text…</p>
            ) : !page || page.blocks.length === 0 ? (
              <p className="text-[12.5px] text-muted-foreground">
                {page?.needsOcr
                  ? "This page is a scanned image with no text yet. Run OCR on this source in Sources, paste its text as a separate source, or exclude it."
                  : page?.ocr
                    ? "OCR found no text on this page."
                    : "No extracted text on this page."}
              </p>
            ) : (
              <div className="space-y-0.5 text-[12.5px] leading-relaxed text-foreground/85">
                {page.blocks.map((block) => {
                  const isCited = block.id === citedBlock?.id;
                  return (
                    <p key={block.id} ref={isCited ? cited : undefined} className={cn("whitespace-pre-wrap break-words rounded-[5px] px-1.5", isCited && "bg-primary/[0.08] py-1 text-foreground")}>
                      {block.origin === "ocr" && (
                        <span className="mr-1.5 font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground" title="Read from the page image by OCR">
                          {block.confidence === undefined ? "OCR layer" : `OCR ${Math.round(block.confidence)}%`}
                        </span>
                      )}
                      {block.origin === "vision" && (
                        <span className="mr-1.5 font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground" title="Read from the page image by a model">
                          AI read
                        </span>
                      )}
                      {block.origin === "manual" && (
                        <span className="mr-1.5 font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground" title="Typed or corrected by hand">
                          typed
                        </span>
                      )}
                      {blockSegments(block, isCited && offsetsMatch ? { start: ref!.start, end: ref!.end } : null).map((segment, position) => {
                        const doubt = segment.uncertain ? UNCERTAIN_MARK : undefined;
                        return segment.cited ? (
                          <mark key={position} className={cn("rounded-[3px] bg-hub-warn/40 px-0.5 text-foreground", doubt)} title={segment.uncertain ? UNCERTAIN_TITLE : undefined}>
                            {segment.text}
                          </mark>
                        ) : segment.uncertain ? (
                          <span key={position} className={doubt} title={UNCERTAIN_TITLE}>
                            {segment.text}
                          </span>
                        ) : (
                          segment.text
                        );
                      })}
                    </p>
                  );
                })}
              </div>
            )}
          </div>

          <footer className="space-y-1 border-t border-border px-4 py-2.5">
            {page?.warnings[0] && <p className="text-[11px] leading-snug text-muted-foreground">{page.warnings[0]}</p>}
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground/80">Source SHA-256</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-foreground/80" title={ref?.documentHash ?? document.hash}>
                {shortHash(ref?.documentHash ?? document.hash, 24)}
              </span>
              {document.arxivId && <Tag tone="accent">arXiv {document.arxivId}</Tag>}
              <CopyButton text={ref?.documentHash ?? document.hash} label="Copy source hash" />
            </div>
          </footer>
        </>
      )}
    </aside>
  );
}

function Quote({ text }: { text: string }) {
  return (
    <figure className="rounded-[9px] border border-primary/30 bg-primary/[0.05] px-3 py-2.5">
      <figcaption className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/80">Cited quote</figcaption>
      <blockquote className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-[13px] leading-relaxed text-foreground">“{text}”</blockquote>
    </figure>
  );
}
