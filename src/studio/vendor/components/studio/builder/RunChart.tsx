"use client";

// A training run's metric by epoch: one line for the training rows, one for validation.
//
// The two colours are the Studio's validated series slots (--viz-1 and --viz-2 in globals.css),
// fixed to the split — train is always slot 1 — so a run that reports no validation never repaints
// the training line. Nothing is smoothed, and an epoch a split did not report leaves a gap.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

export interface ChartSeries {
  key: "train" | "validation";
  points: { epoch: number; value: number }[];
}

const COLOR: Record<ChartSeries["key"], string> = { train: "var(--viz-1)", validation: "var(--viz-2)" };
const MARGIN = { top: 8, right: 14, bottom: 22, left: 46 };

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
  const ticks: number[] = [];
  for (let value = Math.floor(min / step) * step; value <= Math.ceil(max / step) * step + step * 1e-9; value += step) ticks.push(Number(value.toPrecision(12)));
  return { ticks, decimals: Math.max(0, Math.min(8, -Math.floor(Math.log10(step) + 1e-9))) };
}

export function formatMetric(value: number): string {
  return String(Number(value.toPrecision(4)));
}

/** Something that happened at a point on the x axis: a dashed line down the chart, with its words on hover. */
export interface ChartMarker {
  epoch: number;
  label: string;
}

