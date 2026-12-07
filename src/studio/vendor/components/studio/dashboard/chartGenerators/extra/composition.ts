// Composition charts drawn on their own frames: marimekko (mosaic), calendar heat map and sunburst.
import { TEXT_DIM, TEXT_MED, PANEL_BG, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow, VisualChartConfig } from "../types";
import { dayNumber, isoDay } from "../shared/dates";
import { exportSnippet, legendCode, needs, plainFrame } from "./common";
import { compareText } from "@/lib/text/compareText";

// ── marimekko ───────────────────────────────────────────────────────────────────

export function buildMarimekkoCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 10);
  if (keys.length < 2 || data.length === 0) return needs("A marimekko chart needs a category on Columns and two or more segments (several measures, or one measure split by a Color field).");
  const totals = (d: ChartDataRow): number => keys.reduce((s, k) => s + Math.max(0, Number(d[k]) || 0), 0);
  data = [...data].filter((d) => totals(d) > 0);
  data = sortedByTotal(data, totals, cfg);
  const op = (cfg.opacity ?? 90) / 100;
  return `
${plainFrame(cfg, { minWidth: 320, minHeight: 220 })}
const data = ${JSON.stringify(data)};
const keys = ${JSON.stringify(keys)};
const marginLeft = 44, marginRight = 12, marginBottom = 44;
const legendH = keys.length > 1 ? 20 : 0;
const marginTop = titleH + legendH + 8;
const w = svgWidth - marginLeft - marginRight, h = svgHeight - marginTop - marginBottom;
const colTotal = d => d3.sum(keys, k => Math.max(0, +d[k] || 0));
const grand = d3.sum(data, colTotal) || 1;
const y = d3.scaleLinear().domain([0, 1]).range([h, 0]);
const g = svg_.append("g").attr("class", "marimekko").attr("transform", "translate(" + marginLeft + "," + marginTop + ")");
let cursor = 0;
const cells = [];
data.forEach(d => {
  const t = colTotal(d);
  const x0 = (cursor / grand) * w, x1 = ((cursor + t) / grand) * w;
  cursor += t;
  let cum = 0;
  keys.forEach((k, i) => {
    const v = Math.max(0, +d[k] || 0);
    cells.push({ name: d.name, key: k, i, v, share: t ? v / t : 0, colShare: t / grand, x: x0, w: Math.max(0, x1 - x0 - 2), y0: cum / (t || 1), y1: (cum + v) / (t || 1), total: t });
    cum += v;
  });
});
g.append("g").attr("class", "axis axis-y").call(d3.axisLeft(y).ticks(4).tickFormat(v => Math.round(v * 100) + "%"))
  .call(a => { a.select(".domain").remove(); a.selectAll("text").style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}"); });
const rects = g.selectAll(".mekko-cell").data(cells).join("rect").attr("class", "mekko-cell interactive-mark")
  .attr("x", c => c.x).attr("width", c => c.w).attr("y", c => y(c.y1)).attr("height", c => Math.max(0, y(c.y0) - y(c.y1) - 1))
  .attr("fill", c => COLORS[c.i % COLORS.length]).attr("opacity", ${op});
hover(rects, c => tipHtml(c.name, [[c.key, fmt(c.v)], ["Share of " + c.name, (c.share * 100).toFixed(1) + "%"], ["Share of all", (c.colShare * c.share * 100).toFixed(1) + "%"]]));
select(rects, c => c.name);
${cfg.showLabels ? `g.selectAll(".mekko-value").data(cells.filter(c => c.w > 34 && (y(c.y0) - y(c.y1)) > 14)).join("text").attr("class", "mekko-value")
  .attr("x", c => c.x + c.w / 2).attr("y", c => (y(c.y0) + y(c.y1)) / 2).attr("dy", "0.32em").attr("text-anchor", "middle")
  .style("font-size", (fontSize - 1) + "px").style("fill", "#fff").text(c => Math.round(c.share * 100) + "%");` : ""}
const cols = data.map(d => ({ name: d.name, x: 0, w: 0, total: colTotal(d) }));
let pos = 0;
cols.forEach(c => { c.x = (pos / grand) * w; pos += c.total; c.w = (pos / grand) * w - c.x; });
g.selectAll(".mekko-label").data(cols).join("text").attr("class", "mekko-label")
  .attr("x", c => c.x + c.w / 2).attr("y", h + 14).attr("text-anchor", "middle")
  .style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}")
  .text(c => c.w < String(c.name).length * fontSize * 0.55 ? String(c.name).slice(0, Math.max(1, Math.floor(c.w / (fontSize * 0.55)))) : c.name);
g.selectAll(".mekko-width").data(cols).join("text").attr("class", "mekko-width")
  .attr("x", c => c.x + c.w / 2).attr("y", h + 28).attr("text-anchor", "middle")
  .style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_MED}").text(c => c.w > 30 ? fmt(c.total) : "");
${(cfg.showLegend ?? true) ? legendCode("keys", "titleH + 4") : ""}
${exportSnippet("marimekko-chart.svg", `"name", ...keys`, "data.map(d => [d.name, ...keys.map(k => d[k])])")}
svg_.attr("role", "img").attr("aria-label", "Marimekko chart of " + keys.length + " segments across " + data.length + " categories");
`.trim();
}

