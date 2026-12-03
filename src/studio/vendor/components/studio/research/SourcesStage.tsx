"use client";

// Stage 1 — Sources. Collect the papers for one reproduction, say what each one is (the primary
// paper, a supplement of it, or a reference) and start the analysis. The left column is the
// material; the right column answers "can I analyze yet, and what will be sent where".
//
// Sources are parsed locally as they arrive. Only the text of included sources is sent to the
// configured provider, and only when Analyze is chosen. The one exception is a picture of a page,
// which goes to the provider only when it is allowed in Settings and a person has confirmed the pages.

import { useState, type DragEvent } from "react";
import { ArrowRight, FileSearch, FileUp, Link2, Loader2, ScanText, Sparkles, Trash2, Type, Upload, X } from "lucide-react";
import type { Job } from "@/lib/jobs/types";
import type { IngestOutcome } from "@/lib/research/ingestion/files";
import { RESEARCH_LIMITS } from "@/lib/research/limits";
import { ocrLanguageLabel, writeOcrPreferences } from "@/lib/research/ocrPreferences";
import { requestOpenView } from "@/lib/studioNavigation";
import type { PaperAssignment, PaperDocument } from "@/lib/research/types";
import { cn } from "@/lib/utils";
import { Callout, HubButton, Hint, IconButton, SectionLabel, Tag, TypeBadge } from "../datahub/ui/hub";
import { formatBytes, formatCompact, plural } from "../datahub/ui/format";
import { Card, Caution, CheckItem, CheckMark, FileButton, Meter, PageColumn, SectionHeader, SelectField, Switch, TextInput, inputClass } from "./kit";
import { documentStatusMeta, formatDateTime, sourceBadge } from "./labels";
import { useOcrPreferences } from "./useOcrPreferences";
import type { AssignableRole, ResearchController } from "./useResearch";

const MIB = 1024 * 1024;

const EXTRACTION_STAGES: { id: string; label: string; detail: string }[] = [
  { id: "inventory", label: "Inventory", detail: "experiments and their tasks" },
  { id: "architecture", label: "Architecture", detail: "input shape and operation graph" },
  { id: "training", label: "Training", detail: "optimizer and training settings" },
  { id: "data", label: "Data", detail: "dataset, protocol and evaluation" },
  { id: "figures", label: "Figures", detail: "figure intents from captions" },
];

const ROLE_HELP: Record<AssignableRole, string> = {
  primary: "The paper being reproduced.",
  supplement: "Fills gaps in the primary paper.",
  reference: "Context only; never supplies settings.",
};

const isActive = (job: Job | undefined): boolean => !!job && (job.state === "queued" || job.state === "running");

/** What the "Last import" card says about one file. `live` is the source as it is now: OCR may have run since the import. */
function importNote(outcome: IngestOutcome, live: PaperDocument | undefined): string {
  const reused = "already in this project; the stored copy was reused";
  const ocr = (live ?? outcome.document)?.ocr;
  const start = outcome.duplicate ? reused : "parsed";
  if (ocr && ocr.pending > 0) return `${start}; ${plural(ocr.pending, "page")} ${ocr.pending === 1 ? "is a scanned image and needs" : "are scanned images and need"} OCR`;
  if (ocr && ocr.read > 0) return `${start}; ${plural(ocr.read, "page")} read by OCR`;
  return outcome.duplicate ? reused : "parsed and ready";
}

