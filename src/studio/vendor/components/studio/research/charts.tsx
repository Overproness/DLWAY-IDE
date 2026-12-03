"use client";

// The two quick looks a run gets inside Research: its metric history as a learning curve and its
// confusion counts as a small matrix. The Dashboard holds the editable, exportable figures; these
// only read a run's own measurements.
//
// The curve's split colours are the validated reference slots (--viz-1…3 in globals.css), fixed to
// the split — train is always slot 1 — so a run that lacks a split never repaints the others.
// Nothing is smoothed, and a split with no observation at an epoch leaves a gap there.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "@/lib/utils";
import type { Observation } from "./useResearch";

const SPLITS = ["train", "validation", "test"] as const;
type Split = (typeof SPLITS)[number];
const SPLIT_COLOR: Record<Split, string> = { train: "var(--viz-1)", validation: "var(--viz-2)", test: "var(--viz-3)" };

const HEIGHT = 196;
const MARGIN = { top: 10, bottom: 26, left: 46, right: 14 };
const END_LABEL_WIDTH = 78;

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Round tick values covering [min, max], and how many decimals print them all alike. */
function niceTicks(min: number, max: number, count = 3): { ticks: number[]; decimals: number } {
  if (min === max) {
    const pad = Math.abs(min) * 0.5 || 1;
    min -= pad;
    max += pad;
  }
  const rough = (max - min) / count;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const normalized = rough / magnitude;
  const step = (normalized < 1.5 ? 1 : normalized < 3 ? 2 : normalized < 7 ? 5 : 10) * magnitude;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let value = start; value <= end + step * 1e-9; value += step) ticks.push(Number(value.toPrecision(12)));
  return { ticks, decimals: Math.max(0, Math.min(8, -Math.floor(Math.log10(step) + 1e-9))) };
}

function formatTick(value: number, decimals: number): string {
  if (Math.abs(value) >= 1000) return Math.round(value).toLocaleString();
  return value.toFixed(decimals);
}

function formatValue(value: number): string {
  return String(Number(value.toPrecision(4)));
}