function sortedByTotal(data: ChartDataRow[], totals: (d: ChartDataRow) => number, cfg: VisualChartConfig): ChartDataRow[] {
  const order = cfg.sortOrder;
  if (order === "asc") return [...data].sort((a, b) => totals(a) - totals(b));
  if (order === "axis-asc") return [...data].sort((a, b) => compareText(String(a.name), String(b.name)));
  if (order === "axis-desc") return [...data].sort((a, b) => compareText(String(b.name), String(a.name)));
  if (order === "custom" && cfg.customSortValues?.length) return applySortOrder(data, "__total", "custom", cfg.customSortValues);
  return [...data].sort((a, b) => totals(b) - totals(a));
}

// ── calendar heat map ─────────────────────────────────────────────────────────────

export { dayNumber };

export function buildCalendarCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return needs("A calendar heat map needs a date on Columns and a measure.");
  const days = data
    .map((d) => ({ name: String(d.name), day: dayNumber(d.name), v: Number(d[key]) || 0 }))
    .filter((d): d is { name: string; day: number; v: number } => d.day !== null)
    .map((d) => ({ ...d, label: isoDay(d.day) }));
  if (days.length === 0) return needs("None of the values on Columns could be read as a date (for example 2024-03-05).");
  const op = (cfg.opacity ?? 90) / 100;
  return `
${plainFrame(cfg, { minWidth: 360, minHeight: 160 })}
const key = ${JSON.stringify(key)};
const days = ${JSON.stringify(days)};
const byDay = new Map(days.map(d => [d.day, d]));
const vmin = d3.min(days, d => d.v), vmax = d3.max(days, d => d.v);
const shade = v => 0.18 + 0.82 * (vmax === vmin ? 1 : (v - vmin) / (vmax - vmin));
const utc = n => new Date(n * 864e5);
const monday = n => (utc(n).getUTCDay() + 6) % 7;
const years = Array.from(new Set(days.map(d => utc(d.day).getUTCFullYear()))).sort((a, b) => a - b);
const marginLeft = 34, marginTop = titleH + 8, blockGap = 20;
const cell = Math.max(6, Math.min(18, Math.floor((svgWidth - marginLeft - 12) / 54)));
const blockH = 7 * cell + 22;
const neededH = marginTop + years.length * (blockH + blockGap);
d3.select(svg).attr("height", Math.max(svgHeight, neededH));
// month and weekday names in the viewer's own language
const monthNames = d3.range(12).map(m => new Date(Date.UTC(2000, m, 1)).toLocaleDateString(undefined, { month: "short", timeZone: "UTC" }));
const weekdayNames = d3.range(7).map(i => new Date(Date.UTC(2024, 0, 1 + i)).toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" }));
const g = svg_.append("g").attr("class", "calendar");
const cells = [];
years.forEach((year, yi) => {
  const jan1 = Date.UTC(year, 0, 1) / 864e5, dec31 = Date.UTC(year, 11, 31) / 864e5;
  const oy = marginTop + yi * (blockH + blockGap);
  g.append("text").attr("class", "cal-year").attr("x", 0).attr("y", oy + 10).style("font-size", (fontSize + 1) + "px").style("font-weight", "600").style("fill", "${TEXT_MED}").text(year);
  [weekdayNames[0], weekdayNames[2], weekdayNames[4]].forEach((name, i) => g.append("text").attr("class", "cal-weekday").attr("x", marginLeft - 6).attr("y", oy + 22 + (i * 2) * cell + cell * 0.75).attr("text-anchor", "end")
    .style("font-size", (fontSize - 2) + "px").style("fill", "${TEXT_DIM}").text(name));
  for (let n = jan1; n <= dec31; n++) {
    const week = Math.floor((n - jan1 + monday(jan1)) / 7);
    const rec = byDay.get(n);
    cells.push({ n, year, x: marginLeft + week * cell, y: oy + 22 + monday(n) * cell, rec, date: utc(n) });
    if (utc(n).getUTCDate() === 1) g.append("text").attr("class", "cal-month").attr("x", marginLeft + week * cell).attr("y", oy + 16)
      .style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}").text(monthNames[utc(n).getUTCMonth()]);
  }
});
const rects = g.selectAll(".cal-cell").data(cells).join("rect")
  .attr("class", c => c.rec ? "cal-cell cal-has interactive-mark" : "cal-cell cal-empty")
  .attr("x", c => c.x).attr("y", c => c.y).attr("width", cell - 2).attr("height", cell - 2).attr("rx", 2)
  .attr("fill", c => c.rec ? COLORS[0] : "${PANEL_BG}").attr("fill-opacity", c => c.rec ? shade(c.rec.v) * ${op} : 1)
  .attr("stroke", c => c.rec ? "none" : "${BORDER}").attr("stroke-width", c => c.rec ? 0 : 0.5);
const has = rects.filter(c => !!c.rec);
hover(has, c => tipHtml(c.rec.label, [[key, fmt(c.rec.v)]]));
select(has, c => c.rec.name);
${exportSnippet("calendar-heat-map.svg", `"date", key`, "days.map(d => [d.label, d.v])")}
svg_.attr("role", "img").attr("aria-label", "Calendar heat map of " + measureName(key) + " over " + days.length + " days");
`.trim();
}

