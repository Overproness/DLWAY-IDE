"use client";
// ROC curves of the models scored in a project, drawn as plain SVG: true positive rate against false positive rate, one line per model, the
// diagonal a model that guesses at random would follow, and each model's area under the curve in the legend.
import type { RocSeries } from "@/lib/ml/modelResults";

const COLORS = ["#7C48F9", "#DE6EFE", "#22C55E", "#F59E0B", "#0EA5E9", "#EF4444", "#14B8A6", "#A3A3A3"];
const W = 420;
const H = 320;
const PAD = { left: 46, right: 14, top: 12, bottom: 40 };
const X = (v: number) => PAD.left + v * (W - PAD.left - PAD.right);
const Y = (v: number) => H - PAD.bottom - v * (H - PAD.top - PAD.bottom);

export function RocCurveChart({ series, emptyHint }: { series: RocSeries[]; emptyHint: string }) {
  if (series.length === 0) return <p className="grid h-full place-items-center p-4 text-center text-xs text-muted-foreground">{emptyHint}</p>;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <div className="flex h-full flex-wrap items-center gap-4 p-3">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-full max-h-80 min-w-0 flex-1" role="img" aria-label="ROC curves: true positive rate against false positive rate">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={X(0)} x2={X(1)} y1={Y(t)} y2={Y(t)} stroke="currentColor" strokeOpacity={0.08} />
            <line x1={X(t)} x2={X(t)} y1={Y(0)} y2={Y(1)} stroke="currentColor" strokeOpacity={0.08} />
            <text x={X(0) - 8} y={Y(t) + 3} textAnchor="end" fontSize={10} fill="currentColor" fillOpacity={0.6}>{t}</text>
            <text x={X(t)} y={Y(0) + 14} textAnchor="middle" fontSize={10} fill="currentColor" fillOpacity={0.6}>{t}</text>
          </g>
        ))}
        <line x1={X(0)} y1={Y(0)} x2={X(1)} y2={Y(1)} stroke="currentColor" strokeOpacity={0.35} strokeDasharray="4 4" />
        {series.map((s, i) => (
          <polyline key={s.model} fill="none" stroke={COLORS[i % COLORS.length]} strokeWidth={2} strokeLinejoin="round"
            points={[{ x: 0, y: 0 }, ...s.points, { x: 1, y: 1 }].map((p) => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(" ")} />
        ))}
        <text x={(X(0) + X(1)) / 2} y={H - 6} textAnchor="middle" fontSize={11} fill="currentColor" fillOpacity={0.75}>False positive rate</text>
        <text x={12} y={(Y(0) + Y(1)) / 2} textAnchor="middle" fontSize={11} fill="currentColor" fillOpacity={0.75} transform={`rotate(-90 12 ${(Y(0) + Y(1)) / 2})`}>True positive rate</text>
      </svg>
      <ul className="min-w-40 space-y-1.5 text-xs">
        {series.map((s, i) => (
          <li key={s.model} className="flex items-center gap-2">
            <span className="h-0.5 w-4 shrink-0 rounded" style={{ background: COLORS[i % COLORS.length] }} />
            <span className="truncate" title={s.model}>{s.model}</span>
            <span className="ml-auto font-mono tabular-nums text-muted-foreground">{s.auc === null ? "–" : `AUC ${s.auc.toFixed(3)}`}</span>
          </li>
        ))}
        <li className="flex items-center gap-2 text-muted-foreground">
          <span className="h-0 w-4 shrink-0 border-t border-dashed border-current" />
          Random guessing (AUC 0.5)
        </li>
      </ul>
    </div>
  );
}
