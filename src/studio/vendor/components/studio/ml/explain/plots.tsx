"use client";
// The Explain tab's plots, drawn as SVG on the app's theme tokens: bars for how much each feature matters, a beeswarm of every explained row, a
// dependence plot of one feature, a waterfall for one row. Orange pushes a prediction up and blue pushes it down (the chart colours --viz-2 and --viz-1).

import { useMemo } from "react";
import { beeswarmLane, formatShap, niceTicks, rankFeatures, waterfallSteps } from "@/lib/ml/explain/plotData";
import type { PermutationResult, ShapExplanation } from "@/lib/ml/explain/types";

const UP = "var(--viz-2)";
const DOWN = "var(--viz-1)";
const GRID = "hsl(var(--border))";
const TEXT = "hsl(var(--muted-foreground))";

const colourAt = (t: number): string => `color-mix(in srgb, ${UP} ${Math.round(t * 100)}%, ${DOWN})`;

/** A bar per feature: mean |SHAP|, widest first. */
export function ImpactBars({ items, limit = 15, unit, label }: { items: { feature: string; value: number; spread?: number }[]; limit?: number; unit?: string; label: string }) {
  const shown = items.slice(0, limit);
  const top = Math.max(1e-12, ...shown.map((i) => Math.max(i.value, 0) + (i.spread ?? 0)));
  return (
    <ul aria-label={label} className="space-y-1">
      {shown.map((item) => (
        <li key={item.feature} className="grid grid-cols-[minmax(80px,180px)_1fr_auto] items-center gap-2 text-xs">
          <span className="truncate" title={item.feature}>
            {item.feature}
          </span>
          <span className="relative block h-3.5 rounded-sm bg-foreground/[0.05]">
            <span className="absolute inset-y-0 left-0 rounded-sm" style={{ width: `${(Math.max(item.value, 0) / top) * 100}%`, background: UP }} />
            {item.spread !== undefined && item.spread > 0 && (
              <span
                aria-hidden
                className="absolute top-1/2 h-px bg-foreground/70"
                style={{ left: `${(Math.max(0, item.value - item.spread) / top) * 100}%`, width: `${(Math.min(top, item.value + item.spread) - Math.max(0, item.value - item.spread)) / top * 100}%` }}
              />
            )}
          </span>
          <span className="w-24 text-right font-mono tabular-nums text-muted-foreground">
            {formatShap(item.value)}
            {unit ?? ""}
            {item.spread !== undefined ? ` ± ${formatShap(item.spread)}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function SummaryBars({ explanation, limit }: { explanation: ShapExplanation; limit?: number }) {
  const items = useMemo(() => rankFeatures(explanation).map((r) => ({ feature: r.feature, value: r.impact })), [explanation]);
  return <ImpactBars items={items} limit={limit} label="Mean absolute SHAP value by feature" />;
}

export function PermutationBars({ result, limit }: { result: PermutationResult; limit?: number }) {
  const items = useMemo(() => [...result.features].sort((a, b) => b.mean - a.mean).map((f) => ({ feature: f.feature, value: f.mean, spread: f.std })), [result]);
  return <ImpactBars items={items} limit={limit} label={`Drop in ${result.metric} when a feature is shuffled`} />;
}

/** One lane per feature, a dot per row at its SHAP value, coloured by the row's value of the feature. */
export function Beeswarm({ explanation, limit = 10 }: { explanation: ShapExplanation; limit?: number }) {
  const lanes = useMemo(() => rankFeatures(explanation).slice(0, limit), [explanation, limit]);
  const dots = useMemo(() => lanes.map((lane) => beeswarmLane(explanation, lane.index)), [explanation, lanes]);
  const extent = useMemo(() => Math.max(1e-9, ...dots.flatMap((lane) => lane.map((d) => Math.abs(d.shap)))), [dots]);

  const LABEL = 150;
  const WIDTH = 720;
  const LANE = 26;
  const TOP = 6;
  const height = TOP + lanes.length * LANE + 26;
  const x = (v: number): number => LABEL + ((v + extent) / (2 * extent)) * (WIDTH - LABEL - 12);
  const ticks = niceTicks(-extent, extent, 8);

  return (
    <div>
      <svg role="img" aria-label="SHAP value of every explained row, by feature" viewBox={`0 0 ${WIDTH} ${height}`} className="w-full" style={{ maxHeight: height * 1.4 }}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={TOP} y2={height - 20} stroke={GRID} strokeWidth={t === 0 ? 1.5 : 1} />
            <text x={x(t)} y={height - 6} textAnchor="middle" fontSize={10} fill={TEXT}>
              {formatShap(t)}
            </text>
          </g>
        ))}
        {lanes.map((lane, i) => {
          const cy = TOP + i * LANE + LANE / 2;
          return (
            <g key={lane.feature}>
              {i > 0 && <line x1={8} x2={WIDTH - 6} y1={cy - LANE / 2} y2={cy - LANE / 2} stroke={GRID} strokeWidth={0.5} strokeDasharray="2 3" />}
              <text x={LABEL - 8} y={cy + 3.5} textAnchor="end" fontSize={11} fill="hsl(var(--foreground))">
                {lane.feature.length > 22 ? `${lane.feature.slice(0, 21)}…` : lane.feature}
              </text>
              {dots[i].map((d) => (
                <circle key={d.row} cx={x(d.shap)} cy={cy + d.jitter * (LANE - 8)} r={2.6} fill={d.colour === null ? "hsl(var(--muted-foreground))" : colourAt(d.colour)} fillOpacity={0.8} />
              ))}
            </g>
          );
        })}
      </svg>
      <div className="mt-1 flex items-center justify-end gap-2 text-[10px] text-muted-foreground">
        <span>Low value</span>
        <span aria-hidden className="h-1.5 w-24 rounded-full" style={{ background: `linear-gradient(to right, ${DOWN}, ${UP})` }} />
        <span>High value</span>
      </div>
    </div>
  );
}

/** One feature: its value against its SHAP value, a dot per row. A feature of words is spread along its categories. */
export function DependencePlot({ explanation, featureIndex }: { explanation: ShapExplanation; featureIndex: number }) {
  const points = useMemo(() => {
    const raw = explanation.rows.map((r) => r.values[featureIndex]);
    const numeric = raw.every((v) => v === null || typeof v === "number");
    const categories = numeric ? [] : [...new Set(raw.map((v) => String(v ?? "(none)")))].sort();
    return {
      numeric,
      categories,
      list: explanation.rows.map((r, i) => ({ value: numeric ? (raw[i] as number | null) : categories.indexOf(String(raw[i] ?? "(none)")), shap: r.shap[featureIndex], i })),
    };
  }, [explanation, featureIndex]);

  const WIDTH = 720;
  const HEIGHT = 240;
  const M = { left: 52, right: 14, top: 10, bottom: 34 };
  const finite = points.list.filter((p) => p.value !== null) as { value: number; shap: number; i: number }[];
  const xs = finite.map((p) => p.value);
  const xMin = xs.length ? Math.min(...xs) : 0;
  const xMax = xs.length ? Math.max(...xs) : 1;
  const ys = points.list.map((p) => p.shap);
  const yMin = Math.min(0, ...ys);
  const yMax = Math.max(0, ...ys);
  const x = (v: number): number => M.left + (xMax === xMin ? 0.5 : (v - xMin) / (xMax - xMin)) * (WIDTH - M.left - M.right);
  const y = (v: number): number => M.top + (1 - (yMax === yMin ? 0.5 : (v - yMin) / (yMax - yMin))) * (HEIGHT - M.top - M.bottom);
  const xTicks = points.numeric ? niceTicks(xMin, xMax, 6) : points.categories.map((_, i) => i);

  return (
    <svg role="img" aria-label={`SHAP value against ${explanation.features[featureIndex]}`} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="w-full max-w-2xl">
      {niceTicks(yMin, yMax, 4).map((t) => (
        <g key={t}>
          <line x1={M.left} x2={WIDTH - M.right} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth={t === 0 ? 1.5 : 1} />
          <text x={M.left - 6} y={y(t) + 3.5} textAnchor="end" fontSize={10} fill={TEXT}>
            {formatShap(t)}
          </text>
        </g>
      ))}
      {xTicks.map((t) => (
        <text key={t} x={x(t)} y={HEIGHT - 16} textAnchor="middle" fontSize={10} fill={TEXT}>
          {points.numeric ? formatShap(t) : (points.categories[t] ?? "").slice(0, 14)}
        </text>
      ))}
      <text x={(M.left + WIDTH - M.right) / 2} y={HEIGHT - 3} textAnchor="middle" fontSize={10.5} fill="hsl(var(--foreground))">
        {explanation.features[featureIndex]}
      </text>
      {finite.map((p) => (
        <circle key={p.i} cx={x(p.value) + (points.numeric ? 0 : ((p.i * 37) % 17) - 8)} cy={y(p.shap)} r={3} fill={p.shap >= 0 ? UP : DOWN} fillOpacity={0.75} />
      ))}
    </svg>
  );
}

/** One row: from the base value, each feature's push, to what the model gave. */
export function Waterfall({ explanation, rowIndex }: { explanation: ShapExplanation; rowIndex: number }) {
  const row = explanation.rows[rowIndex];
  const steps = useMemo(() => (row ? waterfallSteps(row, explanation.features, explanation.baseValue) : []), [row, explanation.features, explanation.baseValue]);
  if (!row) return null;
  const all = [explanation.baseValue, row.prediction, ...steps.flatMap((s) => [s.from, s.to])];
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const pad = (hi - lo) * 0.06 || 1;

  const LABEL = 190;
  const WIDTH = 720;
  const ROW = 24;
  const height = (steps.length + 2) * ROW + 28;
  const VALUES = 70;
  const x = (v: number): number => LABEL + ((v - (lo - pad)) / (hi - lo + 2 * pad)) * (WIDTH - LABEL - VALUES - 8);
  const rows = [
    { label: "Average prediction", from: lo - pad, to: explanation.baseValue, kind: "total" as const, detail: formatShap(explanation.baseValue) },
    ...steps.map((s) => ({
      label: s.value !== undefined && s.value !== null ? `${s.label} = ${typeof s.value === "number" ? formatShap(s.value) : s.value}` : s.label,
      from: s.from,
      to: s.to,
      kind: (s.delta >= 0 ? "up" : "down") as "up" | "down",
      detail: `${s.delta >= 0 ? "+" : ""}${formatShap(s.delta)}`,
    })),
    { label: "This row's prediction", from: lo - pad, to: row.prediction, kind: "total" as const, detail: formatShap(row.prediction) },
  ];
  return (
    <svg role="img" aria-label="How one row's prediction is made up" viewBox={`0 0 ${WIDTH} ${height}`} className="w-full" style={{ maxHeight: height * 1.4 }}>
      <line x1={x(explanation.baseValue)} x2={x(explanation.baseValue)} y1={0} y2={height - 24} stroke={GRID} strokeDasharray="3 3" />
      {rows.map((r, i) => {
        const cy = 4 + i * ROW;
        const left = Math.min(x(r.from), x(r.to));
        const width = Math.max(2, Math.abs(x(r.to) - x(r.from)));
        return (
          <g key={`${r.label}-${i}`}>
            <text x={LABEL - 8} y={cy + ROW / 2 + 1} textAnchor="end" fontSize={11} fill="hsl(var(--foreground))">
              {r.label.length > 30 ? `${r.label.slice(0, 29)}…` : r.label}
            </text>
            <rect x={left} y={cy + 3} width={width} height={ROW - 8} rx={2} fill={r.kind === "up" ? UP : r.kind === "down" ? DOWN : "hsl(var(--muted-foreground) / 0.5)"} />
            <text x={WIDTH - 6} y={cy + ROW / 2 + 1} fontSize={10.5} fill={r.kind === "total" ? "hsl(var(--foreground))" : TEXT} textAnchor="end">
              {r.detail}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
