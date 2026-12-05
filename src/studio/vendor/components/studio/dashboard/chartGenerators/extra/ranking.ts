// Slope, bump and butterfly charts: each is a comparison drawn on its own small frame rather than on the shared cartesian one.
import { TEXT_DIM, TEXT_MED, GRID_DASH } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow, VisualChartConfig } from "../types";
import { exportSnippet, needs, numbers, plainFrame } from "./common";
import { UP_COLOR, DOWN_COLOR } from "./cartesian";

/** The rank of each series in each row (1 = the largest value), ties broken by the order the series were dropped. */
export function ranksByRow(data: readonly ChartDataRow[], keys: readonly string[]): Record<string, number>[] {
  return data.map((row) => {
    const order = keys.map((k, i) => ({ k, i, v: Number(row[k]) || 0 })).sort((a, b) => b.v - a.v || a.i - b.i);
    return Object.fromEntries(order.map((o, rank) => [o.k, rank + 1]));
  });
}

// ── slope chart ───────────────────────────────────────────────────────────────

export function buildSlopeCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 6);
  if (keys.length < 2) return needs("A slope chart needs a category on Columns and two or more measures (the points in time to compare).");
  data = applySortOrder(data, keys[keys.length - 1], cfg.sortOrder, cfg.customSortValues);
  const values = numbers(data, keys);
  const op = (cfg.opacity ?? 90) / 100;
  return `
${plainFrame(cfg, { minWidth: 280, minHeight: 220 })}
const data = ${JSON.stringify(data)};
const keys = ${JSON.stringify(keys)};
const lo = ${Math.min(...values)}, hi = ${Math.max(...values)};
const labelW = Math.min(150, svgWidth * 0.26);
const top = titleH + 34, bottom = svgHeight - 16;
const x = d3.scalePoint().domain(keys).range([labelW, svgWidth - labelW]);
const y = d3.scaleLinear().domain([lo, hi === lo ? lo + 1 : hi]).range([bottom, top]);
const rows = data.map(d => {
  const vals = keys.map(k => +d[k] || 0);
  const change = vals[vals.length - 1] - vals[0];
  return { name: d.name, vals, change, color: change > 0 ? "${UP_COLOR}" : change < 0 ? "${DOWN_COLOR}" : "${TEXT_DIM}" };
});
const g = svg_.append("g").attr("class", "slope");
keys.forEach(k => {
  g.append("text").attr("class", "slope-header").attr("x", x(k)).attr("y", top - 16).attr("text-anchor", "middle")
    .style("font-size", fontSize + "px").style("font-weight", "600").style("fill", "${TEXT_MED}").text(measureName(k));
  g.append("line").attr("x1", x(k)).attr("x2", x(k)).attr("y1", top - 8).attr("y2", bottom + 4).style("stroke", "${GRID_DASH}");
});
const line = d3.line().x((v, i) => x(keys[i])).y(v => y(v));
const lines = g.selectAll(".slope-line").data(rows).join("path").attr("class", "slope-line interactive-mark")
  .attr("d", d => line(d.vals)).attr("fill", "none").attr("stroke", d => d.color).attr("stroke-width", 2).attr("opacity", ${op});
const dots = g.selectAll("g.slope-points").data(rows).join("g").attr("class", "slope-points")
  .selectAll("circle").data(d => d.vals.map((v, i) => ({ name: d.name, key: keys[i], v, color: d.color }))).join("circle")
  .attr("class", "slope-dot").attr("cx", p => x(p.key)).attr("cy", p => y(p.v)).attr("r", 3.5).attr("fill", p => p.color);
// labels at either end, pushed apart so they do not sit on one another
const spread = items => {
  const gap = fontSize + 2;
  const sorted = items.slice().sort((a, b) => a.y - b.y);
  sorted.forEach((it, i) => { it.ly = i === 0 ? it.y : Math.max(it.y, sorted[i - 1].ly + gap); });
  const over = sorted.length ? sorted[sorted.length - 1].ly - (bottom + 6) : 0;
  if (over > 0) { for (let i = sorted.length - 1; i >= 0; i--) sorted[i].ly -= over; for (let i = 1; i < sorted.length; i++) sorted[i].ly = Math.max(sorted[i].ly, sorted[i - 1].ly + gap); }
  return sorted;
};
const leftLabels = spread(rows.map(d => ({ d, y: y(d.vals[0]) })));
const rightLabels = spread(rows.map(d => ({ d, y: y(d.vals[d.vals.length - 1]) })));
g.selectAll(".slope-label-left").data(leftLabels).join("text").attr("class", "slope-label slope-label-left")
  .attr("x", x(keys[0]) - 8).attr("y", it => it.ly).attr("dy", "0.32em").attr("text-anchor", "end")
  .style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}").text(it => it.d.name + "  " + fmt(it.d.vals[0]));
g.selectAll(".slope-label-right").data(rightLabels).join("text").attr("class", "slope-label slope-label-right")
  .attr("x", x(keys[keys.length - 1]) + 8).attr("y", it => it.ly).attr("dy", "0.32em")
  .style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}").text(it => fmt(it.d.vals[it.d.vals.length - 1]) + "  " + it.d.name);
hover(lines, d => tipHtml(d.name, keys.map((k, i) => [k, fmt(d.vals[i])]).concat([["Change", (d.change >= 0 ? "+" : "") + fmt(d.change)]])));
select(lines, d => d.name, true);
${exportSnippet("slope-chart.svg", `"name", ...keys`, "data.map(d => [d.name, ...keys.map(k => d[k])])")}
svg_.attr("role", "img").attr("aria-label", "Slope chart of " + data.length + " categories from " + measureName(keys[0]) + " to " + measureName(keys[keys.length - 1]));
`.trim();
}