export function RunChart({ metric, series, height, markers }: { metric: string; series: ChartSeries[]; height: number; markers?: ChartMarker[] }) {
  const [containerRef, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const shown = useMemo(() => series.filter((entry) => entry.points.length > 0), [series]);
  const epochs = useMemo(() => [...new Set(shown.flatMap((entry) => entry.points.map((point) => point.epoch)))].sort((a, b) => a - b), [shown]);
  if (epochs.length === 0) return null;

  const values = shown.flatMap((entry) => entry.points.map((point) => point.value));
  let low = Math.min(...values);
  let high = Math.max(...values);
  // A metric that barely moves is drawn as the flat line it is, on an axis of readable numbers —
  // not stretched until floating-point noise fills the plot.
  const least = Math.max(Math.abs(high), Math.abs(low)) * 1e-3 || 1e-6;
  if (high - low < least) {
    const middle = (high + low) / 2;
    low = middle - least / 2;
    high = middle + least / 2;
  }
  const { ticks, decimals } = niceTicks(low >= 0 && low <= high * 0.35 ? 0 : low, high);
  const yMin = ticks[0];
  const yMax = ticks[ticks.length - 1];
  const plotWidth = Math.max(40, width - MARGIN.left - MARGIN.right);
  const plotHeight = height - MARGIN.top - MARGIN.bottom;
  const first = epochs[0];
  const last = epochs[epochs.length - 1];
  const x = (epoch: number) => (first === last ? MARGIN.left + plotWidth / 2 : MARGIN.left + ((epoch - first) / (last - first)) * plotWidth);
  const y = (value: number) => MARGIN.top + (1 - (value - yMin) / (yMax - yMin)) * plotHeight;

  const step = Math.max(1, Math.ceil(epochs.length / 6));
  const xTicks = epochs.filter((epoch, index) => index % step === 0 || epoch === last).filter((epoch) => epoch === last || x(last) - x(epoch) > 24);

  const drawn = shown.map((entry) => {
    const byEpoch = new Map(entry.points.map((point) => [point.epoch, point.value]));
    // A line breaks where an epoch is missing; a point with no neighbour is drawn as a dot.
    const runs: { epoch: number; value: number }[][] = [];
    let current: { epoch: number; value: number }[] = [];
    for (const epoch of epochs) {
      const value = byEpoch.get(epoch);
      if (value === undefined) {
        if (current.length) runs.push(current);
        current = [];
      } else current.push({ epoch, value });
    }
    if (current.length) runs.push(current);
    const end = entry.points[entry.points.length - 1];
    return { key: entry.key, byEpoch, runs, end };
  });

  const nearest = (clientX: number, bounds: DOMRect) => {
    const px = clientX - bounds.left;
    return epochs.reduce((best, epoch) => (Math.abs(x(epoch) - px) < Math.abs(x(best) - px) ? epoch : best), first);
  };
  const onPointerMove = (event: PointerEvent<SVGRectElement>) => {
    const svg = event.currentTarget.ownerSVGElement;
    if (svg) setHover(nearest(event.clientX, svg.getBoundingClientRect()));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") return setHover(null);
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const index = hover === null ? epochs.length - 1 : epochs.indexOf(hover);
    setHover(epochs[Math.max(0, Math.min(epochs.length - 1, index + (event.key === "ArrowRight" ? 1 : -1)))]);
  };

  const hoverX = hover === null ? 0 : x(hover);

  return (
    <div>
      <div
        ref={containerRef}
        tabIndex={0}
        role="group"
        aria-label={`${metric} by epoch for ${shown.map((entry) => entry.key).join(" and ")}. Use the arrow keys to read values.`}
        onKeyDown={onKeyDown}
        onBlur={() => setHover(null)}
        className="relative rounded-md outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
        style={{ height }}
      >
        {width > 0 && (
          <svg width={width} height={height} className="block overflow-visible" aria-hidden>
            {ticks.map((tick) => (
              <g key={tick}>
                <line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(tick)} y2={y(tick)} stroke="hsl(var(--border))" strokeWidth={1} />
                <text x={MARGIN.left - 8} y={y(tick)} dy="0.32em" textAnchor="end" className="fill-muted-foreground font-mono text-[10px]" style={{ fontVariantNumeric: "tabular-nums" }}>
                  {Math.abs(tick) >= 1000 ? Math.round(tick).toLocaleString() : tick.toFixed(decimals)}
                </text>
              </g>
            ))}
            {xTicks.map((epoch) => (
              <text key={epoch} x={x(epoch)} y={height - 6} textAnchor="middle" className="fill-muted-foreground font-mono text-[10px]" style={{ fontVariantNumeric: "tabular-nums" }}>
                {epoch}
              </text>
            ))}
            {markers
              ?.filter((marker) => marker.epoch >= first && marker.epoch <= last)
              .map((marker, index) => (
                <g key={`${marker.epoch}-${index}`}>
                  <line x1={x(marker.epoch)} x2={x(marker.epoch)} y1={MARGIN.top} y2={MARGIN.top + plotHeight} stroke="var(--hub-warn)" strokeWidth={1.5} strokeDasharray="4 3" />
                  <title>{marker.label}</title>
                </g>
              ))}
            {hover !== null && <line x1={hoverX} x2={hoverX} y1={MARGIN.top} y2={MARGIN.top + plotHeight} stroke="hsl(var(--foreground) / 0.35)" strokeWidth={1} />}
            {drawn.map(({ key, runs, end, byEpoch }) => (
              <g key={key}>
                {runs.map((run, index) =>
                  run.length === 1 ? (
                    <circle key={index} cx={x(run[0].epoch)} cy={y(run[0].value)} r={2.5} fill={COLOR[key]} />
                  ) : (
                    <path
                      key={index}
                      d={run.map((point, i) => `${i ? "L" : "M"}${x(point.epoch).toFixed(1)},${y(point.value).toFixed(1)}`).join(" ")}
                      fill="none"
                      stroke={COLOR[key]}
                      strokeWidth={2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  ),
                )}
                <circle cx={x(end.epoch)} cy={y(end.value)} r={4} fill={COLOR[key]} stroke="hsl(var(--background))" strokeWidth={2} />
                {hover !== null && hover !== end.epoch && byEpoch.has(hover) && (
                  <circle cx={hoverX} cy={y(byEpoch.get(hover)!)} r={4} fill={COLOR[key]} stroke="hsl(var(--background))" strokeWidth={2} />
                )}
              </g>
            ))}
            <rect x={MARGIN.left} y={MARGIN.top} width={plotWidth} height={plotHeight} fill="transparent" onPointerMove={onPointerMove} onPointerLeave={() => setHover(null)} />
          </svg>
        )}
        {hover !== null && (
          <div
            className="pointer-events-none absolute top-1 z-10 min-w-[120px] rounded-lg border border-border bg-popover px-2.5 py-1.5 shadow-md"
            style={hoverX > MARGIN.left + plotWidth * 0.6 ? { right: width - hoverX + 10 } : { left: hoverX + 10 }}
          >
            <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">epoch {hover}</p>
            <ul className="mt-1 space-y-0.5">
              {drawn.map(({ key, byEpoch }) => (
                <li key={key} className="flex items-center gap-2 text-[11.5px]">
                  <span aria-hidden className="h-[2px] w-3 rounded-full" style={{ background: COLOR[key] }} />
                  <span className="font-mono font-semibold tabular-nums text-foreground">{byEpoch.has(hover) ? formatMetric(byEpoch.get(hover)!) : "-"}</span>
                  <span className="text-muted-foreground">{key}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {shown.length > 1 && (
        <ul className="mt-1 flex items-center gap-x-3.5 pl-[46px]" aria-label="Splits">
          {shown.map((entry) => (
            <li key={entry.key} className="flex items-center gap-1.5 text-[11px] text-foreground/80">
              <span aria-hidden className="h-[2px] w-4 rounded-full" style={{ background: COLOR[entry.key] }} />
              {entry.key}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
