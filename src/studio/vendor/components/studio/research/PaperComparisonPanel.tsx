"use client";

// "Paper vs. ours" in Results (M9, §4.3): each confirmed number of the paper beside what the runs measured, with the checklist that says whether they can be compared at all. A difference and a
// verdict are shown only when they can.

import { useState } from "react";
import { BarChart3, ChevronDown, ChevronRight, Repeat2 } from "lucide-react";
import { answerOf, comparisonRuns, paperRows, paperVerdictLabel, type PaperRow } from "@/lib/research/paper/compare";
import { confirmedOf } from "@/lib/research/paper/facts";
import { DEFAULT_SEEDS } from "@/lib/research/execution/seeds";
import type { Experiment } from "@/lib/research/types";
import { cn } from "@/lib/utils";
import { HubButton, SectionLabel, Tag, type HubTone } from "../datahub/ui/hub";
import { Card, SectionHeader, Switch, TextInput } from "./kit";
import { formatMetricValue } from "./labels";
import type { ResearchController } from "./useResearch";

const VERDICT_TONE: Record<string, HubTone> = { matches: "success", close: "accent", below: "warn", above: "accent" };
const ITEM_MARK = { matches: "✓", differs: "✗", unknown: "?" } as const;

export function PaperComparisonPanel({ r }: { r: ResearchController }) {
  const spec = r.spec!;
  // A variant is compared with the numbers of the experiment it varies, once it has runs of its own.
  const experiments = spec.experiments.filter((experiment) => confirmedOf(r.paper, experiment.variantOf ?? experiment.id).length > 0 && (!experiment.variantOf || comparisonRuns(spec, r.runs, experiment.id, r.sameRevisions[experiment.id]).length > 0));
  return (
    <section aria-label="Paper against ours">
      <SectionHeader
        title="Paper vs. ours"
        description="Each number you confirmed, beside what the runs measured. A difference is shown only where the two were measured the same way; where they were not, both numbers and the reason."
      />
      {experiments.length === 0 ? (
        <p className="mt-3 rounded-[12px] border border-dashed border-border px-6 py-6 text-center text-[12.5px] text-muted-foreground">
          No number is confirmed yet.{" "}
          <button type="button" className="font-medium text-primary hover:underline" onClick={() => r.setStage("Review")}>
            Confirm one in Review
          </button>
          .
        </p>
      ) : (
        <div className="mt-3 space-y-3">
          {experiments.map((experiment) => (
            <ExperimentComparison key={experiment.id} r={r} experiment={experiment} />
          ))}
        </div>
      )}
    </section>
  );
}

function ExperimentComparison({ r, experiment }: { r: ResearchController; experiment: Experiment }) {
  const spec = r.spec!;
  const rows = paperRows(spec, r.paper, r.runs, r.generation, experiment.id, r.sameRevisions);
  const group = comparisonRuns(spec, r.runs, experiment.id, r.sameRevisions[experiment.id]);
  const answer = answerOf(r.paper, experiment.variantOf ?? experiment.id);
  const canRun = !!r.generation && r.generation.specHash === spec.hash && r.chosenExperiment?.id === experiment.id;
  const native = !!r.generation && r.generation.target !== "tfjs";

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="min-w-0 flex-1 font-display text-[14.5px] font-semibold text-foreground">{experiment.title || experiment.id}</h4>
        <span className="font-mono text-[11px] text-muted-foreground">{group.length === 0 ? "no full run yet" : group.length === 1 ? "1 run" : `${group.length} seeded runs`}</span>
        <HubButton
          size="sm"
          variant="outline"
          disabled={r.busy || !canRun || (native && r.remoteStatus !== "ready")}
          title={!canRun ? "Generate this experiment from the current specification first" : native && r.remoteStatus !== "ready" ? "Connect the Python runtime first" : `Full runs with seeds s to s+${DEFAULT_SEEDS - 1}: their spread says what one run cannot`}
          onClick={() => void r.runSeeds()}
        >
          <Repeat2 aria-hidden className="h-3 w-3" /> Run {DEFAULT_SEEDS} seeds
        </HubButton>
        <HubButton
          size="sm"
          variant="outline"
          disabled={r.busy || !rows.some((row) => row.comparison.difference !== null)}
          title={rows.some((row) => row.comparison.difference !== null) ? "Grouped bars on the Dashboard, only for the numbers that can be compared" : "Nothing here can be compared yet, so there is nothing to put side by side"}
          onClick={() => void r.addPaperFigure(experiment.id)}
        >
          <BarChart3 aria-hidden className="h-3 w-3" /> Chart
        </HubButton>
      </div>

      <div className="mt-2 flex flex-wrap items-end gap-x-4 gap-y-2 rounded-[9px] border border-border bg-background px-3 py-2">
        <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-[11px] text-muted-foreground">
          The data bound to the full runs is (your word for it)
          <TextInput
            key={answer.boundDataset ?? "none"}
            defaultValue={answer.boundDataset ?? ""}
            placeholder={experiment.dataset.name ? `e.g. ${experiment.dataset.name}` : "the dataset's name"}
            disabled={r.busy}
            onBlur={(event) => {
              const next = event.target.value.trim() || null;
              if (next !== answer.boundDataset) void r.saveProtocolAnswer(experiment.id, { boundDataset: next });
            }}
          />
        </label>
        <span className="flex items-center gap-2 pb-1 text-[11.5px] text-muted-foreground">
          <Switch checked={answer.boundSplitOfficial} disabled={r.busy} label="Its split column is the paper's official split" onChange={(value) => void r.saveProtocolAnswer(experiment.id, { boundSplitOfficial: value })} />
          its split column is the official split
        </span>
      </div>

      <ul className="mt-2.5 space-y-2">
        {rows.map((row) => (
          <ComparisonRow key={row.entry.id} r={r} row={row} />
        ))}
      </ul>
    </Card>
  );
}

