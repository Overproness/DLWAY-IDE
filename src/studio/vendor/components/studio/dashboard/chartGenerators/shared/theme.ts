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

/** What a measure is called where a person reads it (a legend, an axis title, a tooltip, an aria-label): the name it has on the shelf, or its key when the chart
 *  was given none. A series that is a value of the Color field is its own name and is returned as it is. */
export function measureLabel(labels: Record<string, string> | undefined, key: string | null | undefined): string {
  if (key === null || key === undefined) return "";
  return labels && Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : String(key);
}

/**
 * What a chart's frame says besides its marks: the names of its measures, its legend and its tooltip. Defines, in the frame:
 *  - `measureName(key)`: what a measure is called on the shelves (see measureLabel), for every legend, axis title and tooltip drawn in the frame;
 *  - `legendRow(parent, entries, { maxWidth })`: a one-row legend of `{ label, color, swatch?, dashed? }` (swatch "square", "dot" or "line") drawn into
 *    `parent` (text baseline at y = 0). It never runs past
 *    `maxWidth`: names that do not fit are shortened, the longest first, with the whole name kept in a <title>, and series that still do not fit are counted
 *    in a closing "+N";
 *  - `escapeHtml(text)`: a name from the data, made safe to put in the tooltip's HTML;
 *  - `tipCard({ title, rows, note })`: the tooltip's one look. `rows` are `{ label, value, color?, swatch? }`; a number value is formatted with the chart's `fmt`;
 *    `swatch` is "dot" (a line or point series, the default) or "square" (a bar). Every text is escaped;
 *  - `showTip(card or html, event)`, `placeTip(event)` (follow the pointer) and `hideTip()`. The tooltip stays inside the frame: it flips to the other side of the
 *    pointer near an edge, so a chart in a small tile or a narrow window still shows all of it.
 * With `enabled` false the names and the card are still defined (legends use them) and the tooltip calls do nothing.
 */