export function SourcesStage({ r }: { r: ResearchController }) {
  const session = r.session!;
  const locked = r.busy || !!r.activeJob;
  const rows = session.assignments.map((assignment) => ({ assignment, source: r.documents.find((item) => item.id === assignment.documentId) }));
  const totalBytes = rows.reduce((sum, row) => sum + (row.source?.size ?? 0), 0);
  const totalPages = rows.reduce((sum, row) => sum + (row.source?.pageCount ?? 0), 0);
  const included = rows.filter((row) => row.assignment.included);
  const primaries = included.filter((row) => row.assignment.role === "primary");
  const primary = primaries.length === 1 ? primaries[0].source : undefined;
  const reading = included.filter((row) => isActive(r.ocrJobs[row.assignment.documentId]));
  const waiting = included.filter((row) => (row.source?.ocr?.pending ?? 0) > 0 && !isActive(r.ocrJobs[row.assignment.documentId]));
  const analyzing = r.activeJob?.kind === "extract";
  const currentStage = analyzing ? EXTRACTION_STAGES.find((stage) => r.activeJob?.progress.stage?.includes(` · ${stage.id}`))?.id : undefined;

  return (
    <PageColumn>
      <div className="grid items-start gap-6 @5xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-5">
          <div>
            <SectionLabel>Research session</SectionLabel>
            <input
              key={session.id}
              aria-label="Research title"
              defaultValue={session.title}
              maxLength={300}
              onBlur={(event) => r.renameSession(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              className="mt-1 w-full rounded-md border border-transparent bg-transparent px-1.5 py-0.5 font-display text-[22px] font-semibold tracking-tight text-foreground outline-none transition-colors hover:border-border focus:border-primary/60 focus:bg-background -ml-1.5"
            />
            <p className="mt-1 text-[12px] text-muted-foreground">
              Reproduces one primary paper · started {formatDateTime(session.createdAt)}
            </p>
          </div>

          <AddSources r={r} locked={locked} totalBytes={totalBytes} totalPages={totalPages} count={rows.length} />

          {r.outcomes.length > 0 && (
            <Card className="px-4 py-3">
              <div className="flex items-center gap-2">
                <SectionLabel>Last import</SectionLabel>
                <span className="flex-1" />
                <button type="button" aria-label="Dismiss import results" onClick={r.dismissOutcomes} className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:text-foreground">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <ul className="mt-1.5 space-y-1">
                {r.outcomes.map((outcome, index) => (
                  <li key={index} className="flex items-start gap-2 text-[12.5px]">
                    <CheckMark state={outcome.error ? "warn" : "done"} className="mt-[1px]" />
                    <span className="min-w-0 break-words">
                      <span className="font-medium text-foreground">{outcome.filename}</span>
                      <span className={outcome.error ? "text-hub-danger" : "text-muted-foreground"}>
                        {": "}
                        {outcome.error ?? importNote(outcome, r.documents.find((item) => item.id === outcome.document?.id))}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <section aria-label="Sources in this session">
            <SectionHeader
              title="Sources"
              count={rows.length ? `${included.length} of ${rows.length} included` : undefined}
              description={
                rows.length ? "Choose exactly one primary paper. Supplements complete it; references give context and never supply this experiment's settings." : undefined
              }
            />
            {r.spec && rows.length > 0 && (
              <Hint className="mt-3">
                Changing a role or what is included detaches the current specification until you analyze again. Stage results that still match are reused, not re-requested.
              </Hint>
            )}
            {rows.length === 0 ? (
              <div className="mt-3 rounded-[12px] border border-dashed border-border px-6 py-9 text-center">
                <p className="font-display text-[14px] font-semibold text-foreground">No sources yet</p>
                <p className="mx-auto mt-1 max-w-[52ch] text-[12.5px] leading-relaxed text-muted-foreground">
                  Add the paper you want to reproduce first, then its supplementary material. To skip analysis, use Import in the header.
                </p>
              </div>
            ) : (
              <ul className="mt-3 space-y-2">
                {rows.map(({ assignment, source }) => (
                  <SourceRow key={assignment.documentId} r={r} assignment={assignment} source={source} primary={primary} locked={locked} />
                ))}
              </ul>
            )}
          </section>
        </div>

        <aside aria-label="Analysis" className="space-y-4 @5xl:sticky @5xl:top-6">
          <Card className="p-4">
            <SectionLabel>Analysis</SectionLabel>
            <ul className="mt-3 space-y-3">
              <CheckItem
                state={included.length ? "done" : "todo"}
                title={included.length ? `${plural(included.length, "source")} included` : "Add at least one source"}
                detail={rows.length > included.length ? `${plural(rows.length - included.length, "source")} excluded from analysis` : undefined}
              />
              <CheckItem
                state={primaries.length === 1 ? "done" : included.length ? "warn" : "todo"}
                title="Exactly one primary paper"
                detail={primaries.length === 1 ? (primary?.title ?? "Selected") : primaries.length ? `${primaries.length} are marked primary, keep one` : "None selected yet"}
              />
              {reading.length > 0 && (
                <CheckItem
                  state="busy"
                  title={`Reading the scanned pages of ${plural(reading.length, "source")}`}
                  detail="OCR runs on this device. Analysis can start when it is done."
                  action={
                    <HubButton size="sm" variant="outline" onClick={r.cancel}>
                      Cancel
                    </HubButton>
                  }
                />
              )}
              {waiting.length > 0 && (
                <CheckItem
                  state="warn"
                  title={`${plural(waiting.length, "source")} with scanned pages not read yet`}
                  detail="Run OCR on them, type the text of the pages you need (Inspect text, then Edit text), or exclude the source."
                  action={
                    <HubButton
                      size="sm"
                      variant="outline"
                      disabled={locked || waiting.every((row) => !row.source?.blobHash)}
                      onClick={() => {
                        for (const row of waiting) if (row.source?.blobHash) r.runOcr(row.source);
                      }}
                    >
                      <ScanText aria-hidden className="h-3 w-3" />
                      Run OCR on {waiting.length === 1 ? "it" : waiting.length}
                    </HubButton>
                  }
                />
              )}
              <CheckItem
                state={r.provider.ready && !r.provider.currencyBudget ? "done" : "warn"}
                title="AI provider"
                detail={
                  r.provider.currencyBudget
                    ? "A currency budget is set. Research cannot price this connection, remove the ceiling and rely on the request and token caps."
                    : r.provider.ready
                      ? `${r.provider.label} · ${r.provider.model}`
                      : "No model or key is configured. Saved stage results can still be reused."
                }
              />
            </ul>

            <HubButton size="sm" className="mt-3" onClick={r.openProviderSettings}>
              Provider settings
            </HubButton>

            {r.usage && (
              <div className="mt-4 space-y-2.5 border-t border-border pt-3.5">
                <Meter label="Requests" value={r.usage.requests} max={r.usage.maxRequests} display={`${r.usage.requests} / ${r.usage.maxRequests}`} />
                <Meter label="Tokens" value={r.usage.tokens} max={r.usage.maxTokens} display={`${formatCompact(r.usage.tokens)} / ${formatCompact(r.usage.maxTokens)}`} />
                <p className="text-[11px] leading-snug text-muted-foreground">
                  {r.provider.local ? "A model on this machine: its requests are counted here, and not capped." : "This session\u2019s budget. Each request is reserved before it is sent; analysis stops at the cap rather than guess a cost."}
                </p>
              </div>
            )}

            <HubButton
              variant="gradient"
              size="lg"
              className="mt-4 w-full"
              disabled={locked || primaries.length !== 1}
              onClick={r.analyze}
            >
              {analyzing && <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />}
              Analyze sources
            </HubButton>
            <p className="mt-2 text-[11.5px] leading-snug text-muted-foreground">
              Sends the text of the included sources to {r.provider.ready ? r.provider.label : "the provider configured in Settings"}. Keys stay out of project files and exports.
            </p>
            {r.provider.shareImages && (
              <p className="mt-2 text-[11.5px] leading-snug text-muted-foreground">
                Page images are allowed in Settings, so a picture of a page can also be sent, but only when you choose <span className="font-medium text-foreground/90">Read with a model</span> and your provider for chosen pages, and confirm.
              </p>
            )}
          </Card>

          <Card className="p-4">
            <SectionLabel right={analyzing ? "running" : undefined}>What analysis reads</SectionLabel>
            <ol className="mt-3 space-y-2">
              {EXTRACTION_STAGES.map((stage, index) => (
                <li key={stage.id} className="flex items-baseline gap-2.5 text-[12.5px]">
                  {currentStage === stage.id ? (
                    <Loader2 aria-hidden className="h-3 w-3 shrink-0 translate-y-[2px] animate-spin text-primary" />
                  ) : (
                    <span aria-hidden className="w-3 shrink-0 text-center font-mono text-[10.5px] text-muted-foreground/70">
                      {index + 1}
                    </span>
                  )}
                  <span className={cn("font-medium", currentStage === stage.id ? "text-primary" : "text-foreground/90")}>{stage.label}</span>
                  <span className="min-w-0 text-[11.5px] text-muted-foreground">{stage.detail}</span>
                </li>
              ))}
            </ol>
            <p className="mt-3 border-t border-border pt-3 text-[11.5px] leading-snug text-muted-foreground">
              Every extracted value must quote its source exactly. Each completed stage is saved, so a retry continues instead of starting over.
            </p>
          </Card>

          {r.spec && (
            <Callout
              tone="accent"
              actions={
                <HubButton size="sm" variant="solid" onClick={() => r.setStage("Review")}>
                  Open review
                  <ArrowRight aria-hidden className="h-3 w-3" />
                </HubButton>
              }
            >
              Specification r{r.spec.revision} is ready.
            </Callout>
          )}
        </aside>
      </div>
    </PageColumn>
  );
}

function AddSources({ r, locked, totalBytes, totalPages, count }: { r: ResearchController; locked: boolean; totalBytes: number; totalPages: number; count: number }) {
  const [dragging, setDragging] = useState(false);
  const [arxiv, setArxiv] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualTitle, setManualTitle] = useState("");
  const [manualText, setManualText] = useState("");
  // Shared with Settings → Research: changing it on either screen changes it on both.
  const preferences = useOcrPreferences();
  const autoOcr = preferences.auto;
  const changeAutoOcr = (auto: boolean) => writeOcrPreferences({ ...preferences, auto });

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (!locked) r.addFiles(Array.from(event.dataTransfer.files));
  };
  const fetchArxiv = async () => {
    if (!arxiv.trim() || locked) return;
    if (await r.fetchArxiv(arxiv)) setArxiv("");
  };
  const addManual = async () => {
    if (await r.addManualText(manualTitle, manualText)) {
      setManualTitle("");
      setManualText("");
      setManualOpen(false);
    }
  };

  return (
    <Card className="overflow-hidden">
      <div className="grid gap-px bg-border @3xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div
          onDragOver={(event) => {
            event.preventDefault();
            if (!locked) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn("flex flex-col items-center justify-center gap-2 bg-card px-5 py-7 text-center transition-colors", dragging && "bg-primary/[0.07]")}
        >
          <span className={cn("grid h-10 w-10 place-items-center rounded-[11px] bg-primary/10 text-primary transition-transform", dragging && "scale-110")}>
            <Upload aria-hidden className="h-[18px] w-[18px]" />
          </span>
          <p className="font-display text-[14px] font-semibold text-foreground">{dragging ? "Drop to add" : "Drop PDFs here"}</p>
          <p className="max-w-[40ch] text-[12px] leading-relaxed text-muted-foreground">The paper and its supplementary material. Files are parsed on this device, and scanned pages are read here with OCR.</p>
          <FileButton label="Choose PDFs" accept=".pdf,application/pdf" multiple disabled={locked} onFiles={r.addFiles} variant="solid">
            <FileUp aria-hidden className="h-3 w-3" />
            Choose PDFs
          </FileButton>
        </div>

        <div className="flex flex-col justify-center gap-3 bg-card px-5 py-6">
          <div>
            <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-foreground">
              <Link2 aria-hidden className="h-3.5 w-3.5 text-primary" />
              From arXiv
            </p>
            <div className="mt-2 flex gap-2">
              <TextInput
                aria-label="arXiv identifier or URL"
                placeholder="arXiv ID or abstract/PDF URL"
                value={arxiv}
                disabled={locked}
                onChange={(event) => setArxiv(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void fetchArxiv();
                }}
                className="font-mono text-[12px]"
              />
              <HubButton disabled={!arxiv.trim() || locked} onClick={() => void fetchArxiv()}>
                Fetch arXiv
              </HubButton>
            </div>
            <p className="mt-1.5 text-[11.5px] leading-snug text-muted-foreground">The exact version that is downloaded is recorded with the source.</p>
          </div>
          <button
            type="button"
            aria-expanded={manualOpen}
            onClick={() => setManualOpen(!manualOpen)}
            className="flex items-center gap-1.5 self-start text-[12px] font-medium text-primary hover:underline"
          >
            <Type aria-hidden className="h-3.5 w-3.5" />
            Paste text as a separate source
          </button>
        </div>
      </div>

      {manualOpen && (
        <div className="space-y-2 border-t border-border bg-card px-5 py-4">
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            For text that has no PDF, such as a page copied from elsewhere. The pasted text becomes its own source, and quotes from it are labelled as manually supplied evidence. A scanned PDF is read with OCR instead.
          </p>
          <TextInput aria-label="Manual source title" placeholder="Paper and page reference" value={manualTitle} onChange={(event) => setManualTitle(event.target.value)} />
          <textarea
            aria-label="Supplied source text"
            placeholder="Paste source text. Separate paragraphs with a blank line."
            value={manualText}
            onChange={(event) => setManualText(event.target.value)}
            className={cn(inputClass, "h-auto min-h-32 resize-y py-2 leading-relaxed")}
          />
          <div className="flex items-center gap-2">
            <HubButton variant="solid" disabled={locked || !manualText.trim()} onClick={() => void addManual()}>
              Add supplied text
            </HubButton>
            <span className="font-mono text-[10.5px] text-muted-foreground">{manualText.length.toLocaleString()} / 100,000 characters</span>
          </div>
        </div>
      )}

      <div className="grid gap-x-6 gap-y-3 border-t border-border bg-card px-5 py-3.5 @2xl:grid-cols-3">
        <Meter label="Sources" value={count} max={RESEARCH_LIMITS.documents} display={`${count} / ${RESEARCH_LIMITS.documents}`} />
        <Meter label="Pages" value={totalPages} max={RESEARCH_LIMITS.sessionPages} display={`${totalPages} / ${RESEARCH_LIMITS.sessionPages}`} />
        <Meter
          label="Size"
          value={totalBytes}
          max={RESEARCH_LIMITS.sourceBytes}
          display={`${formatBytes(totalBytes)} / ${Math.round(RESEARCH_LIMITS.sourceBytes / MIB)} MB`}
        />
      </div>
      <p className="border-t border-border bg-card px-5 py-2 text-[11px] text-muted-foreground">
        Up to {Math.round(RESEARCH_LIMITS.pdfBytes / MIB)} MB and {RESEARCH_LIMITS.documentPages} pages per PDF.
      </p>
      <div className="flex items-start gap-2.5 border-t border-border bg-card px-5 py-3">
        <Switch checked={autoOcr} label="Read scanned pages automatically" onChange={changeAutoOcr} />
        <p className="min-w-0 text-[11.5px] leading-snug text-muted-foreground">
          <span className="font-medium text-foreground/90">Read scanned pages automatically.</span> OCR runs on this device and nothing is sent anywhere. The first run loads the OCR engine (about 5 MB, then kept by the browser). Reading{" "}
          {preferences.languages.map(ocrLanguageLabel).join(" + ")};{" "}
          <button type="button" onClick={() => requestOpenView({ view: "settings", tab: "research" })} className="font-medium text-primary hover:underline">
            change the languages in Settings
          </button>
          .
        </p>
      </div>
    </Card>
  );
}

/** Progress while a source's scanned pages are being read, and the way to start (or resume) reading them. */
function OcrControls({ r, source, locked }: { r: ResearchController; source: PaperDocument | undefined; locked: boolean }) {
  if (!source) return null;
  const job = r.ocrJobs[source.id];
  const pending = source.ocr?.pending ?? 0;

  if (job && isActive(job)) {
    const { done, total, stage } = job.progress;
    return (
      <div role="status" className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
        <span className="flex items-center gap-1.5 text-foreground/90">
          <Loader2 aria-hidden className="h-3 w-3 animate-spin text-primary" />
          {stage ?? "Reading scanned pages"}
        </span>
        {total ? (
          <span className="font-mono text-[11px] text-muted-foreground">
            {Math.min(done, total)} / {total} pages
          </span>
        ) : null}
        <button type="button" onClick={r.cancel} className="font-medium text-primary hover:underline">
          Cancel
        </button>
      </div>
    );
  }

  const stored = !!source.blobHash;
  const viaModel = (job?.input as { mode?: string } | undefined)?.mode === "vision";
  // A source that has scanned pages, or has had them, can have them read by a model as well.
  const offersModel = source.source !== "manual" && stored && !!source.ocr;
  return (
    <>
      {job?.state === "failed" && (
        <Caution className="mt-1 text-[11.5px]">
          {viaModel ? "Reading with a model stopped" : "OCR stopped"}: {job.error?.message ?? "it could not finish."} Pages already read are kept.
        </Caution>
      )}
      {(pending > 0 || offersModel) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {pending > 0 && (
            <HubButton size="sm" variant="outline" disabled={locked || !stored} onClick={() => r.runOcr(source)}>
              <ScanText aria-hidden className="h-3 w-3" />
              Run OCR
            </HubButton>
          )}
          {offersModel && (
            <HubButton size="sm" variant="outline" disabled={locked} onClick={() => r.askVision(source)} title="Have chosen pages read by a model: your AI provider, or one that keeps them on this computer. Asks first.">
              <Sparkles aria-hidden className="h-3 w-3" />
              Read with a model…
            </HubButton>
          )}
          {pending > 0 && (
            <span className="text-[11.5px] leading-snug text-muted-foreground">
              {stored
                ? "OCR reads them on this device. Pages already read are kept."
                : "The original PDF is not stored in this browser, so its scanned pages cannot be read. Add the PDF again, or type their text (Inspect text, then Edit text)."}
            </span>
          )}
        </div>
      )}
    </>
  );
}

function SourceRow({
  r,
  assignment,
  source,
  primary,
  locked,
}: {
  r: ResearchController;
  assignment: PaperAssignment;
  source: PaperDocument | undefined;
  primary: PaperDocument | undefined;
  locked: boolean;
}) {
  const name = source?.filename ?? assignment.documentId;
  const status = source ? documentStatusMeta(source.status) : null;
  const isPrimary = assignment.role === "primary";
  const unlinked = assignment.role === "supplement" && !(assignment.parentId && primary);
  const roleNote =
    assignment.role === "supplement" && primary && assignment.parentId
      ? `Supplements “${primary.title}”.`
      : assignment.role === "comparison"
        ? "Comparison papers are not part of a reproduction."
        : ROLE_HELP[assignment.role];

  return (
    <li
      className={cn(
        "relative grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3.5 gap-y-3 rounded-[12px] border bg-card/70 px-4 py-3.5 @3xl:grid-cols-[auto_minmax(0,1fr)_190px_auto]",
        isPrimary && assignment.included ? "border-primary/45" : "border-border",
        !assignment.included && "opacity-60",
      )}
    >
      {isPrimary && assignment.included && <span aria-hidden className="hub-gradient absolute inset-y-3 left-0 w-[3px] rounded-r-full" />}
      <div className="flex items-center gap-3 pt-0.5">
        <Switch checked={assignment.included} disabled={locked} label={`Include ${name}`} title={assignment.included ? "Included in analysis" : "Excluded from analysis"} onChange={(checked) => r.setIncluded(assignment.documentId, checked)} />
        <TypeBadge label={source ? sourceBadge(source.source) : "?"} size={28} tone={source?.source === "manual" ? "neutral" : "accent"} />
      </div>

      <div className="min-w-0">
        <p className="truncate text-[13.5px] font-semibold leading-snug text-foreground" title={source?.title}>
          {source?.title ?? "Source record unavailable"}
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-muted-foreground">
          <span className="max-w-full truncate">{name}</span>
          {source && (
            <>
              <span aria-hidden>·</span>
              <span>{plural(source.pageCount, "page")}</span>
              <span aria-hidden>·</span>
              <span>{formatBytes(source.size)}</span>
            </>
          )}
          {source?.arxivId && <Tag tone="accent">arXiv {source.arxivId}</Tag>}
          {status && source?.status !== "ready" && <Tag tone={status.tone}>{status.label}</Tag>}
          {source?.ocr && source.ocr.meanConfidence !== undefined && <Tag tone="accent">OCR {Math.round(source.ocr.meanConfidence)}%</Tag>}
          {source?.ocr?.vision ? <Tag tone="accent">AI read · {plural(source.ocr.vision, "page")}</Tag> : null}
          {source?.ocr?.edited ? <Tag tone="neutral">corrected · {plural(source.ocr.edited, "page")}</Tag> : null}
        </p>
        {source && source.authors.length > 0 && (
          <p className="mt-1 truncate text-[11.5px] text-muted-foreground" title={source.authors.join(", ")}>
            {source.authors.slice(0, 4).join(", ")}
            {source.authors.length > 4 ? ` +${source.authors.length - 4}` : ""}
          </p>
        )}
        {source?.diagnostics.map((diagnostic) => (
          <Caution key={diagnostic} className="mt-1 text-[11.5px]">
            {diagnostic}
          </Caution>
        ))}
        <OcrControls r={r} source={source} locked={locked} />
      </div>

      <div className="col-start-2 min-w-0 @3xl:col-start-3">
        <SelectField
          size="sm"
          aria-label={`Role of ${name}`}
          className="w-full"
          value={assignment.role}
          disabled={locked}
          onChange={(event) => r.setRole(assignment.documentId, event.target.value as AssignableRole)}
        >
          <option value="primary">Primary</option>
          <option value="supplement">Supplement</option>
          <option value="reference">Reference</option>
          {assignment.role === "comparison" && (
            <option value="comparison" disabled>
              Comparison
            </option>
          )}
        </SelectField>
        {unlinked ? (
          <Caution className="mt-1 text-[11px]">Not linked yet, choose the primary paper.</Caution>
        ) : (
          <p className="mt-1 text-[11px] leading-snug text-muted-foreground">{roleNote}</p>
        )}
      </div>

      <div className="col-start-2 flex items-center gap-1.5 @3xl:col-start-4">
        {source && (
          <HubButton size="sm" variant="outline" onClick={() => r.inspectDocument(source)}>
            <FileSearch aria-hidden className="h-3 w-3" />
            Inspect text
          </HubButton>
        )}
        <IconButton aria-label={`Remove ${name} from this session`} title="Remove from this session" disabled={locked} onClick={() => r.removeSource(assignment.documentId)}>
          <Trash2 className="h-3.5 w-3.5" />
        </IconButton>
      </div>
    </li>
  );
}
