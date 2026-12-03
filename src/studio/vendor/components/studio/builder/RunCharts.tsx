"use client";

// The loss and accuracy charts of a run, shared by the live Run tab and the Runs tab's kept runs.

import type { RunEpoch } from "@/lib/studio/runConsole";
import { RunChart, formatMetric, type ChartSeries } from "./RunChart";
import { MicroLabel } from "./ui";

/** Epoch figures as the two lines of a chart: the training value and, when the run reported one, the validation value. */
export function seriesOf(epochs: Pick<RunEpoch, "epoch" | "loss" | "accuracy" | "valLoss" | "valAccuracy">[], train: "loss" | "accuracy", validation: "valLoss" | "valAccuracy"): ChartSeries[] {
  const points = (key: "loss" | "accuracy" | "valLoss" | "valAccuracy") =>
    epochs.flatMap((epoch) => (epoch[key] === undefined ? [] : [{ epoch: epoch.epoch, value: epoch[key] }])).sort((a, b) => a.epoch - b.epoch);
  return [
    { key: "train", points: points(train) },
    { key: "validation", points: points(validation) },
  ];
}

export function ChartPane({ title, series, height }: { title: string; series: ChartSeries[]; height: number }) {
  const lead = series.find((entry) => entry.points.length > 0)?.points ?? [];
  return (
    <section aria-label={title} className="min-w-[250px] flex-1 px-4 py-3">
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <MicroLabel>{title}</MicroLabel>
        {lead.length > 0 && (
          <span className="font-mono text-[11px] tabular-nums text-foreground/85" title="First and latest training value">
            {formatMetric(lead[0].value)} <span className="text-muted-foreground">→</span> {formatMetric(lead[lead.length - 1].value)}
          </span>
        )}
      </div>
      <RunChart metric={title.toLowerCase()} series={series} height={height} />
    </section>
  );
}