function ComparisonRow({ r, row }: { r: ResearchController; row: PaperRow }) {
  const [open, setOpen] = useState(false);
  const { comparison, entry } = row;
  const ours = comparison.ours;
  return (
    <li className="rounded-[10px] border border-border bg-card/55">
      <div className="grid items-center gap-x-4 gap-y-1 px-3 py-2.5 @3xl:grid-cols-[minmax(0,1fr)_auto_auto_auto_auto]">
        <span className="min-w-0 text-[12.5px] font-medium text-foreground">
          {comparison.paper.name} <span className="font-normal text-muted-foreground">({entry.split}{entry.variant ? `, ${entry.variant}` : ""})</span>
        </span>
        <Value label="paper" value={formatMetricValue(comparison.paper.value)} note={comparison.paper.conversions.join("; ")} />
        <Value
          label="ours"
          value={ours.n === 0 ? "—" : formatMetricValue(ours.mean)}
          note={ours.n >= 2 ? `95% CI ${formatMetricValue(ours.low!)} to ${formatMetricValue(ours.high!)}` : ours.n === 1 ? "1 run" : "not run"}
        />
        <Value label="difference" value={comparison.difference === null ? "—" : `${comparison.difference >= 0 ? "+" : ""}${formatMetricValue(comparison.difference)}`} />
        <Tag tone={comparison.verdict ? VERDICT_TONE[comparison.verdict] : "neutral"} filled={!!comparison.verdict}>
          {paperVerdictLabel(comparison)}
        </Tag>
      </div>
      <div className="border-t border-border/60 px-3 py-1.5">
        <p className={cn("text-[11.5px] leading-snug", comparison.verdict ? "text-foreground/85" : "text-muted-foreground")}>{comparison.explanation}</p>
        {row.versusReproduction !== null && (
          <p className="text-[11.5px] leading-snug text-foreground/85">
            Against our reproduction of the paper&apos;s experiment: {row.versusReproduction >= 0 ? "+" : ""}
            {formatMetricValue(row.versusReproduction)}
          </p>
        )}
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="mt-0.5 inline-flex items-center gap-1 text-[11.5px] font-medium text-primary">
          {open ? <ChevronDown aria-hidden className="h-3 w-3" /> : <ChevronRight aria-hidden className="h-3 w-3" />}
          Checklist
        </button>
        {open && (
          <div className="mt-1.5 space-y-1.5 pb-1">
            <table className="w-full text-left text-[11.5px]">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="pr-2 font-normal">item</th>
                  <th className="pr-2 font-normal">paper</th>
                  <th className="pr-2 font-normal">ours</th>
                  <th className="font-normal">status</th>
                </tr>
              </thead>
              <tbody>
                {comparison.checklist.map((item) => (
                  <tr key={item.id} className="border-t border-border/50 align-top">
                    <td className="py-0.5 pr-2">{item.label}{!item.mustMatch && <span className="text-muted-foreground"> (shown)</span>}</td>
                    <td className="py-0.5 pr-2">{item.paper ?? "not said"}</td>
                    <td className="py-0.5 pr-2">{item.ours ?? "not said"}</td>
                    <td className={cn("py-0.5", item.mustMatch && item.status === "differs" && "text-hub-danger")}>
                      {item.mustMatch ? `${ITEM_MARK[item.status]} ${item.status}` : "—"}
                      {item.note && <span className="block text-[10.5px] text-muted-foreground">{item.note}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {comparison.assumed.length > 0 && (
              <div>
                <SectionLabel>Assumed</SectionLabel>
                <ul className="list-disc pl-4 text-[11px] text-muted-foreground">
                  {comparison.assumed.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            )}
            {row.runIds.length > 0 && (
              <p className="text-[11px] text-muted-foreground">
                Runs:{" "}
                {row.runIds.map((id) => (
                  <button key={id} type="button" className="mr-1.5 font-mono text-primary hover:underline" onClick={() => r.setRunFocus(id)}>
                    {id.slice(-6)}
                  </button>
                ))}
              </p>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

function Value({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <span className="flex flex-col">
      <span className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/80">{label}</span>
      <span className="font-mono text-[13px] font-semibold text-foreground">{value}</span>
      {note && <span className="max-w-[220px] text-[10.5px] leading-snug text-muted-foreground">{note}</span>}
    </span>
  );
}
