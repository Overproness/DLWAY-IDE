"use client";

// Review's view of what the paper reports (M9, §4.2) and of how it measured. Numbers read from the paper wait to be confirmed against their quote; nothing is compared with a number that
// has not been confirmed. Also the experiment card (§4.1): every line of the experiment with where it came from, exportable.

import { useMemo, useState } from "react";
import { Check, Download, FileText, PencilLine, Plus, Quote, Undo2, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { CARD_STATUS_LABEL, cardMarkdown, cardPdf, experimentCard, type CardRow, type CardStatus } from "@/lib/research/paper/card";
import { answerOf, guessAugmentation, guessSplit } from "@/lib/research/paper/compare";
import { newId } from "@/lib/research/hash";
import { quoteHoldsValue } from "@/lib/research/paper/facts";
import type { Experiment, ReportedEntry } from "@/lib/research/types";
import { downloadBlob } from "@/lib/download";
import { cn } from "@/lib/utils";
import { HubButton, SectionLabel, Tag, type HubTone } from "../datahub/ui/hub";
import { Card, Caution, SectionHeader, SelectField, TextInput } from "./kit";
import type { ResearchController } from "./useResearch";

const STATUS_TONE: Record<CardStatus, HubTone> = { paper: "success", supplement: "success", decided: "accent", assumed: "neutral", "needs-review": "warn", missing: "danger" };

export function PaperFactsPanel({ r }: { r: ResearchController }) {
  const spec = r.spec!;
  return (
    <section aria-label="What the paper reports">
      <SectionHeader
        title="What the paper reports"
        description="The numbers the paper gives for each experiment. Confirm each against its quote (or correct it) before a run is compared with it. How the paper measured decides whether a comparison can be made at all."
      />
      <div className="mt-3 space-y-3">
        {spec.experiments.map((experiment) => (
          <ExperimentFacts key={experiment.id} r={r} experiment={experiment} />
        ))}
      </div>
    </section>
  );
}

function ExperimentFacts({ r, experiment }: { r: ResearchController; experiment: Experiment }) {
  const entries = r.paper.reported.filter((entry) => entry.experimentId === experiment.id);
  const [editing, setEditing] = useState<string | null>(null);
  const [card, setCard] = useState(false);
  const answer = answerOf(r.paper, experiment.id);
  const words = `${experiment.dataset.protocol}. ${experiment.dataset.preprocessing}`;

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="min-w-0 flex-1 font-display text-[14.5px] font-semibold text-foreground">{experiment.title || experiment.id}</h4>
        <HubButton size="sm" variant="outline" onClick={() => setCard(true)}>
          <FileText aria-hidden className="h-3 w-3" /> Experiment card
        </HubButton>
        <HubButton size="sm" variant="outline" onClick={() => setEditing("new")}>
          <Plus aria-hidden className="h-3 w-3" /> Add a number
        </HubButton>
      </div>

      {entries.length === 0 && editing !== "new" && <p className="mt-2 text-[12.5px] text-muted-foreground">No reported number was found. Add the one you want to compare with, or analyze the sources again.</p>}
      {entries.length > 0 && (
        <ul className="mt-2.5 divide-y divide-border rounded-[10px] border border-border">
          {entries.map((entry) =>
            editing === entry.id ? (
              <li key={entry.id} className="p-3">
                <ReportedForm initial={entry} onCancel={() => setEditing(null)} onSave={(next) => void r.saveReported(next).then((ok) => ok && setEditing(null))} busy={r.busy} />
              </li>
            ) : (
              <li key={entry.id} className={cn("flex flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-2", entry.status === "rejected" && "opacity-55")}>
                <span className="font-mono text-[13px] font-semibold text-foreground">
                  {entry.value}
                  {entry.unit === "percent" ? "%" : ""}
                </span>
                <span className="text-[12.5px] text-foreground/90">
                  {entry.metric} · {entry.split}
                  {entry.variant ? ` · ${entry.variant}` : ""}
                  {entry.spread ? ` · ± ${entry.spread.value} (${entry.spread.kind})` : ""}
                  {entry.runs ? ` · ${entry.aggregate} of ${entry.runs} runs` : ""}
                </span>
                {entry.conditions && <span className="text-[11.5px] text-muted-foreground">{entry.conditions}</span>}
                <Tag tone={entry.status === "confirmed" ? "success" : entry.status === "rejected" ? "neutral" : "warn"} filled={entry.status === "confirmed"}>
                  {entry.origin === "user" ? "typed by you" : entry.status === "needs-review" ? "needs review" : entry.status}
                </Tag>
                <span className="flex-1" />
                {entry.evidence.length > 0 && (
                  <button type="button" className="inline-flex items-center gap-1 text-[11.5px] font-medium text-primary hover:underline" onClick={() => r.showEvidence(entry.evidence, `${entry.metric} = ${entry.value}`)}>
                    <Quote aria-hidden className="h-3 w-3" /> p. {[...new Set(entry.evidence.map((ref) => ref.page))].join(", ")}
                  </button>
                )}
                {entry.status !== "confirmed" && entry.status !== "rejected" && (
                  <HubButton size="xs" variant="outline" disabled={r.busy} onClick={() => void r.setReportedStatus(entry.id, "confirmed")}>
                    <Check aria-hidden className="h-3 w-3" /> Confirm
                  </HubButton>
                )}
                <HubButton size="xs" variant="ghost" disabled={r.busy} onClick={() => setEditing(entry.id)} aria-label={`Correct ${entry.metric} ${entry.value}`}>
                  <PencilLine aria-hidden className="h-3 w-3" />
                </HubButton>
                <HubButton size="xs" variant="ghost" disabled={r.busy} onClick={() => void r.setReportedStatus(entry.id, entry.status === "rejected" ? "needs-review" : "rejected")} aria-label={entry.status === "rejected" ? "Restore this number" : "Not a result of this experiment"}>
                  {entry.status === "rejected" ? <Undo2 aria-hidden className="h-3 w-3" /> : <X aria-hidden className="h-3 w-3" />}
                </HubButton>
                {entry.origin === "paper" && entry.status === "needs-review" && !quoteHoldsValue(entry) && <Caution className="basis-full text-[11.5px]">Its quote does not contain this number. Check the page before confirming.</Caution>}
              </li>
            ),
          )}
        </ul>
      )}
      {editing === "new" && (
        <div className="mt-2.5 rounded-[10px] border border-border p-3">
          <ReportedForm
            initial={{ id: newId("reported"), experimentId: experiment.id, metric: "accuracy", split: "test", unit: "percent", averaging: "none", value: 0, aggregate: "unknown", runs: null, spread: null, variant: null, conditions: null, evidence: [], status: "confirmed", origin: "user" }}
            onCancel={() => setEditing(null)}
            onSave={(next) => void r.saveReported(next).then((ok) => ok && setEditing(null))}
            busy={r.busy}
          />
        </div>
      )}

      <div className="mt-3">
        <SectionLabel>How the paper measured</SectionLabel>
        <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">Left as “as the paper’s words say”, DLWAY reads them from the extracted protocol and preprocessing, and leaves what they do not say as unknown.</p>
        <div className="mt-2 grid gap-2 @2xl:grid-cols-2 @5xl:grid-cols-4">
          <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
            Split
            <SelectField size="sm" value={answer.split ?? ""} disabled={r.busy} onChange={(event) => void r.saveProtocolAnswer(experiment.id, { split: (event.target.value || null) as never })}>
              <option value="">as the paper’s words say ({guessSplit(experiment.dataset.protocol) ?? "not said"})</option>
              <option value="official">the official test set</option>
              <option value="random">a random split</option>
              <option value="kfold">cross-validation</option>
              <option value="other">another protocol</option>
            </SelectField>
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
            Augmentation
            <SelectField
              size="sm"
              value={answer.augmentation === null ? "" : answer.augmentation.length === 0 ? "none" : answer.augmentation.join(",")}
              disabled={r.busy}
              onChange={(event) => void r.saveProtocolAnswer(experiment.id, { augmentation: event.target.value === "" ? null : event.target.value === "none" ? [] : event.target.value.split(",") })}
            >
              <option value="">as the paper’s words say ({guessAugmentation(words)?.join(", ") || (guessAugmentation(words) ? "none" : "not said")})</option>
              <option value="none">none</option>
              <option value="flip">flips</option>
              <option value="flip,pad_crop">flips and padded crops</option>
              <option value="other:augmentation DLWAY does not have">something else</option>
            </SelectField>
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
            Evaluation
            <SelectField size="sm" value={answer.evaluation ?? ""} disabled={r.busy} onChange={(event) => void r.saveProtocolAnswer(experiment.id, { evaluation: event.target.value || null })}>
              <option value="">as the paper’s words say</option>
              <option value="single-crop">one pass (single crop)</option>
              <option value="ten-crop">ten crops</option>
              <option value="tta">test-time augmentation</option>
              <option value="ensemble">an ensemble</option>
            </SelectField>
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
            Parameters, if the paper says
            <TextInput
              inputMode="numeric"
              defaultValue={answer.parameters ?? ""}
              key={answer.parameters ?? "none"}
              disabled={r.busy}
              placeholder="e.g. 272474"
              onBlur={(event) => {
                const value = Number(event.target.value.replace(/[,\s]/g, ""));
                const next = event.target.value.trim() && Number.isInteger(value) && value > 0 ? value : null;
                if (next !== answer.parameters) void r.saveProtocolAnswer(experiment.id, { parameters: next });
              }}
            />
          </label>
        </div>
      </div>

      {card && <ExperimentCardDialog r={r} experiment={experiment} onClose={() => setCard(false)} />}
    </Card>
  );
}

