// Contour chart (lines of equal height across a plane) and surface chart (the same grid as a 3-D mesh that can be turned by dragging). X and Y are
// measures; a third measure on Size gives the height, and without one the height is how crowded the points are.
import { TEXT_DIM, TEXT_MED, GRID_DASH, BORDER, DARK_BG } from "../shared/theme";
import type { ChartDataRow, VisualChartConfig } from "../types";
import { contourLevels, contourSegments, gridOf, type Grid, type GridPoint } from "./grid";
import { exportSnippet, needs, plainFrame } from "./common";

function pointsOf(data: readonly ChartDataRow[], cfg: VisualChartConfig): GridPoint[] {
  const [kx, ky] = cfg.measureKeys;
  const kz = cfg.sizeKey && cfg.sizeKey !== kx && cfg.sizeKey !== ky ? cfg.sizeKey : null;
  return data.map((d) => ({ x: Number(d[kx]), y: Number(d[ky]), ...(kz ? { z: Number(d[kz]) } : {}) }));
}

const NEEDS = "needs two measures (X and Y) with at least three rows, and optionally a measure on Size for the height.";

export function buildContourCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  if (cfg.measureKeys.length < 2) return needs(`A contour chart ${NEEDS}`);
  const pts = pointsOf(data, cfg);
  const grid = gridOf(pts, 40);
  if (!grid) return needs(`A contour chart ${NEEDS}`);
  const levels = contourLevels(grid.min, grid.max, 8);
  const lines = levels.map((level) => ({ level, segments: contourSegments(grid.values, level).map((s) => s.map((v) => Math.round(v * 100) / 100)) }));
  const op = (cfg.opacity ?? 90) / 100;
  const showPoints = pts.length <= 1500;
  return `
${plainFrame(cfg, { minWidth: 300, minHeight: 240 })}
const grid = ${JSON.stringify({ ...grid, values: undefined })};
const values = ${JSON.stringify(grid.values)};
const lines = ${JSON.stringify(lines)};
const points = ${JSON.stringify(showPoints ? pts.map((p) => [p.x, p.y]) : [])};
const keyX = ${JSON.stringify(cfg.measureKeys[0])}, keyY = ${JSON.stringify(cfg.measureKeys[1])};
const left = 56, right = 16, top = titleH + 10, bottom = 42;
const w = svgWidth - left - right, h = svgHeight - top - bottom;
const x = d3.scaleLinear().domain([grid.xMin, grid.xMax === grid.xMin ? grid.xMin + 1 : grid.xMax]).range([0, w]);
const y = d3.scaleLinear().domain([grid.yMin, grid.yMax === grid.yMin ? grid.yMin + 1 : grid.yMax]).range([h, 0]);
const gx = c => x(grid.xMin + (c / (grid.n - 1)) * (grid.xMax - grid.xMin));
const gy = r => y(grid.yMin + (r / (grid.n - 1)) * (grid.yMax - grid.yMin));
const g = svg_.append("g").attr("class", "contour").attr("transform", "translate(" + left + "," + top + ")");
const shade = v => grid.max === grid.min ? 0 : (v - grid.min) / (grid.max - grid.min);
const cells = [];
for (let r = 0; r < grid.n - 1; r++) for (let c = 0; c < grid.n - 1; c++) cells.push({ r, c, v: (values[r][c] + values[r][c + 1] + values[r + 1][c] + values[r + 1][c + 1]) / 4 });
g.selectAll(".contour-cell").data(cells).join("rect").attr("class", "contour-cell")
  .attr("x", d => gx(d.c)).attr("width", Math.abs(gx(1) - gx(0)) + 0.5).attr("y", d => gy(d.r + 1)).attr("height", Math.abs(gy(0) - gy(1)) + 0.5)
  .attr("fill", COLORS[0]).attr("fill-opacity", d => 0.04 + 0.5 * shade(d.v) * ${op});
const levelFmt = v => grid.kind === "density" ? (shade(v) * 100).toFixed(0) + "%" : fmt(v);
lines.forEach((ln, i) => {
  g.append("path").attr("class", "contour-line").attr("data-level", ln.level)
    .attr("d", ln.segments.map(s => "M" + gx(s[0]) + "," + gy(s[1]) + "L" + gx(s[2]) + "," + gy(s[3])).join(""))
    .attr("fill", "none").attr("stroke", COLORS[0]).attr("stroke-width", 1.3).attr("stroke-opacity", 0.35 + 0.65 * ((i + 1) / lines.length));
  const mid = ln.segments[Math.floor(ln.segments.length / 2)];
  if (mid) g.append("text").attr("class", "contour-level").attr("x", gx((mid[0] + mid[2]) / 2)).attr("y", gy((mid[1] + mid[3]) / 2)).attr("text-anchor", "middle")
    .style("font-size", (fontSize - 2) + "px").style("fill", "${TEXT_MED}").style("stroke", "${DARK_BG}").style("stroke-width", 3).style("paint-order", "stroke").text(levelFmt(ln.level));
});
g.selectAll(".contour-point").data(points).join("circle").attr("class", "contour-point").attr("cx", p => x(p[0])).attr("cy", p => y(p[1])).attr("r", 1.6).attr("fill", "${TEXT_DIM}").attr("opacity", 0.35);
g.append("g").attr("class", "axis axis-x").attr("transform", "translate(0," + h + ")").call(d3.axisBottom(x).ticks(6).tickFormat(fmt))
  .call(a => { a.select(".domain").style("stroke", "${BORDER}"); a.selectAll("text").style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}"); });
g.append("g").attr("class", "axis axis-y").call(d3.axisLeft(y).ticks(5).tickFormat(fmt))
  .call(a => { a.select(".domain").style("stroke", "${BORDER}"); a.selectAll("text").style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}"); });
g.append("text").attr("class", "axis-title").attr("x", w / 2).attr("y", h + 34).attr("text-anchor", "middle").style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}").text(${JSON.stringify(cfg.xAxisTitle?.trim() || cfg.measureKeys[0])});
g.append("text").attr("class", "axis-title").attr("transform", "rotate(-90)").attr("x", -h / 2).attr("y", -42).attr("text-anchor", "middle").style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}").text(${JSON.stringify(cfg.yAxisTitle?.trim() || cfg.measureKeys[1])});
${exportSnippet("contour-chart.svg", `"row", "column", "value"`, "values.flatMap((row, r) => row.map((v, c) => [r, c, v]))")}
svg_.attr("role", "img").attr("aria-label", "Contour chart of " + measureName(keyY) + " against " + measureName(keyX) + (grid.kind === "density" ? ", by density of points" : ", by height"));
`.trim();
}