// ── sunburst ─────────────────────────────────────────────────────────────────────

export interface SunburstArc {
  name: string;
  parent: string | null;
  level: 1 | 2;
  value: number;
  start: number;
  end: number;
  index: number;
}

/** The two rings of a sunburst: the categories on Columns (inner) and, within each, the segments (outer). Angles are in radians from 12 o'clock. */
export function sunburstArcs(data: readonly ChartDataRow[], keys: readonly string[]): { arcs: SunburstArc[]; total: number } {
  const rows = data
    .map((d) => ({ name: String(d.name), parts: keys.map((k) => ({ key: k, v: Math.max(0, Number(d[k]) || 0) })) }))
    .map((r) => ({ ...r, total: r.parts.reduce((s, p) => s + p.v, 0) }))
    .filter((r) => r.total > 0);
  const total = rows.reduce((s, r) => s + r.total, 0);
  const arcs: SunburstArc[] = [];
  let at = 0;
  rows.forEach((r, i) => {
    const start = (at / total) * 2 * Math.PI;
    arcs.push({ name: r.name, parent: null, level: 1, value: r.total, start, end: ((at + r.total) / total) * 2 * Math.PI, index: i });
    if (keys.length > 1) {
      let inner = at;
      r.parts.forEach((p, j) => {
        if (p.v <= 0) return;
        arcs.push({ name: p.key, parent: r.name, level: 2, value: p.v, start: (inner / total) * 2 * Math.PI, end: ((inner + p.v) / total) * 2 * Math.PI, index: j });
        inner += p.v;
      });
    }
    at += r.total;
  });
  return { arcs, total };
}

