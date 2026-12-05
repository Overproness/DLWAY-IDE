// Charts of many measures at once: the scatter plot matrix (every pair of measures) and parallel coordinates (one line per row across one axis per measure).
import { TEXT_DIM, TEXT_MED, GRID_DASH, PANEL_BG, BORDER } from "../shared/theme";
import type { ChartDataRow, VisualChartConfig } from "../types";
import { exportSnippet, needs, plainFrame } from "./common";

export const MAX_MULTIVARIATE_ROWS = 400;
export const MAX_MULTIVARIATE_MEASURES = 8;

/** An even spread of at most `limit` rows, keeping the order (a chart of a million points would be unreadable and slow). */
export function sampleRows<T>(rows: readonly T[], limit = MAX_MULTIVARIATE_ROWS): T[] {
  if (rows.length <= limit) return [...rows];
  const out: T[] = [];
  for (let i = 0; i < limit; i++) out.push(rows[Math.floor((i * rows.length) / limit)]);
  return out;
}

/** Pearson correlation of two columns, over the rows where both are numbers; null when there is nothing to correlate. */
export function correlation(rows: readonly Record<string, unknown>[], a: string, b: string): number | null {
  const pairs = rows.map((r) => [Number(r[a]), Number(r[b])] as const).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  if (pairs.length < 3) return null;
  const mx = pairs.reduce((s, p) => s + p[0], 0) / pairs.length, my = pairs.reduce((s, p) => s + p[1], 0) / pairs.length;
  let sxy = 0, sxx = 0, syy = 0;
  for (const [x, y] of pairs) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

// ── scatter plot matrix ───────────────────────────────────────────────────────────

export function buildScatterMatrixCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const keys = cfg.measureKeys.slice(0, MAX_MULTIVARIATE_MEASURES);
  if (keys.length < 2) return needs("A scatter plot matrix needs two or more measures on Rows.");
  const rows = sampleRows(data);
  const colorKey = cfg.colorKey && rows.some((d) => typeof d[cfg.colorKey as string] === "string") ? cfg.colorKey : null;
  const r: Record<string, Record<string, number | null>> = {};
  for (const a of keys) { r[a] = {}; for (const b of keys) r[a][b] = a === b ? 1 : correlation(rows, a, b); }
  const op = (cfg.opacity ?? 90) / 100;
  return `
${plainFrame(cfg, { minWidth: 280, minHeight: 280 })}
const data = ${JSON.stringify(rows)};
const keys = ${JSON.stringify(keys)};
const corr = ${JSON.stringify(r)};
const colorKey = ${JSON.stringify(colorKey)};
const groups = colorKey ? Array.from(new Set(data.map(d => d[colorKey]))) : [];
const colorOf = d => colorKey ? COLORS[groups.indexOf(d[colorKey]) % COLORS.length] : COLORS[0];
const n = keys.length;
const left = 46, top = titleH + 8, bottom = 22;
const cell = Math.max(52, Math.min((svgWidth - left - 10) / n, (svgHeight - top - bottom) / n));
d3.select(svg).attr("width", Math.max(svgWidth, left + n * cell + 10)).attr("height", Math.max(svgHeight, top + n * cell + bottom));
const pad = 6;
const scales = keys.map(k => {
  const ext = d3.extent(data, d => +d[k]);
  const lo = ext[0] ?? 0, hi = ext[1] ?? 1;
  return d3.scaleLinear().domain([lo, hi === lo ? lo + 1 : hi]).range([pad, cell - pad]);
});
const g = svg_.append("g").attr("class", "scatter-matrix").attr("transform", "translate(" + left + "," + top + ")");
const dots = [];
keys.forEach((rowKey, i) => keys.forEach((colKey, j) => {
  const cellG = g.append("g").attr("class", "matrix-cell").attr("transform", "translate(" + j * cell + "," + i * cell + ")");
  cellG.append("rect").attr("width", cell).attr("height", cell).attr("fill", "${PANEL_BG}").attr("fill-opacity", 0.5).attr("stroke", "${BORDER}");
  if (i === j) {
    const bins = d3.bin().domain(scales[i].domain()).thresholds(8).value(d => +d[rowKey])(data);
    const hmax = d3.max(bins, b => b.length) || 1;
    const bh = d3.scaleLinear().domain([0, hmax]).range([0, cell - 2 * pad - 14]);
    cellG.selectAll(".matrix-bin").data(bins).join("rect").attr("class", "matrix-bin")
      .attr("x", b => scales[i](b.x0)).attr("width", b => Math.max(1, scales[i](b.x1) - scales[i](b.x0) - 1))
      .attr("y", b => cell - pad - bh(b.length)).attr("height", b => bh(b.length)).attr("fill", COLORS[0]).attr("opacity", 0.55);
    cellG.append("text").attr("class", "matrix-name").attr("x", 4).attr("y", 12).style("font-size", fontSize + "px").style("font-weight", "600").style("fill", "${TEXT_MED}").text(measureName(rowKey));
  } else if (i > j) {
    data.forEach(d => dots.push({ d, i, j, x: j * cell + scales[j](+d[colKey]), y: i * cell + cell - scales[i](+d[rowKey]) }));
  } else {
    const c = corr[rowKey][colKey];
    cellG.append("text").attr("class", "matrix-r").attr("x", cell / 2).attr("y", cell / 2).attr("text-anchor", "middle").attr("dy", "0.35em")
      .style("font-size", (fontSize + 4) + "px").style("font-weight", "600").style("fill", c === null ? "${TEXT_DIM}" : c >= 0 ? COLORS[1] : COLORS[4]).text(c === null ? "–" : "r = " + c.toFixed(2));
  }
}));
const points = g.selectAll(".matrix-dot").data(dots).join("circle").attr("class", "matrix-dot interactive-mark")
  .attr("cx", p => p.x).attr("cy", p => p.y).attr("r", 2.4).attr("fill", p => colorOf(p.d)).attr("opacity", ${op} * 0.7);
hover(points, p => tipHtml(p.d.name, [[keys[p.j], fmt(+p.d[keys[p.j]])], [keys[p.i], fmt(+p.d[keys[p.i]])]]));
select(points, p => p.d.name);
keys.forEach((k, j) => {
  g.append("text").attr("class", "matrix-axis").attr("x", j * cell + cell / 2).attr("y", n * cell + 14).attr("text-anchor", "middle")
    .style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}").text(fmt(scales[j].domain()[0]) + " – " + fmt(scales[j].domain()[1]));
});
${exportSnippet("scatter-matrix.svg", `"name", ...keys`, "data.map(d => [d.name, ...keys.map(k => d[k])])")}
svg_.attr("role", "img").attr("aria-label", "Scatter plot matrix of " + keys.map(measureName).join(", "));
`.trim();
}

