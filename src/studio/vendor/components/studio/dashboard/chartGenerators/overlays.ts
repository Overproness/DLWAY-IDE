// dashboard/chartGenerators/overlays.ts
// What a chart gets from its settings no matter which type it is: error bars, the badge that counts empty values, outlines and a glow on the marks, labels that
// drop away when the visual gets small, and the animation of the marks coming in. Each is a snippet appended after the chart's own code, which has by then
// defined everything the snippet draws against.
import type { ChartDataRow, ChartGenerator, VisualChartConfig } from "./types";
import { errorBarsSnippet, resolveErrorBars } from "./shared/errorBars";
import { BORDER, PANEL_BG, TEXT_DIM } from "./shared/theme";

/** The chart types error bars can be drawn on, and the code for where a category sits on their category axis. */
export const ERROR_BAR_TYPES: Record<string, string> = {
  column: "name => catScale(name) + catScale.bandwidth() / 2",
  bar: "name => catScale(name) + catScale.bandwidth() / 2",
  line: "name => x(name)",
};

/** Rows with an empty value in any of the measures the chart draws (only measures that are columns of the records are looked at), and how many each measure has. */
export function nullCounts(raw: readonly Record<string, unknown>[], keys: readonly string[]): { rows: number; perKey: Record<string, number> } {
  const present = keys.filter((k) => raw.length > 0 && k in raw[0]);
  const perKey: Record<string, number> = {};
  let rows = 0;
  for (const row of raw) {
    let any = false;
    for (const k of present) {
      const v = row[k];
      if (v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v))) {
        perKey[k] = (perKey[k] ?? 0) + 1;
        any = true;
      }
    }
    if (any) rows++;
  }
  return { rows, perKey };
}

/** The fields a URL action names besides the clicked mark's own value: https://example.com/{field}?region={region} names "region". */
export function urlPlaceholders(urlAction: string | undefined): string[] {
  if (!urlAction) return [];
  return [...new Set([...urlAction.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]).filter((k) => k !== "field"))];
}

/** The first row behind each category, with only the fields a URL action names: what its placeholders are filled from. */
export function urlRecordMap(raw: readonly Record<string, unknown>[], groupField: string | null | undefined, fields: readonly string[], limit = 500): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  if (!groupField || fields.length === 0) return out;
  let count = 0;
  for (const row of raw) {
    const key = String(row[groupField] ?? "");
    if (key in out) continue;
    out[key] = Object.fromEntries(fields.map((f) => [f, String(row[f] ?? "")]));
    if (++count >= limit) break;
  }
  return out;
}

const DATA_LABELS = ".bar-label, .cell-label, .dot-label, .pct-label, .outlier-label, .lollipop-label, .dumbbell-label, .butterfly-value, .mekko-value, .radar-value, .sunburst-label, .radar-tick, .matrix-axis";

