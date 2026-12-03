"use client";

// Simple baselines in Results (M9, §4.7): a fixed battery on the experiment's own split, shown apart from the paper's numbers, so a reproduction has something to be better than.

import { Gauge } from "lucide-react";
import { baselinesOf } from "@/lib/research/baselines/client";
import { BASELINE_LABEL } from "@/lib/research/baselines/models";
import type { Experiment, PaperBaseline } from "@/lib/research/types";
import { HubButton } from "../datahub/ui/hub";
import { Card, SectionHeader } from "./kit";
import { formatMetricValue } from "./labels";
import type { ResearchController } from "./useResearch";

const METRIC_LABEL: Record<string, string> = { accuracy: "accuracy", macro_f1: "macro F1", mse: "MSE", mae: "MAE" };

export function BaselinesPanel({ r }: { r: ResearchController }) {
  const spec = r.spec!;
  const experiment = r.generation && r.generation.specHash === spec.hash ? spec.experiments.find((e) => e.id === r.chosenExperiment?.id) : undefined;
  const kept = spec.experiments.map((e) => ({ experiment: e, rows: baselinesOf(r.paper.baselines, spec.hash, e.id) })).filter((item) => item.rows.length > 0);
  if (!experiment && kept.length === 0) return null;
  return (
    <section aria-label="Simple baselines">
      <SectionHeader
        title="Simple baselines (not from the paper)"
        description="A most-common-class guess and a few small models on the same split. They say what the data alone gives, and catch a broken binding early. They are never compared with the paper."
        right={
          experiment && (
            <HubButton size="sm" variant="outline" disabled={r.busy} onClick={() => void r.runBaselines()} title={`Train them on the data bound to “${experiment.title || experiment.id}”`}>
              <Gauge aria-hidden className="h-3 w-3" /> {kept.some((item) => item.experiment.id === experiment.id) ? "Run again" : "Run simple baselines"}
            </HubButton>
          )
        }
      />
      <div className="mt-3 space-y-3">
        {kept.map((item) => (
          <BaselineTable key={item.experiment.id} experiment={item.experiment} rows={item.rows} />
        ))}
      </div>
    </section>
  );
}

function BaselineTable({ experiment, rows }: { experiment: Experiment; rows: PaperBaseline[] }) {
  const names = [...new Set(rows.flatMap((row) => row.metrics.map((m) => m.name)))];
  const guess = rows.find((row) => row.model === "majority")?.metrics.find((m) => m.name === "accuracy")?.value;
  const notes = rows.filter((row) => row.note);
  return (
    <Card className="p-4">
      <h4 className="font-display text-[14.5px] font-semibold text-foreground">{experiment.title || experiment.id}</h4>
      <p className="font-mono text-[11px] text-muted-foreground">
        {rows[0].rows.toLocaleString("en-US")} {rows[0].split} rows
      </p>
      <table className="mt-2 w-full text-left text-[12px]">
        <thead className="text-muted-foreground">
          <tr>
            <th className="pr-3 font-normal">model</th>
            {names.map((name) => (
              <th key={name} className="pr-3 font-normal">
                {METRIC_LABEL[name] ?? name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.model} className="border-t border-border/60">
              <td className="py-1 pr-3">{BASELINE_LABEL[row.model]}</td>
              {names.map((name) => {
                const value = row.metrics.find((m) => m.name === name)?.value;
                return (
                  <td key={name} className="py-1 pr-3 font-mono">
                    {value === undefined ? "—" : formatMetricValue(value)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {guess !== undefined && guess >= 0.95 && (
        <p className="mt-2 text-[11.5px] text-hub-warn">Guessing the most common class is already right {Math.round(guess * 100)}% of the time: check the classes and the data before trusting any model&apos;s accuracy.</p>
      )}
      {notes.map((row) => (
        <p key={row.model} className="mt-1 text-[11px] text-muted-foreground">
          {BASELINE_LABEL[row.model]}: {row.note}
        </p>
      ))}
    </Card>
  );
}
