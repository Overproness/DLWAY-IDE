"use client";

// Reading chosen pages with a model, and asking first. Three readers: the user's AI provider (a picture of each page, not the PDF, goes through DLWAY's server to it, so only when page
// images are allowed in Settings), a vision model on a server on this computer (the browser calls it itself), and a small OCR model run in this browser. The last two keep the page on the
// device. Whichever it is, the dialog says what happens and what it costs, and the person confirms.

import { useEffect, useMemo, useState } from "react";
import { Sparkles } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { getAISettings } from "@/lib/account-store";
import { pageReadingEstimate } from "@/lib/ai/client";
import { QUARTER_TURNS, type QuarterTurn } from "@/lib/dataHub/parse/ocr/rotation";
import { localReadingText } from "@/lib/research/ingestion/visionPages";
import { loadPages } from "@/lib/research/storage";
import { RESEARCH_LIMITS } from "@/lib/research/limits";
import type { PaperDocument, PaperPage } from "@/lib/research/types";
import { requestOpenView } from "@/lib/studioNavigation";
import type { PageReaderKind } from "@/lib/research/ingestion/localReaders";
import { GLM_OCR } from "@/lib/research/ingestion/glmModel";
import { useLocalModelName, useLocalModelOrigin } from "../ai/useLocalModel";
import { readNetworkReader } from "@/lib/research/networkReaderSettings";
import { formatCompact, plural } from "../datahub/ui/format";
import { Caution, SelectField } from "./kit";
import type { ResearchController } from "./useResearch";

/** Pages whose local reading is below this confidence are the ones a model is likely to read better. */
const WEAK_CONFIDENCE = 80;

interface Row {
  page: PaperPage;
  label: string;
  /** Looks like the local reading was poor, or there is none. */
  weak: boolean;
  hintChars: number;
}

function describe(page: PaperPage): { label: string; weak: boolean } {
  if (page.vision) return { label: `read by ${page.vision.model}`, weak: false };
  if (page.needsOcr) return { label: "scanned, not read yet", weak: true };
  if (page.editedAt !== undefined) return { label: "corrected by hand", weak: false };
  if (page.ocr) return { label: `OCR ${Math.round(page.ocr.meanConfidence)}%`, weak: page.ocr.meanConfidence < WEAK_CONFIDENCE };
  return { label: "text layer", weak: false };
}

export function VisionDialog({ r }: { r: ResearchController }) {
  const request = r.vision;
  const source = request ? r.documents.find((item) => item.id === request.documentId) : undefined;
  if (!request || !source) return null;
  // Keyed, so each request starts from its own selection.
  return <VisionDialogBody key={`${request.documentId}:${(request.pages ?? []).join(",")}`} r={r} source={source} initial={request.pages} />;
}