export function chartTextSnippet(enabled: boolean, labels?: Record<string, string>): string {
  const names = `
const MEASURE_NAMES = ${JSON.stringify(labels ?? {})};
const measureName = k => (k !== null && k !== undefined && Object.prototype.hasOwnProperty.call(MEASURE_NAMES, k)) ? MEASURE_NAMES[k] : (k === null || k === undefined ? "" : String(k));
// A measure's name as a csv header cell.
const csvName = k => { const s = measureName(k); return /[",\\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const escapeHtml = s => String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const tipCard = (card) => {
  const c = card || {};
  const rows = (c.rows || []).filter(Boolean);
  const swatches = rows.some(r => r.color);
  const value = v => typeof v === "number" ? (typeof fmt === "function" ? fmt(v) : String(v)) : (v === null || v === undefined ? "" : String(v));
  let html = "";
  if (c.title !== undefined && c.title !== null && c.title !== "") {
    html += '<div style="font-weight:600;font-size:11.5px;color:${TEXT_BRIGHT};white-space:nowrap;overflow:hidden;text-overflow:ellipsis' + (rows.length ? ';margin-bottom:5px' : '') + '">' + escapeHtml(c.title) + '</div>';
  }
  if (rows.length) {
    html += '<div style="display:grid;grid-template-columns:' + (swatches ? '8px ' : '') + 'minmax(0,1fr) auto;column-gap:8px;row-gap:3px;align-items:center">';
    for (const r of rows) {
      if (swatches) html += r.color ? '<span style="width:8px;height:8px;border-radius:' + (r.swatch === "square" ? "2px" : "50%") + ';background:' + escapeHtml(r.color) + '"></span>' : '<span></span>';
      html += '<span style="color:${TEXT_DIM};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escapeHtml(r.label) + '</span>';
      html += '<span style="color:${TEXT_BRIGHT};font-weight:600;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap">' + escapeHtml(value(r.value)) + '</span>';
    }
    html += '</div>';
  }
  if (c.note) html += '<div style="margin-top:6px;padding-top:5px;border-top:1px solid ${BORDER};color:${TEXT_DIM};font-size:10.5px">' + escapeHtml(c.note) + '</div>';
  return html;
};
const legendRow = (parent, entries, opts) => {
  const o = opts || {};
  const size = o.fontSize || (typeof fontSize === "number" ? fontSize : 10);
  const maxWidth = Math.max(40, o.maxWidth || 400);
  const SWATCH = 10, INNER = 5, GAP = 14, MIN_TEXT = 28;
  const leg = parent.append("g").attr("class", o.className || "legend");
  const textWidth = t => { const n = t.node(); const w = n && n.getComputedTextLength ? n.getComputedTextLength() : 0; return w || String(t.text()).length * size * 0.6; };
  const items = entries.map(e => {
    const item = leg.append("g").attr("class", "legend-item");
    item.append("title").text(e.label);
    if (e.swatch === "line") item.append("line").attr("x1", 0).attr("x2", SWATCH).attr("y1", -4).attr("y2", -4).attr("stroke", e.color).attr("stroke-width", 2.5).attr("stroke-dasharray", e.dashed ? "3,2" : null);
    else item.append("rect").attr("width", SWATCH).attr("height", SWATCH).attr("y", -9).attr("rx", e.swatch === "dot" ? SWATCH / 2 : 2).attr("fill", e.color);
    const text = item.append("text").attr("x", SWATCH + INNER).attr("y", 0).style("font-size", size + "px").style("fill", o.color || "${TEXT_DIM}").text(e.label);
    return { item, text, label: String(e.label), width: textWidth(text) };
  });
  // the room for names: shared out so a short name keeps its length and only the long ones give way
  const room = maxWidth - items.length * (SWATCH + INNER) - GAP * Math.max(0, items.length - 1);
  if (items.reduce((s, it) => s + it.width, 0) > room) {
    const sorted = items.map(it => it.width).sort((a, b) => a - b);
    let left = room, cap = MIN_TEXT;
    for (let i = 0; i < sorted.length; i++) {
      const share = left / (sorted.length - i);
      if (sorted[i] <= share) left -= sorted[i];
      else { cap = Math.max(MIN_TEXT, share); break; }
    }
    for (const it of items) {
      if (it.width <= cap) continue;
      let lo = 0, hi = it.label.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        it.text.text(it.label.slice(0, mid) + "…");
        if (textWidth(it.text) <= cap) lo = mid; else hi = mid - 1;
      }
      it.text.text(it.label.slice(0, lo).trimEnd() + "…");
      it.width = textWidth(it.text);
    }
  }
  let x = 0, shown = 0;
  const moreWidth = size * 2.4;
  for (let i = 0; i < items.length; i++) {
    const w = SWATCH + INNER + items[i].width;
    const needsMore = i < items.length - 1;
    if (i > 0 && x + w + (needsMore ? GAP + moreWidth : 0) > maxWidth) break;
    items[i].item.attr("transform", "translate(" + x + ",0)");
    x += w + GAP;
    shown++;
  }
  items.slice(shown).forEach(it => it.item.remove());
  if (shown < items.length) {
    const more = leg.append("text").attr("class", "legend-more").attr("x", x).attr("y", 0).style("font-size", size + "px").style("fill", o.color || "${TEXT_DIM}").text("+" + (items.length - shown));
    more.append("title").text(entries.slice(shown).map(e => e.label).join(", "));
  }
  return leg;
};`.trim();
  if (!enabled) return `${names}\nconst tip = { style: () => tip, html: () => tip, node: () => null };\nconst placeTip = () => {};\nconst showTip = () => {};\nconst hideTip = () => {};`;
  return `${names}
const tip = d3.select("body").append("div")
  .attr("class","d3-tooltip").attr("role","tooltip")
  .style("position","fixed").style("pointer-events","none").style("z-index","10")
  .style("max-width","min(280px, calc(100vw - 8px))").style("box-sizing","border-box")
  .style("background","${PANEL_BG}").style("border","1px solid ${BORDER}")
  .style("border-radius","8px").style("padding","7px 10px").style("box-shadow","0 8px 24px rgba(15,23,42,0.18)")
  .style("font","11px/1.35 ui-sans-serif,system-ui,sans-serif").style("color","${TEXT_MED}")
  .style("opacity",0).style("transition","opacity .12s");
const placeTip = event => {
  const node = tip.node();
  if (!node || !event) return;
  const vw = window.innerWidth || document.documentElement.clientWidth || 0;
  const vh = window.innerHeight || document.documentElement.clientHeight || 0;
  const w = node.offsetWidth || 0, h = node.offsetHeight || 0;
  let left = event.clientX + 14, top = event.clientY + 14;
  if (vw && left + w > vw - 4) left = event.clientX - w - 14;
  if (vh && top + h > vh - 4) top = event.clientY - h - 14;
  if (vw) left = Math.max(4, Math.min(left, vw - w - 4));
  if (vh) top = Math.max(4, Math.min(top, vh - h - 4));
  tip.style("left", left + "px").style("top", top + "px");
};
const showTip = (content, event) => {
  tip.html(typeof content === "string" ? content : tipCard(content)).style("opacity",1);
  placeTip(event);
};
const hideTip = () => tip.style("opacity",0);`;
}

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