export function buildSurfaceCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  if (cfg.measureKeys.length < 2) return needs(`A surface chart ${NEEDS}`);
  const grid: Grid | null = gridOf(pointsOf(data, cfg), 24);
  if (!grid) return needs(`A surface chart ${NEEDS}`);
  const op = (cfg.opacity ?? 90) / 100;
  return `
${plainFrame(cfg, { minWidth: 300, minHeight: 260 })}
const grid = ${JSON.stringify({ ...grid, values: undefined })};
const values = ${JSON.stringify(grid.values)};
const keyX = ${JSON.stringify(cfg.measureKeys[0])}, keyY = ${JSON.stringify(cfg.measureKeys[1])};
const n = grid.n;
const cx = svgWidth / 2, cy = titleH + (svgHeight - titleH) / 2 + 10;
const scale = Math.min(svgWidth, svgHeight - titleH) * 0.62;
let azimuth = 0.7, tilt = 0.55;
const zspan = grid.max === grid.min ? 1 : grid.max - grid.min;
const project = (u, v, z) => {
  const X = u - 0.5, Y = v - 0.5, Z = ((z - grid.min) / zspan - 0.5) * 0.7;
  const rx = X * Math.cos(azimuth) - Y * Math.sin(azimuth), ry = X * Math.sin(azimuth) + Y * Math.cos(azimuth);
  return { x: cx + scale * rx, y: cy + scale * (-ry * Math.sin(tilt) - Z * Math.cos(tilt)), depth: ry };
};
const g = svg_.append("g").attr("class", "surface");
const draw = () => {
  g.selectAll("*").remove();
  const corner = (u, v) => project(u, v, grid.min);
  const base = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
  g.append("path").attr("class", "surface-base").attr("d", "M" + base.map(p => p.x + "," + p.y).join("L") + "Z").attr("fill", "none").style("stroke", "${GRID_DASH}");
  const quads = [];
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) {
    const corners = [[r, c], [r, c + 1], [r + 1, c + 1], [r + 1, c]].map(([rr, cc]) => project(cc / (n - 1), rr / (n - 1), values[rr][cc]));
    quads.push({ r, c, pts: corners, depth: d3.mean(corners, p => p.depth), v: (values[r][c] + values[r][c + 1] + values[r + 1][c + 1] + values[r + 1][c]) / 4 });
  }
  quads.sort((a, b) => b.depth - a.depth);
  g.selectAll(".surface-quad").data(quads).join("path").attr("class", "surface-quad")
    .attr("d", q => "M" + q.pts.map(p => p.x + "," + p.y).join("L") + "Z")
    .attr("fill", COLORS[0]).attr("fill-opacity", q => (0.2 + 0.7 * (q.v - grid.min) / zspan) * ${op}).attr("stroke", "${BORDER}").attr("stroke-width", 0.5);
  const o = corner(0, 0), px = corner(1, 0), py = corner(0, 1);
  g.append("text").attr("class", "surface-axis").attr("x", (o.x + px.x) / 2).attr("y", (o.y + px.y) / 2 + 16).attr("text-anchor", "middle").style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}")
    .text(measureName(keyX) + " " + fmt(grid.xMin) + " – " + fmt(grid.xMax));
  g.append("text").attr("class", "surface-axis").attr("x", (o.x + py.x) / 2 - 12).attr("y", (o.y + py.y) / 2).attr("text-anchor", "end").style("font-size", fontSize + "px").style("fill", "${TEXT_DIM}")
    .text(measureName(keyY) + " " + fmt(grid.yMin) + " – " + fmt(grid.yMax));
  g.append("text").attr("class", "surface-range").attr("x", 10).attr("y", svgHeight - 8).style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}")
    .text((grid.kind === "density" ? "Density" : "Height") + " " + fmt(grid.min) + " – " + fmt(grid.max) + " · drag to turn");
};
draw();
let dragging = null;
svg_.style("cursor", "grab")
  .on("mousedown.rotate", event => { dragging = [event.clientX, event.clientY]; })
  .on("mousemove.rotate", event => {
    if (!dragging) return;
    azimuth += (event.clientX - dragging[0]) * 0.01;
    tilt = Math.max(0.1, Math.min(1.4, tilt + (event.clientY - dragging[1]) * 0.01));
    dragging = [event.clientX, event.clientY];
    draw();
  })
  .on("mouseup.rotate", () => { dragging = null; })
  .on("mouseleave.rotate", () => { dragging = null; });
${exportSnippet("surface-chart.svg", `"row", "column", "value"`, "values.flatMap((row, r) => row.map((v, c) => [r, c, v]))")}
svg_.attr("role", "img").attr("aria-label", "Surface chart of " + measureName(keyY) + " against " + measureName(keyX) + ", drag to rotate");
`.trim();
}