function VisionDialogBody({ r, source, initial }: { r: ResearchController; source: PaperDocument; initial?: number[] }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState<Set<number> | null>(initial ? new Set(initial) : null);
  const [turn, setTurn] = useState<QuarterTurn>(0);
  const localOrigin = useLocalModelOrigin();
  const localName = useLocalModelName();
  const localReady = !!localOrigin && !!localName;
  const [network] = useState(readNetworkReader);
  const networkHost = network ? new URL(network.url).host : "";
  const webgpu = typeof navigator !== "undefined" && "gpu" in navigator;
  const [chosenReader, setReader] = useState<PageReaderKind | null>(null);

  useEffect(() => {
    let stopped = false;
    loadPages(source)
      .then((pages) => {
        if (stopped) return;
        setRows(
          pages.map((page) => ({
            page,
            ...describe(page),
            hintChars: Math.min(RESEARCH_LIMITS.ocrHintChars, (localReadingText(page) ?? "").length),
          })),
        );
      })
      .catch((e: unknown) => {
        if (!stopped) setError(e instanceof Error ? e.message : "The pages of this source could not be read.");
      });
    return () => {
      stopped = true;
    };
  }, [source]);

  // Without a choice made, the pages that look worst are selected; a person who opened this from one page has chosen it.
  const selected = useMemo(() => chosen ?? new Set((rows ?? []).filter((row) => row.weak).map((row) => row.page.page)), [chosen, rows]);
  const picked = (rows ?? []).filter((row) => selected.has(row.page.page));

  const { provider, usage } = r;
  const maxTokens = getAISettings().maxTokens;
  const estimate = picked.reduce(
    (sum, row) => {
      const page = pageReadingEstimate(maxTokens, row.hintChars);
      return { requests: sum.requests + page.requests, tokens: sum.tokens + page.tokens };
    },
    { requests: 0, tokens: 0 },
  );
  // Without a choice: the provider when it can be used, else a model that keeps the page here.
  const reader: PageReaderKind = chosenReader ?? (provider.ready && provider.shareImages ? "provider" : localReady ? "computer" : "provider");
  const leftRequests = usage ? usage.maxRequests - usage.requests : Infinity;
  const leftTokens = usage ? usage.maxTokens - usage.tokens : Infinity;
  const overBudget = estimate.requests > leftRequests || estimate.tokens > leftTokens;

  const providerBlocker = !provider.ready
      ? "No model or key is configured."
      : provider.currencyBudget
        ? "A currency budget is set. Research cannot price this connection; remove the ceiling and rely on the request and token caps."
        : !provider.shareImages
          ? "Sending page images is off. Allow it in Settings → Research first."
          : provider.imageInput === "failed"
            ? "This connection's model did not read the test image. Test it again in Settings, or use a model that takes images."
            : overBudget
              ? "This is more than the session's budget has left. Choose fewer pages, or raise the cap in Settings."
              : "";
  const readerBlocker = reader === "provider" ? providerBlocker : reader === "computer" ? (localReady ? "" : "No model on this computer is connected yet. Connect one in Settings → AI controls.") : reader === "network" ? (network ? "" : "No server on your network is set up yet. Add one in Settings → Research.") : webgpu ? "" : "This browser has no WebGPU, which the in-browser model needs.";
  const blocker = !source.blobHash ? "The original PDF is not stored in this browser, so its pages cannot be read as images. Add the PDF again." : readerBlocker || (picked.length ? "" : "Choose at least one page.");
  const where = reader === "computer" ? localOrigin?.replace(/^https?:\/\//, "") : "";

  const toggle = (page: number) => {
    const next = new Set(selected);
    if (next.has(page)) next.delete(page);
    else next.add(page);
    setChosen(next);
  };

  return (
    <AlertDialog open onOpenChange={(open) => !open && r.closeVision()}>
      <AlertDialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <Sparkles aria-hidden className="h-4 w-4 text-primary" />
            Read pages with a model
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-left text-[13px] leading-relaxed">
              {reader === "provider" ? (
                <>
                  <p>
                    A picture of each page you choose (not the PDF) will be sent through DLWAY&apos;s server to{" "}
                    <strong className="text-foreground">
                      {provider.label} · {provider.model || "no model"}
                    </strong>
                    , which transcribes it. The local OCR reading of the page goes with it, to help with the layout. Its text replaces the page&apos;s text and any value read from it is marked to be checked against the page.
                  </p>
                  <p>Nothing is sent until you confirm here. It uses your key, not DLWAY&apos;s, and each page counts as a request against this session&apos;s budget.</p>
                </>
              ) : (
                <p>
                  {reader === "network" ? (
                    <>
                      Your browser sends a picture of each page you choose to <strong className="text-foreground">{network ? `${networkHost} (${network.model})` : "your server"}</strong>. The pages leave this computer and go to that server, and nowhere else.
                    </>
                  ) : reader === "computer" ? (
                    <>
                      Your browser sends a picture of each page you choose straight to <strong className="text-foreground">{localName ?? "a model"}</strong>{where ? ` at ${where}` : " on this computer"}. Nothing leaves this computer.
                    </>
                  ) : (
                    <>
                      <strong className="text-foreground">{GLM_OCR.label}</strong> reads each page you choose inside this browser. The first run downloads it ({GLM_OCR.download}) from Hugging Face; the pages themselves never leave this computer.
                    </>
                  )}{" "}
                  Its text replaces the page&apos;s text, and any value read from it is marked to be checked against the page.
                </p>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-3">
          <fieldset>
            <legend className="mb-1 text-[12px] font-medium">Read with</legend>
            <div className="space-y-1 rounded-md border border-border p-1.5 text-[12.5px]">
              {(
                [
                  ["provider", "Your AI provider", provider.ready ? `${provider.label} · ${provider.model}` : "not set up"],
                  ["computer", "A model on this computer", localReady ? `${localName} · nothing leaves this computer` : "not connected"],
                  ["browser", `${GLM_OCR.label} in this browser (experimental)`, webgpu ? `${GLM_OCR.download} once · nothing leaves this computer` : "needs WebGPU"],
                  ["network", "A server on your network", network ? `${network.model} · pages go to ${networkHost}` : "not set up"],
                ] as const
              ).map(([value, label, detail]) => (
                <label key={value} className="flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 hover:bg-foreground/[0.04]">
                  <input type="radio" name="page-reader" checked={reader === value} onChange={() => setReader(value)} className="mt-0.5 h-3.5 w-3.5 accent-[hsl(var(--primary))]" />
                  <span>
                    <span className="font-medium">{label}</span>
                    <span className="block text-[11.5px] text-muted-foreground">{detail}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {error ? (
            <p role="alert" className="text-[12.5px] text-destructive">
              {error}
            </p>
          ) : !rows ? (
            <p className="text-[12.5px] text-muted-foreground">Loading pages…</p>
          ) : (
            <fieldset>
              <legend className="mb-1 text-[12px] font-medium">
                Pages to read <span className="font-normal text-muted-foreground">({picked.length} of {rows.length} chosen)</span>
              </legend>
              <ul className="max-h-56 space-y-0.5 overflow-y-auto rounded-md border border-border p-1.5">
                {rows.map((row) => (
                  <li key={row.page.page}>
                    <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[12.5px] hover:bg-foreground/[0.04]">
                      <input type="checkbox" checked={selected.has(row.page.page)} onChange={() => toggle(row.page.page)} className="h-3.5 w-3.5 accent-[hsl(var(--primary))]" />
                      <span className="w-14 font-medium">Page {row.page.page}</span>
                      <span className={row.weak ? "text-hub-warn" : "text-muted-foreground"}>{row.label}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}

          <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
            Turn the pages before reading
            <SelectField size="sm" aria-label="Turn the pages before reading" value={turn} onChange={(event) => setTurn(Number(event.target.value) as QuarterTurn)}>
              {QUARTER_TURNS.map((value) => (
                <option key={value} value={value}>
                  {value === 0 ? "Not turned" : `${value}° clockwise`}
                </option>
              ))}
            </SelectField>
          </label>

          {reader !== "provider" ? (
            <p className="rounded-md border border-border bg-foreground/[0.03] px-3 py-2 text-[12px] leading-relaxed">
              {reader === "computer" ? "On a small graphics card a page can take a minute or more." : reader === "network" ? "How long a page takes depends on the server." : GLM_OCR.pace} It keeps reading while you do other things; each page is saved as it is done.
            </p>
          ) : (
          <div className="rounded-md border border-border bg-foreground/[0.03] px-3 py-2 text-[12px] leading-relaxed">
            <p>
              <span className="font-medium">Estimate:</span> {plural(estimate.requests, "request")} and up to about {formatCompact(estimate.tokens)} tokens
              {usage ? (
                <>
                  , of the {usage.maxRequests - usage.requests} requests and {formatCompact(Math.max(0, usage.maxTokens - usage.tokens))} tokens this session has left
                </>
              ) : null}
              . What the provider reports is charged once each page is read; this is the most it can be.
            </p>
            {provider.imageInput === "untested" && <p className="mt-1 text-muted-foreground">This model has not been tested on images yet (Settings → Provider and model → Test image input).</p>}
          </div>
          )}

          {blocker && (
            <Caution>
              {blocker}
              {((reader === "provider" && !provider.shareImages) || (reader === "computer" && !localReady) || (reader === "network" && !network)) && (
                <>
                  {" "}
                  <button type="button" className="font-medium text-primary hover:underline" onClick={() => {
                      // The dialog is not part of the Research view it was opened from, so it would stay over Settings.
                      r.closeVision();
                      requestOpenView({ view: "settings", tab: reader === "computer" ? "ai" : "research" });
                    }}
                  >
                    Open Settings
                  </button>
                </>
              )}
            </Caution>
          )}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={!!blocker}
            onClick={() => {
              if (!blocker) r.confirmVision(source, picked.map((row) => row.page.page), turn, reader);
            }}
          >
            {reader === "provider" ? `Send ${plural(picked.length, "page")} and read` : `Read ${plural(picked.length, "page")}`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
