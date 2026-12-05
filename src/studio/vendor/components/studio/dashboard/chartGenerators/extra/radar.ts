// Radar (spider) chart: each category is a spoke, each measure a closed shape around the centre. Drawn with plain trigonometry so it needs no d3 module
// beyond selection and scale.
import { TEXT_DIM, GRID_DASH } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow, VisualChartConfig } from "../types";
import { plainFrame, legendCode, exportSnippet, numbers, needs } from "./common";

export const MAX_RADAR_SERIES = 8;

export function buildRadarCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const keys = cfg.measureKeys.slice(0, MAX_RADAR_SERIES);
  if (keys.length === 0 || data.length === 0) return needs("A radar chart needs a category on Columns and at least one measure.");
  data = applySortOrder(data, keys[0], cfg.sortOrder, cfg.customSortValues);
  const values = numbers(data, keys);
  const lo = cfg.yAxisMin ?? Math.min(0, ...values);
  const hi = cfg.yAxisMax ?? (Math.max(...values, 0) || 1);
  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? false;
  return `
${plainFrame(cfg, { minWidth: 240, minHeight: 240 })}
const data = ${JSON.stringify(data)};
const keys = ${JSON.stringify(keys)};
const n = data.length;
const labelPad = 54, legendH = keys.length > 1 ? 18 : 0;
const cx = svgWidth / 2;
const cy = titleH + legendH + (svgHeight - titleH - legendH) / 2;
const R = Math.max(30, Math.min(svgWidth / 2 - labelPad, (svgHeight - titleH - legendH) / 2 - 22));
const angle = i => (i / n) * 2 * Math.PI - Math.PI / 2;
const rad = d3.scaleLinear().domain([${lo}, ${hi}]).range([0, R]);
const at = (i, v) => [cx + rad(v) * Math.cos(angle(i)), cy + rad(v) * Math.sin(angle(i))];
const g = svg_.append("g").attr("class", "radar");

const rings = [1, 2, 3, 4, 5].map(k => ${lo} + (k / 5) * (${hi} - ${lo}));
rings.forEach(v => {
  g.append("path").attr("class", "radar-ring")
    .attr("d", data.map((_, i) => (i === 0 ? "M" : "L") + at(i, v).join(",")).join("") + "Z")
    .attr("fill", "none").style("stroke", "${GRID_DASH}").style("stroke-dasharray", "3,3");
  g.append("text").attr("class", "radar-tick").attr("x", cx + 3).attr("y", cy - rad(v) - 2)
    .style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}").text(fmt(v));
});
data.forEach((d, i) => {
  const [x, y] = at(i, ${hi});
  g.append("line").attr("class", "radar-spoke").attr("x1", cx).attr("y1", cy).attr("x2", x).attr("y2", y).style("stroke", "${GRID_DASH}");
  const [lx, ly] = [cx + (R + 12) * Math.cos(angle(i)), cy + (R + 12) * Math.sin(angle(i))];
  g.append("text").attr("class", "radar-label").attr("x", lx).attr("y", ly)
    .attr("text-anchor", Math.abs(Math.cos(angle(i))) < 0.2 ? "middle" : Math.cos(angle(i)) > 0 ? "start" : "end")
    .attr("dy", Math.sin(angle(i)) > 0.2 ? "0.8em" : Math.sin(angle(i)) < -0.2 ? "-0.2em" : "0.32em")
    .style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}").text(d.name);
});

const shapes = keys.map((k, si) => ({ key: k, color: COLORS[si % COLORS.length], points: data.map((d, i) => ({ name: d.name, v: +d[k] || 0, xy: at(i, +d[k] || 0) })) }));
const areas = g.selectAll(".radar-area").data(shapes).join("path")
  .attr("class", "radar-area")
  .attr("d", s => s.points.map((p, i) => (i === 0 ? "M" : "L") + p.xy.join(",")).join("") + "Z")
  .attr("fill", s => s.color).attr("fill-opacity", ${op} * 0.3)
  .attr("stroke", s => s.color).attr("stroke-width", 2).attr("stroke-linejoin", "round");
const dots = g.selectAll("g.radar-series").data(shapes).join("g").attr("class", "radar-series")
  .selectAll("circle").data(s => s.points.map(p => ({ ...p, key: s.key, color: s.color }))).join("circle")
  .attr("class", "radar-dot interactive-mark").attr("cx", p => p.xy[0]).attr("cy", p => p.xy[1]).attr("r", 3.5)
  .attr("fill", p => p.color).attr("opacity", ${op});
hover(dots, p => tipHtml(p.name, [[p.key, fmt(p.v)]]));
select(dots, p => p.name);
${showLabels ? `g.selectAll(".radar-value").data(shapes.flatMap(s => s.points.map(p => ({ ...p, color: s.color })))).join("text")
  .attr("class", "radar-value").attr("x", p => p.xy[0] + 5).attr("y", p => p.xy[1] - 5)
  .style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}").text(p => fmt(p.v));` : ""}
${(cfg.showLegend ?? true) ? legendCode("keys", "titleH + 2") : ""}
${exportSnippet("radar-chart.svg", `"name", ...keys`, "data.map(d => [d.name, ...keys.map(k => d[k])])")}
svg_.attr("role", "img").attr("aria-label", "Radar chart of " + keys.map(measureName).join(", ") + " across " + n + " categories");
`.trim();
}