// ── parallel coordinates ───────────────────────────────────────────────────────────

export function buildParallelCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const keys = cfg.measureKeys.slice(0, MAX_MULTIVARIATE_MEASURES);
  if (keys.length < 2) return needs("Parallel coordinates need two or more measures on Rows.");
  const rows = sampleRows(data);
  const colorKey = cfg.colorKey && rows.some((d) => typeof d[cfg.colorKey as string] === "string") ? cfg.colorKey : null;
  const op = (cfg.opacity ?? 90) / 100;
  return `
${plainFrame(cfg, { minWidth: 300, minHeight: 220 })}
const data = ${JSON.stringify(rows)};
const keys = ${JSON.stringify(keys)};
const colorKey = ${JSON.stringify(colorKey)};
const groups = colorKey ? Array.from(new Set(data.map(d => d[colorKey]))) : [];
const colorOf = d => colorKey ? COLORS[groups.indexOf(d[colorKey]) % COLORS.length] : COLORS[0];
const marginLeft = 40, marginRight = 40, top = titleH + 34, bottom = svgHeight - 24;
const x = d3.scalePoint().domain(keys).range([marginLeft, svgWidth - marginRight]);
const flipped = new Set();
const scales = {};
keys.forEach(k => {
  const ext = d3.extent(data, d => +d[k]);
  scales[k] = d3.scaleLinear().domain([ext[0] ?? 0, ext[1] === ext[0] ? (ext[0] ?? 0) + 1 : (ext[1] ?? 1)]).range([bottom, top]);
});
const g = svg_.append("g").attr("class", "parallel");
const y = (k, v) => scales[k](v);
const path = d => d3.line()(keys.map(k => [x(k), y(k, +d[k])]));
const lines = g.selectAll(".parallel-line").data(data).join("path").attr("class", "parallel-line interactive-mark")
  .attr("d", path).attr("fill", "none").attr("stroke", colorOf).attr("stroke-width", 1.4).attr("opacity", ${op} * 0.45);
const axisG = g.selectAll(".parallel-axis").data(keys).join("g").attr("class", "parallel-axis").attr("transform", k => "translate(" + x(k) + ",0)");
axisG.append("line").attr("y1", top).attr("y2", bottom).style("stroke", "${GRID_DASH}").attr("stroke-width", 2);
const title = axisG.append("text").attr("class", "parallel-title").attr("y", top - 18).attr("text-anchor", "middle").style("cursor", "pointer")
  .style("font-size", fontSize + "px").style("font-weight", "600").style("fill", "${TEXT_MED}").text(k => measureName(k));
title.attr("data-hint", "Click to flip this axis");
const hiLabels = axisG.append("text").attr("class", "parallel-max").attr("y", top - 5).attr("text-anchor", "middle").style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}");
const loLabels = axisG.append("text").attr("class", "parallel-min").attr("y", bottom + 13).attr("text-anchor", "middle").style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}");
const labelAxes = () => {
  hiLabels.text(k => fmt(flipped.has(k) ? scales[k].domain()[0] : scales[k].domain()[1]));
  loLabels.text(k => fmt(flipped.has(k) ? scales[k].domain()[1] : scales[k].domain()[0]));
};
labelAxes();
title.on("click", function (event, k) {
  event.stopPropagation();
  if (flipped.has(k)) flipped.delete(k); else flipped.add(k);
  scales[k].range(flipped.has(k) ? [top, bottom] : [bottom, top]);
  lines.attr("d", path);
  labelAxes();
});
lines.on("mouseover.hi", function () { lines.attr("opacity", ${op} * 0.12); d3.select(this).attr("opacity", 1).attr("stroke-width", 2.5).raise(); })
  .on("mouseout.hi", function () { lines.attr("opacity", ${op} * 0.45).attr("stroke-width", 1.4); });
hover(lines, d => tipHtml(d.name, keys.map(k => [k, fmt(+d[k])])));
select(lines, d => d.name, true);
${exportSnippet("parallel-coordinates.svg", `"name", ...keys`, "data.map(d => [d.name, ...keys.map(k => d[k])])")}
svg_.attr("role", "img").attr("aria-label", "Parallel coordinates of " + keys.map(measureName).join(", ") + " for " + data.length + " rows");
`.trim();
}
