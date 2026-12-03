import { paletteSnippet, fmtSnippet, rowLabelSnippet, tooltipDiv, titleSnippet, crossFilterEmitSnippet, TEXT_DIM, TEXT_BRIGHT, GRID_DASH, BORDER, PANEL_BG } from "../shared/theme";
import { DIVERGING_PALETTES } from "../shared/palettes";
import { kmeans } from "../shared/kmeans";
import { resolveReferenceMarks, referenceMarksSnippet } from "../shared/referenceLines";
import type { ChartDataRow } from "../types";
import type { ScatterChartConfig } from "./types";
import { scientificCode } from '../shared/scientific';

export function buildScatterCode(data: ChartDataRow[], cfg: ScatterChartConfig): string {
  if (cfg.scientific) return scientificCode('scatter', data, cfg);
  const keyX = cfg.measureKeys[0];
  if (!keyX) return `// Scatter needs at least one measure`;
  const keyY = cfg.measureKeys[1] ?? null;
  const keySize = cfg.sizeKey ?? null;
  const keyColor = cfg.colorKey ?? null;
  const keyShape = cfg.shapeKey ?? null;
  const tooltipKeys = cfg.tooltipKeys ?? [];
  const playKey = cfg.playAxisKey ?? null;

  // k-means "color by cluster" mode (Lab 7) — takes precedence over a bound
  // Color field when active, computed once here rather than emitted as
  // runtime D3 code (keeps the generated chart's JS simple).
  const clusterK = Math.max(0, Math.floor(cfg.clusterK ?? 0));
  let clusterLabels: string[] | null = null;
  let clusterCentroids: [number, number][] | null = null;
  if (clusterK > 1) {
    const xs = data.map((d) => Number(d[keyX]) || 0);
    const ys = keyY ? data.map((d) => Number(d[keyY]) || 0) : xs.map((_, i) => i);
    const pts: [number, number][] = xs.map((x, i) => [x, ys[i]]);
    const { assignments, centroids } = kmeans(pts, clusterK);
    clusterLabels = assignments.map((a) => `Cluster ${a + 1}`);
    clusterCentroids = cfg.showClusterCentroids ? centroids : null;
  }

  // Statistical outlier flagging (Lab 5/7: value outside mean ± N·stdev),
  // computed once here so the emitted D3 just reads a precomputed flag.
  const outlierStdev = cfg.outlierStdev ?? 0;
  let outlierFlags: boolean[] | null = null;
  if (outlierStdev > 0) {
    const outlierKey = keyY ?? keyX;
    const vals = data.map((d) => Number(d[outlierKey]) || 0);
    const mean = vals.reduce((s, v) => s + v, 0) / (vals.length || 1);
    const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / (vals.length || 1);
    const stdev = Math.sqrt(variance);
    outlierFlags = vals.map((v) => Math.abs(v - mean) > outlierStdev * stdev);
  }

  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? false;
  const showTooltip = cfg.showTooltip ?? true;
  const showLegend = cfg.showLegend ?? true;
  const fontSize = cfg.fontSize ?? 10;
  // Only a dimension-valued Color field makes sense to cross-filter by — a
  // measure-valued one drives a diverging gradient, not a discrete category.
  const colorIsDimension = !!keyColor && data.some((d) => typeof d[keyColor] === "string");
  const xAxisLabel = cfg.xAxisTitle?.trim() || keyX;
  const yAxisLabel = cfg.yAxisTitle?.trim() || keyY || "";
  const titleH = cfg.title?.trim() ? 22 : 0;
  // Reference lines (e.g. a y=0 residual line) default to the Y measure — the axis a residual
  // plot's "how far off zero" question is actually about — falling back to X only when there's
  // no bound Y measure at all (a single-measure scatter, Y = row index).
  const refMarks = resolveReferenceMarks(data, cfg.referenceMarks, keyY ?? keyX, keyX);
  const divergingColors = DIVERGING_PALETTES[0].colors;

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${rowLabelSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const keyX = ${JSON.stringify(keyX)};
const keyY = ${JSON.stringify(keyY)};
const keySize = ${JSON.stringify(keySize)};
const keyColor = ${JSON.stringify(keyColor)};
const keyShape = ${JSON.stringify(keyShape)};
const tooltipKeys = ${JSON.stringify(tooltipKeys)};
const playKey = ${JSON.stringify(playKey)};
const divergingColors = ${JSON.stringify(divergingColors)};
const clusterLabels = ${JSON.stringify(clusterLabels)};
const clusterCentroids = ${JSON.stringify(clusterCentroids)};
const outlierFlags = ${JSON.stringify(outlierFlags)};

const points = data.map((d, i) => ({
  name: d.name,
  x: +d[keyX] || 0,
  y: keyY ? (+d[keyY] || 0) : i,
  size: keySize ? Math.max(0, +d[keySize] || 0) : null,
  color: clusterLabels ? clusterLabels[i] : (keyColor ? d[keyColor] : null),
  shape: keyShape ? d[keyShape] : null,
  outlier: outlierFlags ? outlierFlags[i] : false,
  frame: playKey ? String(d[playKey] ?? "") : null,
  raw: d,
}));

// ── Play Axis (Gapminder-style animation), group points into frames by the
// play field's distinct values, sorted numerically when every value parses
// as a number (e.g. Year), lexicographically otherwise.
const frameValues = playKey
  ? Array.from(new Set(points.map(d => d.frame))).sort((a, b) => {
      const na = +a, nb = +b;
      return (!isNaN(na) && !isNaN(nb)) ? na - nb : String(a).localeCompare(String(b));
    })
  : [];
const pointsInFrame = (idx) => (playKey && frameValues.length > 0) ? points.filter(d => d.frame === frameValues[idx]) : points;

const marginTop = 20 + ${titleH}, marginRight = 20, marginBottom = 46, marginLeft = 58;
const svgWidth = Math.max(width, 280);
const svgHeight = Math.max(height, 200);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const w = svgWidth - marginLeft - marginRight;
const h = svgHeight - marginTop - marginBottom;

const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
const g = svg_.append("g").attr("transform", \`translate(\${marginLeft},\${marginTop})\`);

const xExtent = d3.extent(points, d => d.x);
const yExtent = d3.extent(points, d => d.y);
const xPad = (xExtent[1] - xExtent[0]) * 0.1 || 1;
const yPad = (yExtent[1] - yExtent[0]) * 0.1 || 1;
const x = d3.scaleLinear().domain([xExtent[0] - xPad, xExtent[1] + xPad]).nice().range([0, w]);
const y = d3.scaleLinear().domain([yExtent[0] - yPad, yExtent[1] + yPad]).nice().range([h, 0]);
const rScale = keySize
  ? d3.scaleSqrt().domain([0, d3.max(points, d => d.size) || 1]).range([4, Math.min(w, h) * 0.09 + 6])
  : () => 4.5;

// ── Color encoding: no Color field -> single palette color; a dimension ->
// categorical legend; a measure -> diverging gradient scaled around its extent.
const colorIsNumeric = keyColor && points.every(d => typeof d.color === "number" || d.color === null || d.color === "");
let colorScale;
let colorLegendValues = [];
if (!keyColor) {
  colorScale = () => COLORS[0];
} else if (colorIsNumeric) {
  const cExtent = d3.extent(points, d => +d.color || 0);
  colorScale = d3.scaleLinear().domain([cExtent[0], (cExtent[0] + cExtent[1]) / 2, cExtent[1]]).range(divergingColors).clamp(true);
} else {
  colorLegendValues = Array.from(new Set(points.map(d => String(d.color ?? "")))).slice(0, 12);
  const ordinal = d3.scaleOrdinal().domain(colorLegendValues).range(COLORS);
  colorScale = d => ordinal(String(d ?? ""));
}

// ── Shape encoding: distinct Shape-field values cycle through a small marker set.
const SHAPE_TYPES = [d3.symbolCircle, d3.symbolSquare, d3.symbolTriangle, d3.symbolDiamond, d3.symbolCross, d3.symbolStar, d3.symbolWye];
const shapeLegendValues = keyShape ? Array.from(new Set(points.map(d => String(d.shape ?? "")))).slice(0, SHAPE_TYPES.length) : [];
const shapeScale = keyShape
  ? d3.scaleOrdinal().domain(shapeLegendValues).range(SHAPE_TYPES.slice(0, shapeLegendValues.length))
  : () => d3.symbolCircle;
const symbolPath = (d) => {
  const r = rScale(d.size ?? 0);
  return d3.symbol().type(shapeScale(String(d.shape ?? ""))).size(Math.PI * r * r)();
};

g.append("g").attr("class", "grid")
  .call(d3.axisLeft(y).ticks(5).tickSize(-w).tickFormat(() => ""))
  .call(a => { a.select(".domain").remove(); a.selectAll("line").style("stroke", "${GRID_DASH}").style("stroke-dasharray", "3,3"); });
g.append("g").attr("class", "grid").attr("transform", \`translate(0,\${h})\`)
  .call(d3.axisBottom(x).ticks(5).tickSize(-h).tickFormat(() => ""))
  .call(a => { a.select(".domain").remove(); a.selectAll("line").style("stroke", "${GRID_DASH}").style("stroke-dasharray", "3,3"); });

const xAxisG = g.append("g").attr("transform", \`translate(0,\${h})\`).call(d3.axisBottom(x).ticks(6).tickFormat(fmt));
xAxisG.select(".domain").remove();
xAxisG.selectAll("text").style("font-size", "${fontSize}px").style("fill", "${TEXT_DIM}");
xAxisG.append("text").attr("x", w / 2).attr("y", 34).attr("text-anchor", "middle")
  .style("font-size", "${fontSize}px").style("fill", "${TEXT_DIM}").text(${JSON.stringify(xAxisLabel)});

const yAxisG = g.append("g").call(d3.axisLeft(y).ticks(6).tickFormat(fmt));
yAxisG.select(".domain").remove();
yAxisG.selectAll("text").style("font-size", "${fontSize}px").style("fill", "${TEXT_DIM}");
${yAxisLabel ? `
yAxisG.append("text").attr("transform", "rotate(-90)").attr("x", -h / 2).attr("y", -42)
  .attr("text-anchor", "middle").style("font-size", "${fontSize}px").style("fill", "${TEXT_DIM}").text(${JSON.stringify(yAxisLabel)});` : ""}

// Reference lines/bands (e.g. a y=0 residual line), drawn against the Y scale (horizontal
// lines spanning the plot width), before the points so marks paint on top.
const valScale = y;
const horizontal = false;
${referenceMarksSnippet(refMarks)}

// A prior render() pass's Play Axis interval must be stopped before this pass builds a new
// one, render() re-runs this whole script on resize/data-change without reloading the iframe,
// so a stale window-scoped timer would otherwise keep firing against detached DOM/closures.
if (window.__dlwayPlayTimer) { clearInterval(window.__dlwayPlayTimer); window.__dlwayPlayTimer = null; }

let dots;
let selectedName = null;

function attachDotInteractions(sel) {
  ${showTooltip ? `
  sel
    .on("mouseover", function(event, d) {
      d3.select(this).raise().attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 2);
      // Group-hover: with a bound categorical Color field, highlight every point sharing the
      // hovered point's color value (e.g. "hover one customer, dim everyone outside their
      // Loyalty Tier") instead of only the single hovered mark.
      const sameGroup = keyColor && !colorIsNumeric;
      dots.attr("fill-opacity", dd => (sameGroup ? dd.color === d.color : dd === d) ? ${op} : 0.2);
      const sizeLine = keySize ? \`<br/><span style="color:${TEXT_DIM}">\${keySize}</span>: <span style="color:${TEXT_BRIGHT}">\${fmt(d.size)}</span>\` : "";
      const colorLine = clusterLabels ? \`<br/><span style="color:${TEXT_BRIGHT}">\${d.color}</span>\` : (keyColor ? \`<br/><span style="color:${TEXT_DIM}">\${keyColor}</span>: <span style="color:${TEXT_BRIGHT}">\${colorIsNumeric ? fmt(d.color) : d.color}</span>\` : "");
      const shapeLine = keyShape ? \`<br/><span style="color:${TEXT_DIM}">\${keyShape}</span>: <span style="color:${TEXT_BRIGHT}">\${d.shape}</span>\` : "";
      const extraLines = tooltipKeys.map(k => \`<br/><span style="color:${TEXT_DIM}">\${k}</span>: <span style="color:${TEXT_BRIGHT}">\${fmt(+d.raw[k]) !== "NaN" && typeof d.raw[k] === "number" ? fmt(d.raw[k]) : d.raw[k]}</span>\`).join("");
      const nameLine = rowLabel(d.name) ? \`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${rowLabel(d.name)}</div>\` : "";
      showTip(\`\${nameLine}<span style="color:${TEXT_DIM}">\${keyX}</span>: <span style="color:${TEXT_BRIGHT}">\${fmt(d.x)}</span>\${keyY ? '<br/><span style="color:${TEXT_DIM}">' + keyY + '</span>: <span style="color:${TEXT_BRIGHT}">' + fmt(d.y) + '</span>' : ''}\${sizeLine}\${colorLine}\${shapeLine}\${extraLines}\`, event);
    })
    .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
    .on("mouseout", function() {
      dots.attr("stroke", "#0f1117").attr("stroke-width", 1).attr("fill-opacity", ${op});
      hideTip();
    });` : ""}
  sel.on("click", function(event, d) {
    event.stopPropagation();
    selectedName = selectedName === d.name ? null : d.name;
    dots.attr("fill-opacity", dd => !selectedName || dd.name === selectedName ? ${op} : 0.15);
    ${colorIsDimension ? `__dlwayEmit("cross-filter", d.color);` : ""}
  });
}

// Renders one Play Axis frame (or the whole dataset when there's no Play Axis, idx unused).
// A keyed join (by point name) + enter/update/exit transitions is what makes points glide to
// their new position across frames instead of the chart just flickering to new dots.
function renderFrame(idx) {
  const frameData = pointsInFrame(idx);
  dots = g.selectAll(".dot")
    .data(frameData, d => d.name)
    .join(
      enter => enter.append(${keyShape ? `"path"` : `"circle"`})
        .attr("class", "interactive-mark")
        ${keyShape
          ? `.attr("transform", d => \`translate(\${x(d.x)},\${y(d.y)})\`).attr("d", symbolPath)`
          : `.attr("cx", d => x(d.x)).attr("cy", d => y(d.y)).attr("r", 0)`}
        .attr("fill", d => colorScale(d.color))
        .attr("fill-opacity", 0)
        .attr("stroke", "#0f1117").attr("stroke-width", 1)
        .style("cursor", ${colorIsDimension} ? "pointer" : "default")
        .call(sel => sel.transition().duration(400)
          ${keyShape ? "" : `.attr("r", d => rScale(d.size ?? 0))`}
          .attr("fill-opacity", ${op})),
      update => update.call(sel => sel.transition().duration(400)
        ${keyShape
          ? `.attr("transform", d => \`translate(\${x(d.x)},\${y(d.y)})\`)`
          : `.attr("cx", d => x(d.x)).attr("cy", d => y(d.y)).attr("r", d => rScale(d.size ?? 0))`}
        .attr("fill", d => colorScale(d.color))),
      exit => exit.call(sel => sel.transition().duration(300)
        ${keyShape ? "" : `.attr("r", 0)`}
        .attr("fill-opacity", 0).remove()),
    );
  attachDotInteractions(dots);

  ${showLabels ? `
  g.selectAll(".dot-label").data(frameData, d => d.name)
    .join(
      enter => enter.append("text").attr("class", "dot-label")
        .attr("x", d => x(d.x) + rScale(d.size ?? 0) + 4).attr("y", d => y(d.y) + 3)
        .style("font-size", "8.5px").style("fill", "${TEXT_DIM}").style("opacity", 0)
        .text(d => rowLabel(d.name))
        .call(sel => sel.transition().duration(400).style("opacity", 1)),
      update => update.call(sel => sel.transition().duration(400)
        .attr("x", d => x(d.x) + rScale(d.size ?? 0) + 4).attr("y", d => y(d.y) + 3)),
      exit => exit.transition().duration(300).style("opacity", 0).remove(),
    );` : ""}

  ${outlierFlags ? `
  const outliers = frameData.filter(d => d.outlier);
  g.selectAll(".outlier-ring").data(outliers, d => d.name).join("circle")
    .attr("class", "outlier-ring")
    .attr("cx", d => x(d.x)).attr("cy", d => y(d.y))
    .attr("r", d => rScale(d.size ?? 0) + 4)
    .attr("fill", "none").attr("stroke", "#ef4444").attr("stroke-width", 1.5).attr("stroke-dasharray", "2,2");
  g.selectAll(".outlier-label").data(outliers, d => d.name).join("text")
    .attr("class", "outlier-label")
    .attr("x", d => x(d.x)).attr("y", d => y(d.y) - rScale(d.size ?? 0) - 6)
    .attr("text-anchor", "middle")
    .style("font-size", "8.5px").style("font-weight", "600").style("fill", "#ef4444")
    .text(d => rowLabel(d.name));` : ""}

  if (playKey && frameValues.length > 0) {
    const frameLabel = document.getElementById("play-frame-label");
    if (frameLabel) frameLabel.textContent = frameValues[idx];
    const scrub = document.getElementById("play-scrub");
    if (scrub) scrub.value = String(idx);
  }
}

renderFrame(0);
svg_.on("click.deselect", () => { selectedName = null; dots.attr("fill-opacity", ${op}); });

// ── K-Means centroid markers, a bold "X" per cluster center, drawn once (centroids don't
// change per Play Axis frame, unlike the points themselves) and kept above the dots.
if (clusterCentroids) {
  const centroidG = g.append("g").attr("class", "cluster-centroids");
  clusterCentroids.forEach((c) => {
    const cx = x(c[0]), cy = y(c[1]);
    const s = 7;
    const mark = centroidG.append("g").attr("transform", \`translate(\${cx},\${cy})\`).style("pointer-events", "none");
    [[-s, -s, s, s], [-s, s, s, -s]].forEach(([x1, y1, x2, y2]) => {
      mark.append("line").attr("x1", x1).attr("y1", y1).attr("x2", x2).attr("y2", y2)
        .attr("stroke", "#ffffff").attr("stroke-width", 3.5).attr("stroke-linecap", "round");
    });
    [[-s, -s, s, s], [-s, s, s, -s]].forEach(([x1, y1, x2, y2]) => {
      mark.append("line").attr("x1", x1).attr("y1", y1).attr("x2", x2).attr("y2", y2)
        .attr("stroke", "#0f1117").attr("stroke-width", 1.5).attr("stroke-linecap", "round");
    });
  });
}

// ── Play Axis controls, play/pause + scrubber, an HTML overlay pinned to the
// bottom of the chart tile (siblings of the svg aren't cleared between
// render() passes, so it's explicitly removed-and-rebuilt each time).
if (playKey && frameValues.length > 1) {
  const inner = document.getElementById("chart-inner");
  const stale = document.getElementById("play-controls");
  if (stale) stale.remove();

  const bar = document.createElement("div");
  bar.id = "play-controls";
  Object.assign(bar.style, {
    position: "absolute", left: "8px", right: "8px", bottom: "6px",
    display: "flex", alignItems: "center", gap: "8px",
    background: "${PANEL_BG}", border: "1px solid ${BORDER}", borderRadius: "6px",
    padding: "4px 8px", fontSize: "10px", color: "${TEXT_DIM}", zIndex: "5",
  });

  const playBtn = document.createElement("button");
  playBtn.textContent = "▶";
  Object.assign(playBtn.style, { border: "none", background: "none", color: "${TEXT_BRIGHT}", cursor: "pointer", fontSize: "11px", lineHeight: "1" });
  bar.appendChild(playBtn);

  const scrub = document.createElement("input");
  scrub.type = "range";
  scrub.id = "play-scrub";
  scrub.min = "0";
  scrub.max = String(frameValues.length - 1);
  scrub.value = "0";
  scrub.style.flex = "1";
  bar.appendChild(scrub);

  const frameLabel = document.createElement("span");
  frameLabel.id = "play-frame-label";
  frameLabel.textContent = frameValues[0];
  Object.assign(frameLabel.style, { minWidth: "40px", textAlign: "right", color: "${TEXT_BRIGHT}", fontWeight: "600" });
  bar.appendChild(frameLabel);

  inner.style.position = "relative";
  inner.appendChild(bar);

  let currentIdx = 0;
  let playing = false;
  const stepTo = (idx) => { currentIdx = Math.max(0, Math.min(frameValues.length - 1, idx)); renderFrame(currentIdx); };
  const stopPlaying = () => {
    playing = false;
    playBtn.textContent = "▶";
    if (window.__dlwayPlayTimer) { clearInterval(window.__dlwayPlayTimer); window.__dlwayPlayTimer = null; }
  };
  scrub.addEventListener("input", () => { stopPlaying(); stepTo(+scrub.value); });
  playBtn.addEventListener("click", () => {
    if (playing) { stopPlaying(); return; }
    playing = true;
    playBtn.textContent = "⏸";
    if (currentIdx >= frameValues.length - 1) currentIdx = -1;
    window.__dlwayPlayTimer = setInterval(() => {
      currentIdx++;
      if (currentIdx >= frameValues.length) currentIdx = 0;
      stepTo(currentIdx);
      if (currentIdx >= frameValues.length - 1) stopPlaying();
    }, 900);
  });
}

${showLegend ? `
if (colorLegendValues.length > 1 || shapeLegendValues.length > 1) {
  const legendItems = colorLegendValues.length > 1
    ? colorLegendValues.map((v, i) => ({ label: v, color: COLORS[i % COLORS.length], type: d3.symbolCircle }))
    : shapeLegendValues.map((v, i) => ({ label: v, color: "${TEXT_DIM}", type: SHAPE_TYPES[i % SHAPE_TYPES.length] }));
  const leg = svg_.append("g").attr("transform", \`translate(\${marginLeft}, 10)\`);
  legendItems.forEach((item, i) => {
    const lg = leg.append("g").attr("transform", \`translate(\${i * 90}, 0)\`);
    lg.append("path").attr("transform", "translate(5,-4)").attr("d", d3.symbol().type(item.type).size(50)()).attr("fill", item.color);
    lg.append("text").attr("x", 14).attr("y", -1)
      .style("font-size", "${fontSize}px").style("fill", "${TEXT_DIM}").text(item.label);
  });
}` : ""}

${crossFilterEmitSnippet(colorIsDimension ? keyColor : null, cfg.widgetId, cfg.urlAction)}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "scatter-chart.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const headers = ["name", keyX, ...(keyY ? [keyY] : []), ...(keySize ? [keySize] : []), ...(keyColor ? [keyColor] : [])];
    const rows = points.map(d => [d.name, d.x, ...(keyY ? [d.y] : []), ...(keySize ? [d.size] : []), ...(keyColor ? [d.color] : [])].join(","));
    navigator.clipboard.writeText([headers.join(","), ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Scatter plot of ${keyX}\${keyY ? " vs " + keyY : ""} across \${points.length} points\`);
`.trim();
}
