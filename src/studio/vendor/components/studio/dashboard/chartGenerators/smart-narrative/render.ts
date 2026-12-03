import { htmlRootSnippet } from "../shared/html";
import { TEXT_BRIGHT, TEXT_DIM } from "../shared/theme";
import type { ChartDataRow } from "../types";
import type { SmartNarrativeChartConfig } from "./types";

function fmtNum(n: number): string {
  if (!isFinite(n)) return "-";
  const abs = Math.abs(n);
  if (abs >= 1e9) return (n / 1e9).toFixed(1) + "B";
  if (abs >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (abs >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

// Every sentence is computed once here, at generation time (plain TS over the already-
// aggregated `data`), rather than as runtime D3/JS like every other chart — there's no
// interactivity to wire up, just a handful of numbers to summarize, so this stays simpler and
// more obviously correct than re-deriving the same stats inside the generated script.
function buildNarrative(data: ChartDataRow[], key: string): string[] {
  const rows = data
    .map((d) => ({ name: String(d.name ?? ""), value: Number(d[key]) || 0 }))
    .filter((d) => d.name !== "");
  if (rows.length === 0) return ["No data to summarize."];

  const total = rows.reduce((s, r) => s + r.value, 0);
  const sorted = [...rows].sort((a, b) => b.value - a.value);
  const top = sorted[0];
  const bottom = sorted[sorted.length - 1];
  const sentences: string[] = [];

  sentences.push(
    `Across ${rows.length} categor${rows.length === 1 ? "y" : "ies"}, total ${key} is ${fmtNum(total)}.`,
  );

  if (top && total !== 0) {
    const pct = (top.value / total) * 100;
    sentences.push(`"${top.name}" leads with ${fmtNum(top.value)} (${pct.toFixed(1)}% of the total).`);
  }
  if (bottom && bottom.name !== top?.name) {
    sentences.push(`"${bottom.name}" is lowest at ${fmtNum(bottom.value)}.`);
  }

  // Trend direction — only when every category name is itself numeric (e.g. a Year axis),
  // since a trend sentence over an unordered/categorical axis wouldn't mean anything.
  const numericNames = rows.every((r) => r.name.trim() !== "" && !isNaN(Number(r.name)));
  if (numericNames && rows.length >= 2) {
    const byAxis = [...rows].sort((a, b) => Number(a.name) - Number(b.name));
    const first = byAxis[0];
    const last = byAxis[byAxis.length - 1];
    if (first.value !== 0) {
      const changePct = ((last.value - first.value) / Math.abs(first.value)) * 100;
      const direction = changePct > 0.5 ? "rose" : changePct < -0.5 ? "fell" : "stayed roughly flat";
      sentences.push(
        direction === "stayed roughly flat"
          ? `From ${first.name} to ${last.name}, ${key} stayed roughly flat.`
          : `From ${first.name} to ${last.name}, ${key} ${direction} ${Math.abs(changePct).toFixed(1)}%.`,
      );
    }
  }

  return sentences;
}

export function buildSmartNarrativeCode(data: ChartDataRow[], cfg: SmartNarrativeChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Smart Narrative needs at least one measure`;

  const sentences = buildNarrative(data, key);
  const titleHtml = cfg.title?.trim() ? `<div style="font-weight:600;font-size:${(cfg.fontSize ?? 11) + 3}px;color:${TEXT_BRIGHT};margin-bottom:8px">${cfg.title.trim()}</div>` : "";
  const bodyHtml = sentences.map((s) => `<p style="margin:0 0 8px 0;line-height:1.5">${s}</p>`).join("");

  return `
${htmlRootSnippet}
root.style.padding = "14px 16px";
root.style.fontSize = "${cfg.fontSize ?? 12}px";
root.style.color = "${TEXT_DIM}";
root.innerHTML = ${JSON.stringify(titleHtml + bodyHtml)};
`.trim();
}
