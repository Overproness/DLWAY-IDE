"use client";

// The X-ray on the canvas (M10, §4.4): the depth strip beside the graph (each weighted layer's gradient norm, on a log scale, top to bottom as the data flows), and the selected layer's
// measures over the probes in the Inspector, with its activation histograms stacked epoch after epoch. One hue throughout: more ink is a larger number.

import type { NodeXray } from "@/lib/xray/view";
import type { XrayFinding } from "@/lib/xray/rules";
import { cn } from "@/lib/utils";
import { MicroLabel } from "./ui";

export const exp = (value: number) => (value === 0 ? "0" : value.toExponential(1));

/** The tint a layer card takes for its gradient level: one hue, light to dark. */
export const xrayTint = (level: number | null | undefined) => (typeof level === "number" ? `color-mix(in srgb, hsl(var(--primary)) ${Math.round(6 + level * 38)}%, transparent)` : undefined);

export function XrayDepthStrip({ layers, onSelect }: { layers: { nodeId: string; title: string; xray: NodeXray }[]; onSelect: (id: string) => void }) {
  const weighted = layers.filter((layer) => layer.xray.grad !== null);
  if (weighted.length === 0) return null;
  return (
    <aside aria-label="Gradient norm by depth" className="pointer-events-auto absolute bottom-[110px] right-4 top-[7.5rem] z-10 flex w-[168px] flex-col overflow-y-auto rounded-[10px] border border-border bg-background/90 p-2 backdrop-blur-sm">
      <MicroLabel>Gradient by depth</MicroLabel>
      <p className="mb-1.5 text-[10.5px] leading-snug text-muted-foreground">log scale, input first</p>
      <ul className="space-y-1">
        {weighted.map(({ nodeId, title, xray }) => (
          <li key={nodeId}>
            <button type="button" onClick={() => onSelect(nodeId)} className="w-full rounded px-1 py-0.5 text-left hover:bg-foreground/[0.05]" title={`${title}: gradient norm ${exp(xray.grad!)}`}>
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate text-[11px] text-foreground/90">{title}</span>
                <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{exp(xray.grad!)}</span>
              </span>
              <span className="mt-0.5 block h-1.5 rounded-full bg-foreground/[0.06]">
                <span className="block h-1.5 rounded-full bg-primary" style={{ width: `${Math.max(3, Math.round((xray.level ?? 0) * 100))}%` }} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}

function Spark({ label, values, format }: { label: string; values: number[]; format: (value: number) => string }) {
  if (values.length === 0) return null;
  const width = 150;
  const height = 24;
  const low = Math.min(...values);
  const high = Math.max(...values);
  const x = (i: number) => (values.length > 1 ? (i / (values.length - 1)) * width : width / 2);
  const y = (v: number) => (high > low ? height - 2 - ((v - low) / (high - low)) * (height - 4) : height / 2);
  return (
    <div className="flex items-center justify-between gap-2" title={`${label}: ${values.map(format).join(", ")}`}>
      <span className="w-[74px] shrink-0 text-[11px] text-muted-foreground">{label}</span>
      <svg width={width} height={height} role="img" aria-label={`${label} over ${values.length} probes, now ${format(values.at(-1)!)}`} className="shrink-0">
        <polyline fill="none" stroke="var(--viz-1)" strokeWidth="2" points={values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
        <circle cx={x(values.length - 1)} cy={y(values.at(-1)!)} r="2.5" fill="var(--viz-1)" />
      </svg>
      <span className="w-[52px] shrink-0 text-right font-mono text-[10.5px] text-foreground/90">{format(values.at(-1)!)}</span>
    </div>
  );
}

/** The histograms of each probe, one thin ridge each, the first epoch at the top. */
function Ridgeline({ histograms }: { histograms: NodeXray["histograms"] }) {
  const shown = histograms.length > 8 ? [...histograms.slice(0, 2), ...histograms.slice(-6)] : histograms;
  if (shown.length === 0) return null;
  const width = 270;
  const row = 22;
  const low = Math.min(...shown.map((h) => h.min));
  const high = Math.max(...shown.map((h) => h.max));
  return (
    <div>
      <p className="text-[11px] text-muted-foreground">Activations by epoch</p>
      <svg width={width + 28} height={shown.length * row + 14} role="img" aria-label="Activation histograms by epoch">
        {shown.map((h, i) => {
          const max = Math.max(...h.counts, 1);
          const bin = (h.max - h.min || 1) / h.counts.length;
          const x = (value: number) => 28 + ((value - low) / (high - low || 1)) * width;
          const points = h.counts.map((c, b) => `${x(h.min + (b + 0.5) * bin)},${(i + 1) * row - (c / max) * (row - 3)}`);
          return (
            <g key={`${h.epoch}-${i}`}>
              <text x="0" y={(i + 1) * row - 2} className="fill-muted-foreground font-mono text-[9px]">{h.epoch}</text>
              <path d={`M${x(h.min)},${(i + 1) * row} L${points.join(" L")} L${x(h.max)},${(i + 1) * row} Z`} fill="var(--viz-1)" fillOpacity="0.25" stroke="var(--viz-1)" strokeWidth="1" />
            </g>
          );
        })}
        <text x="28" y={shown.length * row + 11} className="fill-muted-foreground font-mono text-[9px]">{exp(low)}</text>
        <text x={width + 28} y={shown.length * row + 11} textAnchor="end" className="fill-muted-foreground font-mono text-[9px]">{exp(high)}</text>
      </svg>
    </div>
  );
}

export function XraySection({ xray, findings }: { xray: NodeXray; findings: XrayFinding[] }) {
  return (
    <section aria-label="X-ray" className="space-y-2 border-t border-border/70 pt-4">
      <MicroLabel>X-ray</MicroLabel>
      <Spark label="gradient" values={xray.series.grad} format={exp} />
      <Spark label="update ratio" values={xray.series.update} format={exp} />
      <Spark label="dead units" values={xray.series.dead} format={(v) => `${Math.round(v * 100)}%`} />
      <Spark label="saturated" values={xray.series.saturated} format={(v) => `${Math.round(v * 100)}%`} />
      <Ridgeline histograms={xray.histograms} />
      {findings.map((finding) => (
        <p key={finding.id} className={cn("text-[11.5px] leading-snug", finding.severity === "error" ? "text-hub-danger" : finding.severity === "warning" ? "text-hub-warn" : "text-muted-foreground")}>
          {finding.title}. {finding.why}
        </p>
      ))}
    </section>
  );
}
