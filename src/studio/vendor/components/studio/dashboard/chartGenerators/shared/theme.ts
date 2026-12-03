  // dashboard/chartGenerators/theme.ts
  // Shared palette, font, and grid helpers injected into D3 chart code.

// Ordered so that neighbours differ as much as they can: a chart of two series (a Yes/No split, an actual against a target) gets the first two colours, and those
// must not be two blues. Indigo and amber are opposite on the colour wheel; green, red and cyan follow, then the colours closest to the first ones.
export const DEFAULT_PALETTE = [
  "#6366f1","#f59e0b","#10b981","#ef4444",
  "#06b6d4","#ec4899","#8b5cf6","#3b82f6",
];

// These resolve to CSS custom properties (defined on the iframe document's
// :root by ChartArea.buildD3Iframe, switched per the app's actual light/dark
// theme) rather than literal hex — so every generator that interpolates
// these into a `.style.xxx`/`.attr("fill"/"stroke")` value automatically
// tracks the app theme with zero per-generator changes. Do NOT feed these
// into d3.color()/d3.lab()/d3.interpolate*() — those parse literal CSS color
// syntax and can't resolve var() references; use a literal hex there instead.
export const DARK_BG    = "var(--dlway-chart-bg)";
export const PANEL_BG   = "var(--dlway-chart-panel)";
export const BORDER     = "var(--dlway-chart-border)";
export const TEXT_DIM   = "var(--dlway-chart-text-dim)";
export const TEXT_MED   = "var(--dlway-chart-text-med)";
export const TEXT_BRIGHT = "var(--dlway-chart-text-bright)";
export const GRID_DASH  = "var(--dlway-chart-grid-dash)";

export function paletteSnippet(custom?: string[]): string {
  const colors = custom && custom.length > 0 ? custom : DEFAULT_PALETTE;
  return `const COLORS = ${JSON.stringify(colors)};`;
}

/** The colours a person chose for particular categories (a column chart's bars, a donut's slices), as a lookup by name. `categoryColor(name, fallback)` is the colour
 *  chosen for that name, or `fallback`, the one the palette would give it. */
export function categoryColorsSnippet(colors?: Record<string, string>): string {
  return `const CATEGORY_COLORS = ${JSON.stringify(colors ?? {})};
const categoryColor = (name, fallback) => Object.prototype.hasOwnProperty.call(CATEGORY_COLORS, name) ? CATEGORY_COLORS[name] : fallback;`;
}

export const fmtSnippet = `
const fmt = v => {
  if(v==null||isNaN(v)) return "";
  const n = +v;
  if(Math.abs(n)>=1e6) return (n/1e6).toFixed(1)+"M";
  if(Math.abs(n)>=1e3) return (n/1e3).toFixed(1)+"K";
  return n % 1 === 0 ? String(n) : n.toFixed(2);
};`.trim();

// Row-level chart types (scatter/packed-bubble/azure-maps) synthesize "Row <n>" as a raw record's
// fallback `name` when no Detail/Legend dimension is bound (Dashboard.tsx's
// computeWidgetChartData, the "true row-level" branch) — needed to keep D3 keyed joins, click
// selection, and CSV export stable and unique per point, but not something worth showing the user
// as a label. This strips it back out at DISPLAY time only — the underlying `name` is untouched,
// so keying/export/selection logic elsewhere in a generator must keep reading `d.name` directly,
// never `rowLabel(d.name)`. String check, not a regex literal, to avoid any escaping ambiguity
// once this is embedded inside another template literal.
export const rowLabelSnippet = `
const rowLabel = n => (typeof n === "string" && n.indexOf("Row ") === 0 && !isNaN(Number(n.slice(4)))) ? "" : n;
`.trim();

export const tooltipDiv = `
const tip = d3.select("body").append("div")
  .attr("class","d3-tooltip")
  .style("position","fixed").style("pointer-events","none")
  .style("background","${PANEL_BG}").style("border","1px solid ${BORDER}")
  .style("border-radius","6px").style("padding","6px 10px")
  .style("font-size","11px").style("color","${TEXT_MED}")
  .style("opacity",0).style("transition","opacity .12s");
const showTip = (html, event) => {
  tip.html(html).style("opacity",1)
    .style("left",(event.clientX+14)+"px").style("top",(event.clientY-32)+"px");
};
const hideTip = () => tip.style("opacity",0);`.trim();

/**
 * Emits a cross-filter (click) or drill-through (right-click) request up to
 * Dashboard.tsx, which resolves it against page/widget state (see
 * effectiveConditionsFor / the message listener in Dashboard.tsx). No-ops
 * silently if there's no bound dimension to filter by. When `urlAction` is
 * set, a click opens the templated URL (via the parent window, since the
 * chart iframe's sandbox has no allow-popups) instead of cross-filtering —
 * right-click/drill-through is unaffected.
 */
export function crossFilterEmitSnippet(
  rawGroupByField: string | null | undefined,
  widgetId: string | undefined,
  urlAction?: string | null,
): string {
  return `
function __dlwayEmit(kind, value, field, path) {
  ${urlAction ? `
  if (kind === "cross-filter") {
    const url = ${JSON.stringify(urlAction)}.replace("{field}", encodeURIComponent(value));
    window.parent.postMessage({ source: "dlway-chart", type: "url-action", url, widgetId: ${JSON.stringify(widgetId ?? null)} }, "*");
    return;
  }` : ""}
  ${rawGroupByField ? `
  window.parent.postMessage({ source: "dlway-chart", type: kind, field: field || ${JSON.stringify(rawGroupByField)}, value, path, widgetId: ${JSON.stringify(widgetId ?? null)}, multi: !!(window.event && (window.event.ctrlKey || window.event.metaKey)) }, "*");
  ` : "/* no bound dimension, cross-filter/drill-through unavailable */"}
}`.trim();
}

/** Centered title text for chart types that build their own custom SVG (not the shared cartesian frame). */
export function titleSnippet(title: string | undefined, fontSize = 10, color?: string): string {
  const t = title?.trim();
  if (!t) return "";
  return `
svg_.append("text").attr("x", svgWidth / 2).attr("y", 16).attr("text-anchor", "middle")
  .style("font-size", "${fontSize + 2}px").style("font-weight", "600").style("fill", "${color?.trim() || TEXT_BRIGHT}")
  .text(${JSON.stringify(t)});`.trim();
}