export function overlaySnippets(type: string, data: ChartDataRow[], raw: Record<string, unknown>[], cfg: VisualChartConfig): string {
  const parts: string[] = [];

  if (cfg.errorBars && ERROR_BAR_TYPES[type] && cfg.measureKeys[0]) {
    parts.push(errorBarsSnippet(resolveErrorBars(data, raw, cfg.rawGroupByField, cfg.measureKeys[0], cfg.errorBars), cfg.errorBars, ERROR_BAR_TYPES[type]));
  }

  const border = cfg.markBorder, halo = cfg.markHalo;
  if ((border && border.width > 0) || (halo && halo.radius > 0)) {
    // An outline is drawn as four hard shadows one step to each side, and a glow as a soft one: neither touches the stroke the chart uses to show a selection.
    const shadows: string[] = [];
    if (border && border.width > 0) {
      const w = border.width, c = border.color || "#ffffff";
      shadows.push(`drop-shadow(${w}px 0 0 ${c})`, `drop-shadow(-${w}px 0 0 ${c})`, `drop-shadow(0 ${w}px 0 ${c})`, `drop-shadow(0 -${w}px 0 ${c})`);
    }
    if (halo && halo.radius > 0) shadows.push(`drop-shadow(0 0 ${halo.radius}px ${halo.color || "#6366f1"})`);
    parts.push(`
(function () {
  const old = document.getElementById("dlway-mark-style");
  if (old) old.remove();
  const st = document.createElement("style");
  st.id = "dlway-mark-style";
  st.textContent = ".interactive-mark { filter: ${shadows.join(" ")}; }";
  document.head.appendChild(st);
})();`.trim());
  }

  if (cfg.autoHideLabels !== false) {
    parts.push(`
if (width < 300 || height < 170) d3.selectAll("${DATA_LABELS}").style("display", "none");`.trim());
  }

  if (cfg.showNullBadge !== false) {
    const { rows, perKey } = nullCounts(raw, cfg.measureKeys);
    if (rows > 0) {
      const detail = Object.entries(perKey).map(([k, n]) => `${cfg.measureLabels?.[k] ?? k}: ${n}`).join(", ");
      const text = `${rows} null${rows === 1 ? "" : "s"}`;
      const title = `${rows} row${rows === 1 ? " has" : "s have"} no value (${detail}); ${rows === 1 ? "it is" : "they are"} left out of the totals and averages.`;
      parts.push(`
(function () {
  const old = document.querySelector(".null-badge");
  if (old) old.remove();
  const badge = document.createElement("div");
  badge.className = "null-badge";
  badge.textContent = ${JSON.stringify(text)};
  badge.title = ${JSON.stringify(title)};
  badge.setAttribute("data-nulls", ${rows});
  Object.assign(badge.style, { position: "fixed", right: "6px", bottom: "4px", padding: "1px 7px", borderRadius: "9px", fontSize: "10px", background: "${PANEL_BG}", border: "1px solid ${BORDER}", color: "${TEXT_DIM}", zIndex: "5", cursor: "help" });
  document.body.appendChild(badge);
})();`.trim());
    }
  }

  // marks picked in another visual that this one only highlights: the marks that match stay, the rest dim
  if (cfg.highlight && cfg.highlight.values.length > 0) {
    parts.push(`
(function () {
  const keep = new Set(${JSON.stringify(cfg.highlight.values.map(String))});
  const nameOf = d => d && (d.name !== undefined ? d.name : d.data && d.data.name !== undefined ? d.data.name : d.key !== undefined ? d.key : d.id);
  d3.selectAll(".interactive-mark").style("opacity", function (d) { const n = nameOf(d); return n === undefined || n === null || keep.has(String(n)) ? null : 0.2; });
})();`.trim());
  }

  // what triggers a pick: pointing at a mark (the mark's own click is run, so each chart picks the way it always has) or a command in its menu
  if (cfg.actionTrigger === "hover" || cfg.actionTrigger === "menu") {
    parts.push(`
(function () {
  if (typeof __dlwayEmit !== "function") return;
  const original = __dlwayEmit;
  let pointing = false;
  __dlwayEmit = function (kind, value, field, path) { if (kind === "cross-filter" && !pointing) return; original(kind, value, field, path); };
  ${cfg.actionTrigger === "hover" ? `
  const run = function () { pointing = true; this.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); pointing = false; };
  d3.selectAll(".interactive-mark").on("mouseenter.pick", run).on("mouseleave.pick", run);` : ""}
})();`.trim());
  }

  // points of a line that stand out are ringed with the reason; a badge counts the months that have no data
  if (cfg.anomalies && cfg.anomalies.length > 0 && type === "line") {
    parts.push(`
(function () {
  const found = ${JSON.stringify(cfg.anomalies)};
  const flagged = new Map(found.filter(a => a.kind !== "missing").map(a => [a.name, a]));
  d3.selectAll("circle.dot-series").each(function (d) {
    const a = d && flagged.get(d.name);
    if (!a) return;
    d3.select(this).attr("r", 6).attr("stroke", "#ef4444").attr("stroke-width", 2.5).attr("data-anomaly", a.kind);
    const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    title.textContent = a.text;
    this.appendChild(title);
  });
  const missing = found.filter(a => a.kind === "missing");
  if (missing.length > 0) {
    const badge = document.createElement("div");
    badge.className = "anomaly-badge";
    badge.textContent = missing.length === 1 ? "1 month with no data" : missing.length + " months with no data";
    badge.title = missing.map(a => a.text).join(" ");
    badge.setAttribute("data-missing", missing.map(a => a.name).join(","));
    Object.assign(badge.style, { position: "fixed", left: "6px", bottom: "4px", padding: "1px 7px", borderRadius: "9px", fontSize: "10px", background: "${PANEL_BG}", border: "1px solid #ef4444", color: "${TEXT_DIM}", zIndex: "5", cursor: "help" });
    document.body.appendChild(badge);
  }
})();`.trim());
  }

  // another visual shown in a small window while a mark is pointed at: the page is told which mark and where
  if (cfg.tooltipWidgetId && cfg.rawGroupByField) {
    parts.push(`
(function () {
  const nameOf = d => d && (d.name !== undefined ? d.name : d.data && d.data.name !== undefined ? d.data.name : d.key !== undefined ? d.key : d.id);
  const tell = function (type, event, d) {
    const n = d === undefined ? undefined : nameOf(d);
    window.parent.postMessage({ source: "dlway-chart", type: type, widgetId: ${JSON.stringify(cfg.widgetId ?? null)}, field: ${JSON.stringify(cfg.rawGroupByField)}, value: n === undefined || n === null ? "" : String(n), x: event ? event.clientX : 0, y: event ? event.clientY : 0 }, "*");
  };
  d3.selectAll(".interactive-mark")
    .on("mouseenter.tip", function (event, d) { tell("mark-hover", event, d); })
    .on("mousemove.tip", function (event, d) { tell("mark-hover", event, d); })
    .on("mouseleave.tip", function (event) { tell("mark-hover-end", event); });
})();`.trim());
  }

  // a URL action that names other fields of the row behind the mark ({region}, {category}): filled from the first row of the clicked category
  const placeholders = urlPlaceholders(cfg.urlAction);
  if (placeholders.length > 0 && /^https?:\/\//i.test(cfg.urlAction ?? "")) {
    parts.push(`
(function () {
  if (typeof __dlwayEmit !== "function") return;
  const original = __dlwayEmit;
  const rows = ${JSON.stringify(urlRecordMap(raw, cfg.rawGroupByField, placeholders))};
  const template = ${JSON.stringify(cfg.urlAction)};
  __dlwayEmit = function (kind, value, field, path) {
    if (kind !== "cross-filter") return original(kind, value, field, path);
    const row = rows[String(value)] || {};
    const url = template.replace(/\\{([^{}]+)\\}/g, function (m, k) { return encodeURIComponent(k === "field" ? value : (row[k] === undefined ? "" : row[k])); });
    window.parent.postMessage({ source: "dlway-chart", type: "url-action", url: url, widgetId: ${JSON.stringify(cfg.widgetId ?? null)} }, "*");
  };
})();`.trim());
  }

  if (cfg.animate) {
    parts.push(`
d3.selectAll(".interactive-mark").style("opacity", 0).transition().duration(700).delay((d, i) => Math.min(i * 18, 500)).style("opacity", null);`.trim());
  }

  // the last thing the frame does: say that the chart is drawn, and how long the frame took to get there
  if (cfg.reportRender) {
    parts.push(`window.parent.postMessage({ source: "dlway-chart", type: "rendered", widgetId: ${JSON.stringify(cfg.widgetId ?? null)}, ms: Math.round(performance.now() * 10) / 10 }, "*");`);
  }

  return parts.join("\n");
}

/** A generator that also draws what the chart's settings add to any chart. */
export function withOverlays(type: string, base: ChartGenerator): ChartGenerator {
  return (data, raw, cfg) => {
    const code = base(data, raw, cfg);
    if (code.startsWith("//")) return code;
    const extra = overlaySnippets(type, data, raw, cfg);
    return extra ? `${code}\n${extra}` : code;
  };
}