function ReportedForm({ initial, onSave, onCancel, busy }: { initial: ReportedEntry; onSave: (entry: ReportedEntry) => void; onCancel: () => void; busy: boolean }) {
  const [draft, setDraft] = useState({ metric: initial.metric, value: initial.origin === "user" && initial.value === 0 ? "" : String(initial.value), unit: initial.unit, split: initial.split, variant: initial.variant ?? "", runs: initial.runs ? String(initial.runs) : "", spreadKind: initial.spread?.kind ?? "", spread: initial.spread ? String(initial.spread.value) : "" });
  const value = Number(draft.value);
  const valid = draft.metric.trim() !== "" && draft.value.trim() !== "" && Number.isFinite(value);
  const set = (key: keyof typeof draft) => (event: { target: { value: string } }) => setDraft((current) => ({ ...current, [key]: event.target.value }));
  return (
    <form
      className="grid gap-2 @2xl:grid-cols-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        const runs = Number(draft.runs);
        const spread = Number(draft.spread);
        onSave({
          ...initial,
          metric: draft.metric.trim(),
          value,
          unit: draft.unit,
          split: draft.split,
          variant: draft.variant.trim() || null,
          runs: Number.isInteger(runs) && runs > 0 ? runs : null,
          spread: draft.spreadKind && draft.spread.trim() !== "" && Number.isFinite(spread) ? { kind: draft.spreadKind as never, value: Math.abs(spread) } : null,
          // A number a person corrected is theirs, and confirmed.
          status: "confirmed",
          origin: "user",
        });
      }}
    >
      <TextInput aria-label="Metric" placeholder="Metric (accuracy, error, F1…)" value={draft.metric} onChange={set("metric")} />
      <TextInput aria-label="Value" inputMode="decimal" placeholder="Value as written" value={draft.value} onChange={set("value")} />
      <SelectField aria-label="Unit" value={draft.unit} onChange={set("unit")}>
        <option value="percent">percent</option>
        <option value="fraction">fraction</option>
        <option value="value">value</option>
        <option value="count">count</option>
      </SelectField>
      <SelectField aria-label="Split" value={draft.split} onChange={set("split")}>
        <option value="test">test</option>
        <option value="validation">validation</option>
        <option value="train">train</option>
      </SelectField>
      <TextInput aria-label="Model variant" placeholder="Variant (optional)" value={draft.variant} onChange={set("variant")} />
      <TextInput aria-label="Runs" inputMode="numeric" placeholder="Over how many runs" value={draft.runs} onChange={set("runs")} />
      <SelectField aria-label="Spread kind" value={draft.spreadKind} onChange={set("spreadKind")}>
        <option value="">no spread</option>
        <option value="std">standard deviation</option>
        <option value="sem">standard error</option>
        <option value="ci95">95% interval (±)</option>
        <option value="range">range</option>
      </SelectField>
      <TextInput aria-label="Spread" inputMode="decimal" placeholder="Spread" value={draft.spread} onChange={set("spread")} />
      <div className="flex justify-end gap-2 @2xl:col-span-4">
        <HubButton size="sm" variant="outline" type="button" onClick={onCancel}>
          Cancel
        </HubButton>
        <HubButton size="sm" variant="solid" type="submit" disabled={busy || !valid}>
          Save
        </HubButton>
      </div>
    </form>
  );
}