export function buildSunburstCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 20);
  if (keys.length === 0 || data.length === 0) return needs("A sunburst needs the outer level on Columns, the inner level on Color and a measure.");
  const { arcs, total } = sunburstArcs(data, keys);
  if (arcs.length === 0) return needs("A sunburst needs positive values to draw.");
  const op = (cfg.opacity ?? 90) / 100;
  return `
${plainFrame(cfg, { minWidth: 240, minHeight: 240 })}
const arcs = ${JSON.stringify(arcs)};
const total = ${total};
const rings = ${keys.length > 1 ? 2 : 1};
const cx = svgWidth / 2, cy = titleH + (svgHeight - titleH) / 2;
const R = Math.max(40, Math.min(svgWidth, svgHeight - titleH) / 2 - 8);
const hole = R * 0.28, band = (R - hole) / rings;
const arc = d3.arc().innerRadius(d => hole + (d.level - 1) * band).outerRadius(d => hole + d.level * band - 1).startAngle(d => d.start).endAngle(d => d.end).padAngle(0.004);
const parentColor = new Map(arcs.filter(a => a.level === 1).map(a => [a.name, COLORS[a.index % COLORS.length]]));
const colorOf = a => a.level === 1 ? COLORS[a.index % COLORS.length] : d3.interpolateRgb(parentColor.get(a.parent), "#ffffff")(0.18 + 0.5 * ((a.index % 5) / 5));
const g = svg_.append("g").attr("class", "sunburst").attr("transform", "translate(" + cx + "," + cy + ")");
const paths = g.selectAll(".sunburst-arc").data(arcs).join("path")
  .attr("class", a => "sunburst-arc interactive-mark level-" + a.level).attr("data-level", a => a.level)
  .attr("d", arc).attr("fill", colorOf).attr("opacity", ${op});
hover(paths, a => tipHtml(a.level === 1 ? a.name : a.parent + " › " + a.name, [["Value", fmt(a.value)], ["Share of all", (a.value / total * 100).toFixed(1) + "%"]]));
select(paths, a => a.level === 1 ? a.name : a.parent);
g.append("text").attr("class", "sunburst-total").attr("text-anchor", "middle").attr("dy", "-0.1em").style("font-size", (fontSize + 4) + "px").style("font-weight", "700").style("fill", "${TEXT_MED}").text(fmt(total));
g.append("text").attr("class", "sunburst-caption").attr("text-anchor", "middle").attr("dy", "1.2em").style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}").text("Total");
${cfg.showLabels === false ? "" : `
g.selectAll(".sunburst-label").data(arcs.filter(a => (a.end - a.start) * (hole + (a.level - 0.5) * band) > fontSize * 2.6)).join("text").attr("class", "sunburst-label")
  .attr("transform", a => { const mid = (a.start + a.end) / 2, r = hole + (a.level - 0.5) * band, deg = mid * 180 / Math.PI - 90; return "rotate(" + deg + ") translate(" + r + ",0) rotate(" + (deg > 90 ? 180 : 0) + ")"; })
  .attr("text-anchor", "middle").attr("dy", "0.32em").style("pointer-events", "none")
  .style("font-size", (fontSize - 1) + "px").style("fill", "#fff").text(a => a.name);`}
${exportSnippet("sunburst-chart.svg", `"level", "name", "parent", "value"`, "arcs.map(a => [a.level, a.name, a.parent, a.value])")}
svg_.attr("role", "img").attr("aria-label", "Sunburst chart of " + arcs.filter(a => a.level === 1).length + " groups");
`.trim();
}

