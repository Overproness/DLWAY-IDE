"use client";

// Tools for one page of a source, in the evidence reader: how the page's text was made, reading it
// (again) with OCR, correcting it by hand, reading it with the AI provider, and taking the PDF's own
// text back. Every one of them changes the page's text, so each says what it replaces, and the notice
// about the analysis (which a change to a source's text detaches) is said once for all of them.

import { useState } from "react";
import { Pencil, ScanText, Sparkles, Undo2 } from "lucide-react";
import { QUARTER_TURNS, type QuarterTurn } from "@/lib/dataHub/parse/ocr/rotation";
import { MAX_OCR_DPI, MIN_OCR_DPI } from "@/lib/dataHub/parse/ocr/scanMetrics";
import { pageStatusLines } from "@/lib/research/ingestion/pageText";
import { OCR_LANGUAGES, ocrLanguageLabel } from "@/lib/research/ocrPreferences";
import type { PaperDocument, PaperPage } from "@/lib/research/types";
import { HubButton } from "../datahub/ui/hub";
import { Caution, SelectField } from "./kit";
import { useOcrPreferences } from "./useOcrPreferences";
import type { ResearchController } from "./useResearch";

const DPI_CHOICES = [MIN_OCR_DPI, 200, MAX_OCR_DPI];

export function PageTools({ r, document, page, onEdit }: { r: ResearchController; document: PaperDocument; page: PaperPage; onEdit: () => void }) {
  const preferences = useOcrPreferences();
  const [panel, setPanel] = useState<"ocr" | "restore" | null>(null);
  const [language, setLanguage] = useState("settings");
  const [dpi, setDpi] = useState(0);
  const [turn, setTurn] = useState<QuarterTurn>(0);

  const status = pageStatusLines(page);
  const locked = r.busy || !!r.activeJob;
  const stored = !!document.blobHash;
  const isPdf = document.source !== "manual";
  const changed = !!page.ocr || !!page.vision || page.editedAt !== undefined;
  const replaces = page.editedAt !== undefined ? "its OCR reading and your corrections" : page.vision ? "the model's reading" : page.ocr ? "its OCR reading" : page.blocks.length ? "its text" : "nothing yet";

  const read = () => {
    r.runOcr(document, { pages: [page.page], ...(dpi ? { dpi } : {}), ...(turn ? { turn } : {}), ...(language !== "settings" ? { languages: [language] } : {}) });
    setPanel(null);
  };

  return (
    <div className="space-y-2 border-b border-border px-4 py-3">
      {status.lines.map((line) =>
        status.tone === "warn" && line !== "Corrected by hand." ? (
          <Caution key={line} className="text-[11.5px]">
            {line}
          </Caution>
        ) : (
          <p key={line} className="text-[11.5px] leading-snug text-muted-foreground">
            {line}
          </p>
        ),
      )}

      {isPdf ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <HubButton size="sm" variant="outline" disabled={locked || !stored} aria-expanded={panel === "ocr"} onClick={() => setPanel(panel === "ocr" ? null : "ocr")}>
            <ScanText aria-hidden className="h-3 w-3" />
            {page.ocr || page.vision ? "Read again with OCR" : "Run OCR on this page"}
          </HubButton>
          <HubButton size="sm" variant="outline" disabled={locked} onClick={onEdit}>
            <Pencil aria-hidden className="h-3 w-3" />
            Edit text
          </HubButton>
          <HubButton size="sm" variant="outline" disabled={locked || !stored} onClick={() => r.askVision(document, [page.page])}>
            <Sparkles aria-hidden className="h-3 w-3" />
            Read with a model…
          </HubButton>
          {changed && (
            <HubButton size="sm" variant="outline" disabled={locked || !stored} aria-expanded={panel === "restore"} onClick={() => setPanel(panel === "restore" ? null : "restore")}>
              <Undo2 aria-hidden className="h-3 w-3" />
              Use the PDF&apos;s own text
            </HubButton>
          )}
        </div>
      ) : (
        <HubButton size="sm" variant="outline" disabled={locked} onClick={onEdit}>
          <Pencil aria-hidden className="h-3 w-3" />
          Edit text
        </HubButton>
      )}

      {isPdf && !stored && <p className="text-[11.5px] leading-snug text-muted-foreground">The original PDF is not stored in this browser, so this page cannot be read again. You can still correct its text.</p>}

      {panel === "ocr" && (
        <div role="group" aria-label="OCR options for this page" className="space-y-2.5 rounded-[9px] border border-border bg-foreground/[0.02] p-3">
          <div className="grid grid-cols-3 gap-2">
            <label className="space-y-1 text-[11px] text-muted-foreground">
              Language
              <SelectField size="sm" className="w-full" value={language} onChange={(event) => setLanguage(event.target.value)}>
                <option value="settings">From Settings ({preferences.languages.map(ocrLanguageLabel).join(" + ")})</option>
                {OCR_LANGUAGES.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.label} only
                  </option>
                ))}
              </SelectField>
            </label>
            <label className="space-y-1 text-[11px] text-muted-foreground">
              Resolution
              <SelectField size="sm" className="w-full" value={dpi} onChange={(event) => setDpi(Number(event.target.value))}>
                <option value={0}>The scan&apos;s own</option>
                {DPI_CHOICES.map((value) => (
                  <option key={value} value={value}>
                    {value} dpi
                  </option>
                ))}
              </SelectField>
            </label>
            <label className="space-y-1 text-[11px] text-muted-foreground">
              Turn the page
              <SelectField size="sm" className="w-full" value={turn} onChange={(event) => setTurn(Number(event.target.value) as QuarterTurn)}>
                {QUARTER_TURNS.map((value) => (
                  <option key={value} value={value}>
                    {value === 0 ? "Not turned" : `${value}° clockwise`}
                  </option>
                ))}
              </SelectField>
            </label>
          </div>
          <p className="text-[11.5px] leading-snug text-muted-foreground">
            Reads this page on this device and replaces {replaces}. Turn the page when it was scanned sideways or upside down. A higher resolution reads small print and poor scans better and takes longer.
          </p>
          <div className="flex gap-2">
            <HubButton size="sm" variant="solid" onClick={read}>
              Read this page
            </HubButton>
            <HubButton size="sm" variant="outline" onClick={() => setPanel(null)}>
              Cancel
            </HubButton>
          </div>
        </div>
      )}

      {panel === "restore" && (
        <div role="group" aria-label="Use the PDF's own text" className="space-y-2 rounded-[9px] border border-border bg-foreground/[0.02] p-3">
          <p className="text-[11.5px] leading-snug text-muted-foreground">
            Takes this page back to what the PDF itself holds, and drops {replaces}. A scanned page is flagged as waiting for OCR again.
          </p>
          <div className="flex gap-2">
            <HubButton
              size="sm"
              variant="solid"
              disabled={locked}
              onClick={() => {
                setPanel(null);
                void r.restorePage(document.id, page.page);
              }}
            >
              Use the PDF&apos;s text
            </HubButton>
            <HubButton size="sm" variant="outline" onClick={() => setPanel(null)}>
              Cancel
            </HubButton>
          </div>
        </div>
      )}

      {r.spec && <p className="text-[11px] leading-snug text-muted-foreground">Changing a page&apos;s text detaches the current specification until you analyze again; stage results that still match are reused.</p>}
    </div>
  );
}