function ExperimentCardDialog({ r, experiment, onClose }: { r: ResearchController; experiment: Experiment; onClose: () => void }) {
  const spec = r.spec!;
  const target = experiment.task === "classical_classification" ? "sklearn" : r.target === "sklearn" ? "pytorch" : r.target;
  const rows: CardRow[] = useMemo(() => experimentCard(spec, experiment, r.paper, target, r.generation), [spec, experiment, r.paper, target, r.generation]);
  const sections = [...new Set(rows.map((row) => row.section))];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[86vh] max-w-[820px] flex-col gap-3">
        <DialogTitle className="font-display text-[15px] font-semibold tracking-tight">{experiment.title || experiment.id}</DialogTitle>
        <DialogDescription className="text-[12.5px] text-muted-foreground">Every line of the experiment and where it came from.</DialogDescription>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
          {sections.map((section) => (
            <div key={section}>
              <SectionLabel>{section}</SectionLabel>
              <table className="mt-1.5 w-full text-left text-[12px]">
                <tbody>
                  {rows
                    .filter((row) => row.section === section)
                    .map((row, index) => (
                      <tr key={`${row.label}-${index}`} className="border-t border-border/60 align-top">
                        <th scope="row" className="w-[160px] py-1 pr-2 font-normal text-muted-foreground">
                          {row.label}
                        </th>
                        <td className="py-1 pr-2 text-foreground">
                          {row.value}
                          {row.note && <span className="block text-[11px] text-muted-foreground">{row.note}</span>}
                        </td>
                        <td className="w-[150px] py-1 text-right">
                          <Tag tone={STATUS_TONE[row.status]}>{CARD_STATUS_LABEL[row.status]}</Tag>
                          {row.evidence.length > 0 && (
                            <button type="button" className="ml-1.5 text-[11px] text-primary hover:underline" onClick={() => r.showEvidence(row.evidence, row.label)}>
                              source
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <HubButton variant="outline" size="sm" onClick={() => downloadBlob(new Blob([cardPdf(experiment.title || experiment.id, rows) as BlobPart], { type: "application/pdf" }), "experiment-card.pdf")}>
            <Download aria-hidden className="h-3 w-3" /> Export as PDF
          </HubButton>
          <HubButton variant="outline" size="sm" onClick={() => downloadBlob(new Blob([cardMarkdown(experiment.title || experiment.id, rows)], { type: "text/markdown" }), "experiment-card.md")}>
            <Download aria-hidden className="h-3 w-3" /> Export as Markdown
          </HubButton>
        </div>
      </DialogContent>
    </Dialog>
  );
}
