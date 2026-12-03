"use client";

// Several runs' curves of one metric on one axis. Identity is colour and line style together (the Studio's three validated series slots, solid then dashed), so six lines stay tellable apart and
// colour is never the only difference; each line keeps its slot while it stays selected. A seed group is its mean with the 95% interval of the mean as a faint band.

import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";

export interface OverlaySeries {
  id: string;
  label: string;
  /** 0 to 5: decides the colour (slot % 3) and the line style (dashed above 2). */
  slot: number;
  points: { epoch: number; value: number; low?: number | null; high?: number | null }[];
}

export const OVERLAY_SLOTS = 6;
const COLORS = ["var(--viz-1)", "var(--viz-2)", "var(--viz-3)"];
export const seriesColor = (slot: number) => COLORS[slot % 3];
export const seriesDash = (slot: number) => (slot >= 3 ? "6 4" : undefined);
const MARGIN = { top: 10, right: 14, bottom: 24, left: 52 };

const format = (value: number) => String(Number(value.toPrecision(4)));

function ticksOf(low: number, high: number, count = 4): number[] {
  if (low === high) {
    low -= Math.abs(low) * 0.5 || 1;
    high += Math.abs(high) * 0.5 || 1;
  }
  const rough = (high - low) / count;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].find((m) => rough / magnitude <= m)! * magnitude;
  const out: number[] = [];
  for (let v = Math.floor(low / step) * step; v <= Math.ceil(high / step) * step + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}

export function OverlayChart({ metric, series, height = 260 }: { metric: string; series: OverlaySeries[]; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const epochs = useMemo(() => [...new Set(series.flatMap((s) => s.points.map((p) => p.epoch)))].sort((a, b) => a - b), [series]);
  const all = series.flatMap((s) => s.points.flatMap((p) => [p.value, p.low ?? p.value, p.high ?? p.value]));
  const ticks = all.length ? ticksOf(Math.min(...all), Math.max(...all)) : [0, 1];
  const low = ticks[0];
  const high = ticks[ticks.length - 1];
  const inner = { width: Math.max(0, width - MARGIN.left - MARGIN.right), height: height - MARGIN.top - MARGIN.bottom };
  const x = (epoch: number) => MARGIN.left + (epochs.length > 1 ? ((epoch - epochs[0]) / (epochs[epochs.length - 1] - epochs[0])) * inner.width : inner.width / 2);
  const y = (value: number) => MARGIN.top + inner.height - ((value - low) / (high - low || 1)) * inner.height;
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - box.left;
    setHover(epochs.reduce((best, epoch) => (Math.abs(x(epoch) - px) < Math.abs(x(best) - px) ? epoch : best), epochs[0] ?? 0));
  };
  const shown = hover === null ? [] : series.flatMap((s) => {
    const point = s.points.find((p) => p.epoch === hover);
    return point ? [{ series: s, point }] : [];
  });

  return (
    <div>
      <ul className="mb-1.5 flex flex-wrap gap-x-4 gap-y-1" aria-label="Series">
        {series.map((s) => (
          <li key={s.id} className="flex items-center gap-1.5 text-[11.5px] text-foreground/90">
            <svg width="22" height="8" aria-hidden>
              <line x1="0" y1="4" x2="22" y2="4" stroke={seriesColor(s.slot)} strokeWidth="2" strokeDasharray={seriesDash(s.slot)} />
            </svg>
            {s.label}
          </li>
        ))}
      </ul>
      <div ref={ref} className="relative">
        {width > 0 && epochs.length > 0 && (
          <svg width={width} height={height} role="img" aria-label={`${metric} by epoch for ${series.length} runs`} onPointerMove={move} onPointerLeave={() => setHover(null)}>
            {ticks.map((tick) => (
              <g key={tick}>
                <line x1={MARGIN.left} x2={width - MARGIN.right} y1={y(tick)} y2={y(tick)} className="stroke-border" strokeWidth="1" />
                <text x={MARGIN.left - 6} y={y(tick)} textAnchor="end" dominantBaseline="middle" className="fill-muted-foreground font-mono text-[10px]">{format(tick)}</text>
              </g>
            ))}
            {[epochs[0], epochs[Math.floor((epochs.length - 1) / 2)], epochs[epochs.length - 1]].filter((v, i, a) => a.indexOf(v) === i).map((epoch) => (
              <text key={epoch} x={x(epoch)} y={height - 6} textAnchor="middle" className="fill-muted-foreground font-mono text-[10px]">{epoch}</text>
            ))}
            {series.map((s) => {
              const band = s.points.filter((p) => typeof p.low === "number" && typeof p.high === "number");
              return (
                <g key={s.id}>
                  {band.length > 1 && <path d={`M${band.map((p) => `${x(p.epoch)},${y(p.high!)}`).join("L")}L${[...band].reverse().map((p) => `${x(p.epoch)},${y(p.low!)}`).join("L")}Z`} fill={seriesColor(s.slot)} opacity="0.14" />}
                  <polyline fill="none" stroke={seriesColor(s.slot)} strokeWidth="2" strokeLinejoin="round" strokeDasharray={seriesDash(s.slot)} points={s.points.map((p) => `${x(p.epoch)},${y(p.value)}`).join(" ")} />
                  {s.points.length === 1 && <circle cx={x(s.points[0].epoch)} cy={y(s.points[0].value)} r="4" fill={seriesColor(s.slot)} />}
                </g>
              );
            })}
            {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={MARGIN.top} y2={MARGIN.top + inner.height} className="stroke-muted-foreground" strokeDasharray="2 3" />}
            {shown.map(({ series: s, point }) => (
              <circle key={s.id} cx={x(point.epoch)} cy={y(point.value)} r="4" fill={seriesColor(s.slot)} stroke="hsl(var(--background))" strokeWidth="2" />
            ))}
          </svg>
        )}
        {hover !== null && shown.length > 0 && (
          <div className="pointer-events-none absolute right-2 top-2 rounded-md border border-border bg-popover px-2 py-1.5 text-[11px] shadow-sm">
            <p className="font-mono text-muted-foreground">epoch {hover} · {metric}</p>
            {shown.map(({ series: s, point }) => (
              <p key={s.id} className="flex items-center gap-1.5">
                <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: seriesColor(s.slot) }} />
                <span className="text-foreground">{format(point.value)}</span>
                <span className="text-muted-foreground">{s.label}</span>
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