// ── bump chart ──────────────────────────────────────────────────────────────────────

export function buildBumpCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 12);
  if (keys.length < 2 || data.length < 2) return needs("A bump chart needs a period on Columns and two or more series (several measures, or one measure split by a Color field).");
  const ranks = ranksByRow(data, keys);
  const op = (cfg.opacity ?? 90) / 100;
  return `
${plainFrame(cfg, { minWidth: 320, minHeight: 220 })}
const data = ${JSON.stringify(data)};
const keys = ${JSON.stringify(keys)};
const ranks = ${JSON.stringify(ranks)};
const labelW = Math.min(120, svgWidth * 0.2);
const top = titleH + 20, bottom = svgHeight - 30;
const x = d3.scalePoint().domain(data.map(d => d.name)).range([labelW, svgWidth - labelW]).padding(0.1);
const y = d3.scaleLinear().domain([1, keys.length]).range([top, bottom]);
const series = keys.map((k, i) => ({ key: k, color: COLORS[i % COLORS.length], points: data.map((d, j) => ({ name: d.name, key: k, rank: ranks[j][k], v: +d[k] || 0 })) }));
const g = svg_.append("g").attr("class", "bump");
const axis = g.append("g").attr("transform", "translate(0," + (bottom + 12) + ")");
data.forEach(d => axis.append("text").attr("class", "bump-period").attr("x", x(d.name)).attr("text-anchor", "middle")
  .style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}").text(d.name));
const line = d3.line().x(p => x(p.name)).y(p => y(p.rank)).curve(d3.curveMonotoneX);
const lines = g.selectAll(".bump-line").data(series).join("path").attr("class", "bump-line interactive-mark")
  .attr("d", s => line(s.points)).attr("fill", "none").attr("stroke", s => s.color).attr("stroke-width", 3.5).attr("stroke-linecap", "round").attr("opacity", ${op});
const dots = g.selectAll("g.bump-points").data(series).join("g").attr("class", "bump-points")
  .selectAll("g").data(s => s.points.map(p => ({ ...p, color: s.color }))).join("g").attr("class", "bump-dot")
  .attr("transform", p => "translate(" + x(p.name) + "," + y(p.rank) + ")");
dots.append("circle").attr("r", 11).attr("fill", p => p.color).attr("opacity", ${op});
dots.append("text").attr("class", "bump-rank").attr("text-anchor", "middle").attr("dy", "0.34em")
  .style("font-size", (fontSize - 1) + "px").style("font-weight", "600").style("fill", "#fff").text(p => p.rank);
const lastX = x(data[data.length - 1].name), firstX = x(data[0].name);
g.selectAll(".bump-label-left").data(series).join("text").attr("class", "bump-label bump-label-left")
  .attr("x", firstX - 18).attr("y", s => y(s.points[0].rank)).attr("dy", "0.32em").attr("text-anchor", "end")
  .style("font-size", fontSize + "px").style("fill", s => s.color).text(s => measureName(s.key));
g.selectAll(".bump-label-right").data(series).join("text").attr("class", "bump-label bump-label-right")
  .attr("x", lastX + 18).attr("y", s => y(s.points[s.points.length - 1].rank)).attr("dy", "0.32em")
  .style("font-size", fontSize + "px").style("fill", s => s.color).text(s => measureName(s.key));
hover(dots, p => tipHtml(p.name, [[p.key, fmt(p.v)], ["Rank", "#" + p.rank]]));
select(lines, s => s.key, true);
${exportSnippet("bump-chart.svg", `"name", ...keys.map(k => measureName(k) + " (rank)")`, "data.map((d, j) => [d.name, ...keys.map(k => ranks[j][k])])")}
svg_.attr("role", "img").attr("aria-label", "Bump chart of the rank of " + keys.length + " series across " + data.length + " periods");
`.trim();
}

// ── butterfly (population pyramid) ─────────────────────────────────────────────