/** A run's history for one metric: epoch on x, one line per split. */
export function LearningCurve({ rows, metric, className }: { rows: Observation[]; metric: string; className?: string }) {
  const [containerRef, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);

  const model = useMemo(() => {
    const measured = rows.filter((row) => row.metric === metric);
    const epochs = [...new Set(measured.map((row) => row.epoch))].sort((a, b) => a - b);
    const series = SPLITS.map((split) => {
      const byEpoch = new Map(measured.filter((row) => row.split === split).map((row) => [row.epoch, row.value]));
      return { split, byEpoch };
    }).filter((entry) => entry.byEpoch.size > 0);
    const values = measured.map((row) => row.value);
    return { epochs, series, min: Math.min(...values), max: Math.max(...values), unit: measured[0]?.unit };
  }, [rows, metric]);

  const { epochs, series } = model;
  if (!epochs.length) return null;

  // Direct end labels sit beside the last points when they do not collide; the legend always names
  // the splits, so the labels are an addition, never the only key.
  const plotRight = width - MARGIN.right - (series.length > 1 ? END_LABEL_WIDTH : 0);
  const plotWidth = Math.max(40, plotRight - MARGIN.left);
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;

  const floor = model.min >= 0 && model.min <= model.max * 0.35 ? 0 : model.min;
  const { ticks, decimals } = niceTicks(floor, model.max);
  const yMin = ticks[0];
  const yMax = ticks[ticks.length - 1];
  const x = (epoch: number) =>
    epochs.length === 1 ? MARGIN.left + plotWidth / 2 : MARGIN.left + ((epoch - epochs[0]) / (epochs[epochs.length - 1] - epochs[0])) * plotWidth;
  const y = (value: number) => MARGIN.top + (1 - (value - yMin) / (yMax - yMin)) * plotHeight;

  const xTickStep = Math.max(1, Math.ceil(epochs.length / 7));
  const xTicks = epochs.filter((_, index) => index % xTickStep === 0 || index === epochs.length - 1);
  // The last epoch is always labelled; drop a neighbour that would print on top of it.
  const shownXTicks = xTicks.filter((epoch, index) => index === xTicks.length - 1 || x(xTicks[xTicks.length - 1]) - x(epoch) > 26);

  const drawn = series.map(({ split, byEpoch }) => {
    const segments: string[] = [];
    const isolated: { epoch: number; value: number }[] = [];
    let current: { epoch: number; value: number }[] = [];
    const flush = () => {
      if (current.length === 1) isolated.push(current[0]);
      else if (current.length > 1) segments.push(current.map((point, index) => `${index ? "L" : "M"}${x(point.epoch).toFixed(1)},${y(point.value).toFixed(1)}`).join(" "));
      current = [];
    };
    for (const epoch of epochs) {
      const value = byEpoch.get(epoch);
      if (value === undefined) flush();
      else current.push({ epoch, value });
    }
    flush();
    const lastEpoch = [...byEpoch.keys()].sort((a, b) => a - b).at(-1)!;
    return { split, byEpoch, segments, isolated, end: { epoch: lastEpoch, value: byEpoch.get(lastEpoch)! } };
  });

  const endLabels = drawn.map((entry) => ({ split: entry.split, cy: y(entry.end.value), atEdge: entry.end.epoch === epochs[epochs.length - 1] }));
  const labelsFit =
    series.length > 1 &&
    endLabels.every((label) => label.atEdge) &&
    endLabels.every((label, index) => endLabels.every((other, otherIndex) => index === otherIndex || Math.abs(label.cy - other.cy) >= 13));

  const nearestEpoch = (clientX: number, bounds: DOMRect) => {
    const px = clientX - bounds.left;
    return epochs.reduce((best, epoch) => (Math.abs(x(epoch) - px) < Math.abs(x(best) - px) ? epoch : best), epochs[0]);
  };
  const onPointerMove = (event: PointerEvent<SVGRectElement>) => {
    const svg = event.currentTarget.ownerSVGElement;
    if (svg) setHover(nearestEpoch(event.clientX, svg.getBoundingClientRect()));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") return setHover(null);
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const index = hover === null ? epochs.length - 1 : epochs.indexOf(hover);
    setHover(epochs[Math.max(0, Math.min(epochs.length - 1, index + (event.key === "ArrowRight" ? 1 : -1)))]);
  };

  const hoverX = hover === null ? 0 : x(hover);
  const tooltipLeft = hoverX > MARGIN.left + plotWidth * 0.6;

  return (
    <div className={className}>
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        {series.length > 1 && (
          <ul className="flex flex-wrap items-center gap-x-3.5 gap-y-1" aria-label="Splits">
            {series.map(({ split }) => (
              <li key={split} className="flex items-center gap-1.5 text-[11.5px] text-foreground/80">
                <span aria-hidden className="h-[2px] w-4 rounded-full" style={{ background: SPLIT_COLOR[split] }} />
                {split}
              </li>
            ))}
          </ul>
        )}
        <span className="text-[11.5px] text-muted-foreground">
          {series.length === 1 ? `${series[0].split} ` : ""}
          {metric}
          {model.unit && model.unit !== "value" ? ` (${model.unit})` : ""} by epoch
        </span>
        <span className="flex-1" />
        <button
          type="button"
          aria-pressed={table}
          onClick={() => setTable(!table)}
          className="rounded-md border border-border px-2 py-px text-[11px] text-muted-foreground transition-colors hover:text-foreground aria-pressed:border-primary/40 aria-pressed:bg-primary/[0.1] aria-pressed:text-primary"
        >
          Table
        </button>
      </div>

      {table ? (
        <div className="max-h-[220px] overflow-auto rounded-[9px] border border-border">
          <table className="w-full border-collapse text-[11.5px]">
            <thead className="sticky top-0 bg-card">
              <tr className="text-left text-muted-foreground">
                <th scope="col" className="border-b border-border px-3 py-1.5 font-medium">
                  Epoch
                </th>
                {series.map(({ split }) => (
                  <th key={split} scope="col" className="border-b border-border px-3 py-1.5 text-right font-medium">
                    {split}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="font-mono tabular-nums">
              {epochs.map((epoch) => (
                <tr key={epoch} className="border-b border-border/60 last:border-b-0">
                  <th scope="row" className="px-3 py-1 text-left font-normal text-muted-foreground">
                    {epoch}
                  </th>
                  {series.map(({ split, byEpoch }) => (
                    <td key={split} className="px-3 py-1 text-right text-foreground/90">
                      {byEpoch.has(epoch) ? formatValue(byEpoch.get(epoch)!) : "-"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          ref={containerRef}
          tabIndex={0}
          role="group"
          aria-label={`${metric} by epoch for ${series.map((entry) => entry.split).join(", ")}. Use the arrow keys to read values; the Table button lists them all.`}
          onKeyDown={onKeyDown}
          onBlur={() => setHover(null)}
          className="relative rounded-[9px] outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          style={{ height: HEIGHT }}
        >
          {width > 0 && (
            <svg width={width} height={HEIGHT} className="block overflow-visible" aria-hidden>
              {ticks.map((tick) => (
                <g key={tick}>
                  <line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(tick)} y2={y(tick)} stroke="hsl(var(--border))" strokeWidth={1} />
                  <text x={MARGIN.left - 8} y={y(tick)} dy="0.32em" textAnchor="end" className="fill-muted-foreground font-mono text-[10px]" style={{ fontVariantNumeric: "tabular-nums" }}>
                    {formatTick(tick, decimals)}
                  </text>
                </g>
              ))}
              {shownXTicks.map((epoch) => (
                <text key={epoch} x={x(epoch)} y={HEIGHT - 8} textAnchor="middle" className="fill-muted-foreground font-mono text-[10px]" style={{ fontVariantNumeric: "tabular-nums" }}>
                  {epoch}
                </text>
              ))}
              {hover !== null && <line x1={hoverX} x2={hoverX} y1={MARGIN.top} y2={MARGIN.top + plotHeight} stroke="hsl(var(--foreground) / 0.35)" strokeWidth={1} />}
              {drawn.map(({ split, segments, isolated, end, byEpoch }) => (
                <g key={split}>
                  {segments.map((d, index) => (
                    <path key={index} d={d} fill="none" stroke={SPLIT_COLOR[split]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                  ))}
                  {isolated.map((point) => (
                    <circle key={point.epoch} cx={x(point.epoch)} cy={y(point.value)} r={2.5} fill={SPLIT_COLOR[split]} />
                  ))}
                  <circle cx={x(end.epoch)} cy={y(end.value)} r={4} fill={SPLIT_COLOR[split]} stroke="hsl(var(--card))" strokeWidth={2} />
                  {hover !== null && byEpoch.has(hover) && hover !== end.epoch && (
                    <circle cx={hoverX} cy={y(byEpoch.get(hover)!)} r={4} fill={SPLIT_COLOR[split]} stroke="hsl(var(--card))" strokeWidth={2} />
                  )}
                  {labelsFit && (
                    <text x={x(end.epoch) + 10} y={y(end.value)} dy="0.32em" className="fill-foreground/80 text-[11px]">
                      {split}
                    </text>
                  )}
                </g>
              ))}
              <rect
                x={MARGIN.left}
                y={MARGIN.top}
                width={plotWidth}
                height={plotHeight}
                fill="transparent"
                onPointerMove={onPointerMove}
                onPointerLeave={() => setHover(null)}
              />
            </svg>
          )}
          {hover !== null && (
            <div
              className="pointer-events-none absolute top-2 z-10 min-w-[128px] rounded-lg border border-border bg-popover px-2.5 py-2 shadow-md"
              style={tooltipLeft ? { right: width - hoverX + 10 } : { left: hoverX + 10 }}
            >
              <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">epoch {hover}</p>
              <ul className="mt-1 space-y-0.5">
                {series.map(({ split, byEpoch }) => (
                  <li key={split} className="flex items-center gap-2 text-[11.5px]">
                    <span aria-hidden className="h-[2px] w-3 rounded-full" style={{ background: SPLIT_COLOR[split] }} />
                    <span className="font-mono font-semibold tabular-nums text-foreground">{byEpoch.has(hover) ? formatValue(byEpoch.get(hover)!) : "-"}</span>
                    <span className="text-muted-foreground">{split}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** A run's complete confusion counts. One hue, more is stronger; every count is printed in its cell. */
export function ConfusionMatrix({ classes, matrix, className }: { classes: string[]; matrix: number[][]; className?: string }) {
  const max = Math.max(1, ...matrix.flat());
  return (
    <div className={cn("overflow-x-auto", className)}>
      <table className="border-separate border-spacing-[2px] text-[11px]">
        <caption className="sr-only">Confusion counts: rows are actual classes, columns are predicted classes.</caption>
        <thead>
          <tr>
            <td className="pr-2 text-right align-bottom font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground/80">actual ╲ predicted</td>
            {classes.map((name) => (
              <th key={name} scope="col" title={name} className="max-w-[72px] truncate px-1 pb-1 text-center font-medium text-muted-foreground">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.map((counts, row) => (
            <tr key={classes[row]}>
              <th scope="row" title={classes[row]} className="max-w-[120px] truncate pr-2 text-right font-medium text-muted-foreground">
                {classes[row]}
              </th>
              {counts.map((count, column) => {
                const strength = count / max;
                const alpha = count === 0 ? 0 : 0.1 + 0.85 * strength;
                return (
                  <td
                    key={column}
                    title={`actual ${classes[row]} · predicted ${classes[column]} · ${count.toLocaleString()} ${count === 1 ? "row" : "rows"}`}
                    className={cn(
                      "h-8 min-w-[44px] rounded-[5px] px-2 text-center font-mono tabular-nums transition-shadow hover:ring-2 hover:ring-primary/50",
                      count === 0 && "bg-foreground/[0.03] text-muted-foreground/70",
                      row === column && "font-semibold",
                    )}
                    style={
                      count === 0
                        ? undefined
                        : { backgroundColor: `hsl(var(--primary) / ${alpha.toFixed(3)})`, color: alpha > 0.55 ? "hsl(var(--primary-foreground))" : "hsl(var(--foreground))" }
                    }
                  >
                    {count.toLocaleString()}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
