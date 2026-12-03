"use client";
// The Tune tab's plots, as SVG on the app's theme tokens: how the best score improved trial by trial, and one line per trial across every setting
// (parallel coordinates), the best trial drawn on top.

import { useMemo } from "react";
import { bestSoFar, parallelCoordinates } from "@/lib/ml/tune/analysis";
import type { Direction, SearchSpace, Trial } from "@/lib/ml/tune/types";
import { niceTicks } from "@/lib/ml/explain/plotData";

const GRID = "hsl(var(--border))";
const TEXT = "hsl(var(--muted-foreground))";
const BEST = "var(--viz-2)";
const OTHER = "var(--viz-1)";

const fmt = (v: number): string => (v === 0 ? "0" : Math.abs(v) >= 100 ? v.toFixed(0) : String(Number(v.toPrecision(3))));

/** Every trial's score as a dot, and a line for the best so far. */
export function ProgressPlot({ trials, direction, baseline }: { trials: readonly Trial[]; direction: Direction; baseline?: number }) {
  const points = useMemo(() => bestSoFar(trials, direction), [trials, direction]);
  const pruned = useMemo(() => trials.filter((t) => t.state === "pruned" && t.value !== null), [trials]);
  if (points.length === 0) return <p className="text-xs text-muted-foreground">No trial has finished yet.</p>;

  const WIDTH = 720;
  const HEIGHT = 200;
  const M = { left: 56, right: 14, top: 10, bottom: 28 };
  const all = [...points.map((p) => p.value), ...points.map((p) => p.best), ...(baseline !== undefined ? [baseline] : [])];
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 0.1;
  const maxTrial = Math.max(1, ...trials.map((t) => t.number));
  const x = (n: number): number => M.left + (n / maxTrial) * (WIDTH - M.left - M.right);
  const y = (v: number): number => M.top + (1 - (v - (lo - pad)) / (hi - lo + 2 * pad)) * (HEIGHT - M.top - M.bottom);
  // The line steps: it holds its value until a trial beats it.
  const stepped = points.map((p, i) => (i === 0 ? `M${x(p.number).toFixed(1)} ${y(p.best).toFixed(1)}` : `L${x(p.number).toFixed(1)} ${y(points[i - 1].best).toFixed(1)} L${x(p.number).toFixed(1)} ${y(p.best).toFixed(1)}`)).join(" ");

  return (
    <svg role="img" aria-label="Score of each trial and the best so far" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="w-full max-w-3xl">
      {niceTicks(lo - pad, hi + pad, 4).map((t) => (
        <g key={t}>
          <line x1={M.left} x2={WIDTH - M.right} y1={y(t)} y2={y(t)} stroke={GRID} />
          <text x={M.left - 6} y={y(t) + 3.5} textAnchor="end" fontSize={10} fill={TEXT}>
            {fmt(t)}
          </text>
        </g>
      ))}
      {baseline !== undefined && (
        <g>
          <line x1={M.left} x2={WIDTH - M.right} y1={y(baseline)} y2={y(baseline)} stroke={TEXT} strokeDasharray="4 3" />
          <text x={WIDTH - M.right} y={y(baseline) - 4} textAnchor="end" fontSize={10} fill={TEXT}>
            current settings
          </text>
        </g>
      )}
      <text x={(M.left + WIDTH - M.right) / 2} y={HEIGHT - 4} textAnchor="middle" fontSize={10.5} fill="hsl(var(--foreground))">
        Trial
      </text>
      {pruned.map((t) => (
        <circle key={`p${t.number}`} cx={x(t.number)} cy={y(t.value as number)} r={2.5} fill="none" stroke={TEXT} />
      ))}
      {points.map((p) => (
        <circle key={p.number} cx={x(p.number)} cy={y(p.value)} r={3} fill={OTHER} fillOpacity={0.6} />
      ))}
      <path d={stepped} fill="none" stroke={BEST} strokeWidth={2} />
    </svg>
  );
}

/** One line per trial across an axis per setting, then the score. */
export function ParallelPlot({ trials, space, direction }: { trials: readonly Trial[]; space: SearchSpace; direction: Direction }) {
  const data = useMemo(() => parallelCoordinates(trials, space, direction), [trials, space, direction]);
  if (data.lines.length === 0) return null;

  const WIDTH = 720;
  const HEIGHT = 230;
  const M = { left: 30, right: 30, top: 26, bottom: 32 };
  const axes = data.axes.length + 1;
  const ax = (i: number): number => M.left + (i / Math.max(1, axes - 1)) * (WIDTH - M.left - M.right);
  const ay = (p: number): number => M.top + (1 - p) * (HEIGHT - M.top - M.bottom);
  const path = (positions: (number | null)[], score: number): string => {
    const pts = [...positions, score].map((p, i) => (p === null ? null : ([ax(i), ay(p)] as const)));
    // A setting that does not apply to a trial leaves a gap; the line joins the settings either side of it.
    return pts.filter((p): p is readonly [number, number] => p !== null).map(([px, py], i) => `${i === 0 ? "M" : "L"}${px.toFixed(1)} ${py.toFixed(1)}`).join(" ");
  };
  const ordered = [...data.lines].sort((a, b) => Number(a.best) - Number(b.best));

  return (
    <svg role="img" aria-label="Every trial across its settings and score" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="w-full max-w-3xl">
      {data.axes.map((axis, i) => (
        <g key={axis.param}>
          <line x1={ax(i)} x2={ax(i)} y1={M.top} y2={HEIGHT - M.bottom} stroke={GRID} />
          <text x={ax(i)} y={12} textAnchor="middle" fontSize={10.5} fill="hsl(var(--foreground))">
            {axis.label.length > 16 ? `${axis.label.slice(0, 15)}…` : axis.label}
          </text>
          <text x={ax(i)} y={HEIGHT - M.bottom + 12} textAnchor="middle" fontSize={9} fill={TEXT}>
            {axis.from}
          </text>
          <text x={ax(i)} y={M.top - 3} textAnchor="middle" fontSize={9} fill={TEXT}>
            {axis.to}
          </text>
        </g>
      ))}
      <line x1={ax(axes - 1)} x2={ax(axes - 1)} y1={M.top} y2={HEIGHT - M.bottom} stroke={GRID} />
      <text x={ax(axes - 1)} y={12} textAnchor="middle" fontSize={10.5} fill="hsl(var(--foreground))">
        Score
      </text>
      {ordered.map((line) => (
        <path
          key={line.number}
          d={path(line.positions, line.score)}
          fill="none"
          stroke={line.best ? BEST : OTHER}
          strokeOpacity={line.best ? 1 : line.state === "pruned" ? 0.2 : 0.4}
          strokeWidth={line.best ? 2.5 : 1}
          strokeDasharray={line.state === "pruned" ? "3 3" : undefined}
        />
      ))}
    </svg>
  );
}