export function buildButterflyCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 2);
  if (keys.length < 2) return needs("A butterfly chart needs a category on Columns and two measures (the left and the right side).");
  data = applySortOrder(data, keys[0], cfg.sortOrder, cfg.customSortValues);
  const values = numbers(data, keys).map((v) => Math.abs(v));
  const max = cfg.yAxisMax ?? (Math.max(...values, 0) || 1);
  const op = (cfg.opacity ?? 90) / 100;
  return `
${plainFrame(cfg, { minWidth: 300, minHeight: 200 })}
const data = ${JSON.stringify(data)};
const keys = ${JSON.stringify(keys)};
const marginTop = titleH + 26, marginBottom = 30, marginSide = 24;
const labelW = Math.min(110, svgWidth * 0.2);
const left = marginSide + labelW, right = svgWidth - marginSide;
const mid = (left + right) / 2;
const plotH = svgHeight - marginTop - marginBottom;
const xr = d3.scaleLinear().domain([0, ${max}]).nice().range([mid, right]);
const xl = d3.scaleLinear().domain(xr.domain()).range([mid, left]);
const y = d3.scaleBand().domain(data.map(d => d.name)).range([marginTop, marginTop + plotH]).padding(0.15);
const g = svg_.append("g").attr("class", "butterfly");
g.append("g").attr("class", "axis axis-right").attr("transform", "translate(0," + (marginTop + plotH) + ")").call(d3.axisBottom(xr).ticks(4).tickFormat(fmt))
  .call(a => { a.select(".domain").remove(); a.selectAll("text").style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}"); });
g.append("g").attr("class", "axis axis-left").attr("transform", "translate(0," + (marginTop + plotH) + ")").call(d3.axisBottom(xl).ticks(4).tickFormat(fmt))
  .call(a => { a.select(".domain").remove(); a.selectAll("text").style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}"); });
g.append("line").attr("x1", mid).attr("x2", mid).attr("y1", marginTop).attr("y2", marginTop + plotH).style("stroke", "${GRID_DASH}");
g.append("text").attr("class", "butterfly-side").attr("x", mid - 8).attr("y", marginTop - 10).attr("text-anchor", "end")
  .style("font-size", fontSize + "px").style("font-weight", "600").style("fill", COLORS[0]).text(measureName(keys[0]));
g.append("text").attr("class", "butterfly-side").attr("x", mid + 8).attr("y", marginTop - 10)
  .style("font-size", fontSize + "px").style("font-weight", "600").style("fill", COLORS[1]).text(measureName(keys[1]));
g.selectAll(".butterfly-label").data(data).join("text").attr("class", "butterfly-label")
  .attr("x", left - 8).attr("y", d => y(d.name) + y.bandwidth() / 2).attr("dy", "0.32em").attr("text-anchor", "end")
  .style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}").text(d => d.name);
const rows = data.map(d => ({ name: d.name, l: Math.abs(+d[keys[0]] || 0), r: Math.abs(+d[keys[1]] || 0) }));
const leftBars = g.selectAll(".butterfly-left").data(rows).join("rect").attr("class", "butterfly-bar butterfly-left interactive-mark")
  .attr("x", d => xl(d.l)).attr("width", d => mid - xl(d.l)).attr("y", d => y(d.name)).attr("height", y.bandwidth()).attr("rx", 2)
  .attr("fill", COLORS[0]).attr("opacity", ${op});
const rightBars = g.selectAll(".butterfly-right").data(rows).join("rect").attr("class", "butterfly-bar butterfly-right interactive-mark")
  .attr("x", mid).attr("width", d => xr(d.r) - mid).attr("y", d => y(d.name)).attr("height", y.bandwidth()).attr("rx", 2)
  .attr("fill", COLORS[1]).attr("opacity", ${op});
const tipOf = d => tipHtml(d.name, [[keys[0], fmt(d.l)], [keys[1], fmt(d.r)]]);
hover(leftBars, tipOf); hover(rightBars, tipOf);
select(leftBars, d => d.name); select(rightBars, d => d.name);
${cfg.showLabels ? `g.selectAll(".butterfly-value-left").data(rows).join("text").attr("class", "butterfly-value")
  .attr("x", d => xl(d.l) - 4).attr("y", d => y(d.name) + y.bandwidth() / 2).attr("dy", "0.32em").attr("text-anchor", "end")
  .style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}").text(d => fmt(d.l));
g.selectAll(".butterfly-value-right").data(rows).join("text").attr("class", "butterfly-value")
  .attr("x", d => xr(d.r) + 4).attr("y", d => y(d.name) + y.bandwidth() / 2).attr("dy", "0.32em")
  .style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}").text(d => fmt(d.r));` : ""}
${exportSnippet("butterfly-chart.svg", `"name", ...keys`, "data.map(d => [d.name, ...keys.map(k => d[k])])")}
svg_.attr("role", "img").attr("aria-label", "Butterfly chart of " + measureName(keys[0]) + " against " + measureName(keys[1]) + " across " + data.length + " categories");
`.trim();
}

