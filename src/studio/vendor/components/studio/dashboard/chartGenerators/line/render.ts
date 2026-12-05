import { paletteSnippet, fmtSnippet, chartTextSnippet, crossFilterEmitSnippet, measureLabel, TEXT_DIM, TEXT_BRIGHT, GRID_DASH } from "../shared/theme";
import { gridLinesSnippet } from "../shared/axis";
import { resolveReferenceMarks, referenceMarksSnippet } from "../shared/referenceLines";
import { computeMovingAverage, computeForecast, overlayLineSnippet, forecastOverlaySnippet } from "../shared/trend";
import { trendFitOfData, trendOverlaySnippet } from "../shared/trendFit";
import { DEFAULT_PALETTE } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import { dayNumber } from "../shared/dates";
import type { ChartDataRow } from "../types";
import type { LineChartConfig } from "./types";
import { scientificCode } from '../shared/scientific';

export function buildLineCode(data: ChartDataRow[], cfg: LineChartConfig): string {
  if (cfg.scientific) return scientificCode('line', data, cfg);
  const keys = cfg.measureKeys.slice(0, 4);
  // "none" (the default) preserves incoming row order — important for a
  // trend/moving-average/forecast overlay, which assumes chronological
  // order. "axis-asc"/"axis-desc" (e.g. sort a Year axis ascending) is the
  // most common reason to sort a line chart; value-based "asc"/"desc" is
  // also offered for parity with the other chart types, though it will
  // produce a zigzag line since it's no longer time-ordered.
  data = applySortOrder(data, keys, cfg.sortOrder, cfg.customSortValues);
  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? false;
  const showTooltip = cfg.showTooltip ?? true;
  const showLegend = cfg.showLegend ?? true;
  const smoothing = cfg.smoothing ?? 0.5;
  const fontSize = cfg.fontSize ?? 10;
  const labelFontSize = Math.max(8, fontSize - 1);
  const title = cfg.title?.trim();
  const xAxisTitle = cfg.xAxisTitle?.trim();
  const yAxisTitle = cfg.yAxisTitle?.trim();
  const titleColor = cfg.titleColor?.trim() || TEXT_BRIGHT;
  const axisLabelColor = cfg.axisLabelColor?.trim() || TEXT_DIM;

  const maxLabelLen = Math.max(...data.map(d => String(d.name ?? "").length), 4);
  const willRotate = data.length > 8;
  const bottomMargin = (willRotate ? Math.min(20 + maxLabelLen * 5, 110) : 48) + (xAxisTitle ? 16 : 0);
  const MIN_COL_PX = 42;
  const missingMode = cfg.missingValues ?? "zero";
  // A continuous time axis puts each point where its date falls, so a period with no row is a wider step rather than being skipped. It needs every label to be a date.
  const days = data.map((d) => dayNumber(d.name));
  const continuous = cfg.xAxisMode === "continuous" && data.length > 1 && days.every((d) => d !== null);
  const spanDays = continuous ? Math.max(...(days as number[])) - Math.min(...(days as number[])) : 0;
  const dateLabel = spanDays > 730 ? { year: "numeric" } : spanDays > 60 ? { month: "short", year: "2-digit" } : { month: "short", day: "numeric" };
  const forecastPeriods = Math.max(0, cfg.forecastPeriods ?? 0);
  const forecastExtraWidth = (forecastPeriods + Math.max(0, cfg.trendLineForward ?? 0) + Math.max(0, cfg.trendLineBackward ?? 0)) * MIN_COL_PX;

  const resolvedRefMarks = resolveReferenceMarks(data, cfg.referenceMarks, keys[0] ?? "");
  const trendPalette = cfg.palette && cfg.palette.length > 0 ? cfg.palette : DEFAULT_PALETTE;
  const trendKeys = cfg.trendLine ? (cfg.trendPerSeries ? keys : keys.slice(0, 1)) : [];
  // one curve for the first series, or one for every series in the series' own colour; the periods carried past either end make room beside the plot
  const trendSnippet = trendKeys
    .map((k, i) =>
      trendOverlaySnippet(
        trendFitOfData(data, k, cfg.trendLineModel ?? "linear", { intercept: cfg.trendLineIntercept, forward: cfg.trendLineForward, backward: cfg.trendLineBackward }),
        cfg.trendPerSeries ? trendPalette[keys.indexOf(k) % trendPalette.length] : "#f59e0b",
        cfg.trendPerSeries ? `${measureLabel(cfg.measureLabels, k)} trend` : "Trend",
        { equation: !!cfg.trendLineEquation, r2: !!cfg.trendLineR2 },
        i,
      ),
    )
    .join("\n");
  const maWindow = Math.max(0, cfg.movingAverageWindow ?? 0);
  const movingAvgSnippet = maWindow > 1 && keys[0]
    ? overlayLineSnippet("maVals", computeMovingAverage(data, keys[0], maWindow), "#22d3ee", `${maWindow}-pt avg`)
    : "";
  const forecastSnippet = forecastPeriods > 0 && keys[0]
    ? forecastOverlaySnippet(
        computeForecast(data, keys[0], forecastPeriods, cfg.forecastModel ?? "linear", cfg.forecastConfidence ?? 1),
        "#a78bfa",
      )
    : "";

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${chartTextSnippet(showTooltip, cfg.measureLabels)}

const data = ${JSON.stringify(data)};
const keys = ${JSON.stringify(keys)};
const op = ${op};
const fontSize = ${fontSize};

// ── layout ─────────────────────────────────────────────────────────────────
const marginTop = ${title ? 28 + 20 : 28};
const marginRight = keys.length > 1 ? 24 : 16;
const marginBottom = ${bottomMargin};
const marginLeft = ${58 + (yAxisTitle ? 14 : 0)};

const minWidth = data.length * ${MIN_COL_PX} + marginLeft + marginRight + ${forecastExtraWidth};
const svgWidth = Math.max(width, minWidth);
const svgHeight = height;

d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);

const w = svgWidth - marginLeft - marginRight;
const h = svgHeight - marginTop - marginBottom;

const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${crossFilterEmitSnippet(cfg.rawGroupByField, cfg.widgetId, cfg.urlAction)}
const g = svg_.append("g").attr("transform", \`translate(\${marginLeft},\${marginTop})\`);

${title ? `
svg_.append("text").attr("x", svgWidth / 2).attr("y", 16).attr("text-anchor", "middle")
  .style("font-size", (fontSize + 2) + "px").style("font-weight", "600").style("fill", "${titleColor}")
  .text(${JSON.stringify(title)});` : ""}

// ── scales ──────────────────────────────────────────────────────────────────
const horizontal = false; // reference-marks snippet expects this in scope
const missingMode = ${JSON.stringify(missingMode)};
const continuous = ${continuous};
const dayByName = ${JSON.stringify(continuous ? Object.fromEntries(data.map((d, i) => [String(d.name), days[i]])) : {})};
const dateOf = name => new Date(dayByName[name] * 864e5);
const xp = d3.scalePoint().domain(data.map(d => d.name)).range([0, w]).padding(${0.4 + Math.max(0, cfg.trendLineBackward ?? 0)});
// on a continuous axis the position is the date's, not the category's
const xt = continuous ? d3.scaleUtc().domain(d3.extent(data, d => dateOf(d.name))).range([0, w]).nice() : null;
const x = continuous ? Object.assign(name => xt(dateOf(name)), { step: () => w / Math.max(1, data.length - 1) }) : xp;
const timeLabel = d => d.toLocaleDateString(undefined, Object.assign({ timeZone: "UTC" }, ${JSON.stringify(dateLabel)}));
const valueAt = (d, k) => {
  const raw = d[k];
  const empty = raw === null || raw === undefined || raw === "" || Number.isNaN(+raw);
  return empty ? (missingMode === "zero" ? 0 : NaN) : +raw;
};
const allVals = data.flatMap(d => keys.map(k => +d[k] || 0)).filter(v => !isNaN(v));
// What the tooltip says about one point on the axis: every series' value there, by the series' name. A missing value is a dash, not a zero.
const pointCard = name => {
  const row = data.find(r => r.name === name) || {};
  return { title: name, rows: keys.map((k, i) => { const v = valueAt(row, k); return { label: measureName(k), value: Number.isNaN(v) ? "–" : v, color: COLORS[i % COLORS.length] }; }) };
};
// The point of the svg at plot coordinates (px, py), where the page sees it.
const pagePoint = (px, py) => { const box = svg.getBoundingClientRect(); return { clientX: box.left + marginLeft + px, clientY: box.top + marginTop + py }; };
const yMin = d3.min(allVals) ?? 0;
const yMax = d3.max(allVals) ?? 1;
const yPad = (yMax - yMin) * 0.12 || 1;
const y = d3.scaleLinear().domain([Math.min(0, yMin - yPad), yMax + yPad]).nice().range([h, 0]);
const valScale = y; // reference-marks snippet expects this name

// ── grid ────────────────────────────────────────────────────────────────────
${gridLinesSnippet(5)}

// ── x-axis ──────────────────────────────────────────────────────────────────
const xAxisG = g.append("g")
  .attr("transform", \`translate(0,\${h})\`)
  .call(continuous ? d3.axisBottom(xt).ticks(Math.max(2, Math.floor(w / 90))).tickSize(0).tickFormat(timeLabel) : d3.axisBottom(x).tickSize(0));
xAxisG.select(".domain").remove();
xAxisG.selectAll("text")
  .style("font-size", fontSize + "px")
  .style("fill", "${axisLabelColor}")
  .attr("dy", "1.2em");

const slotPx = w / data.length;
const longestLabel = d3.max(data, d => String(d.name).length) ?? 0;
const approxLabelPx = longestLabel * 6.5;
if (!continuous && (data.length > 8 || approxLabelPx > slotPx)) {
  xAxisG.selectAll("text")
    .attr("transform", "rotate(-35)")
    .attr("text-anchor", "end")
    .attr("dx", "-0.5em")
    .attr("dy", "0.5em");
}

// ── y-axis ──────────────────────────────────────────────────────────────────
const yAxisG = g.append("g").call(d3.axisLeft(y).ticks(5).tickFormat(fmt));
yAxisG.select(".domain").remove();
yAxisG.selectAll("text").style("font-size", fontSize + "px").style("fill", "${axisLabelColor}");

${xAxisTitle ? `
g.append("text").attr("x", w / 2).attr("y", h + marginBottom - 6).attr("text-anchor", "middle")
  .style("font-size", fontSize + "px").style("fill", "${axisLabelColor}").text(${JSON.stringify(xAxisTitle)});` : ""}

${yAxisTitle ? `
g.append("text").attr("transform", "rotate(-90)").attr("x", -h / 2).attr("y", -marginLeft + 12).attr("text-anchor", "middle")
  .style("font-size", fontSize + "px").style("fill", "${axisLabelColor}").text(${JSON.stringify(yAxisTitle)});` : ""}

// Sticky y-axis clip
svg_.append("defs").append("clipPath").attr("id", "plot-clip")
  .append("rect").attr("width", w).attr("height", h + 2).attr("y", -1);

// ── zero baseline ────────────────────────────────────────────────────────────
if (yMin < 0) {
  g.append("line")
    .attr("x1", 0).attr("x2", w)
    .attr("y1", y(0)).attr("y2", y(0))
    .style("stroke", "${GRID_DASH}").style("stroke-width", "1");
}

${referenceMarksSnippet(resolvedRefMarks)}

// ── series group (clipped) ────────────────────────────────────────────────────
const seriesG = g.append("g").attr("clip-path", "url(#plot-clip)");

// ── line + area generator ─────────────────────────────────────────────────────
const lineGen = d3.line()
  .defined(d => !isNaN(d._v))
  .x(d => x(d.name))
  .y(d => y(d._v))
  .curve(d3.curveCatmullRom.alpha(${smoothing}));

const areaGen = d3.area()
  .defined(d => !isNaN(d._v))
  .x(d => x(d.name))
  .y0(h).y1(d => y(d._v))
  .curve(d3.curveCatmullRom.alpha(${smoothing}));

keys.forEach((k, i) => {
  const color = COLORS[i % COLORS.length];
  const every = data.map(d => ({ name: d.name, _v: valueAt(d, k) }));
  // "connect" joins the points either side of a missing one; "gap" leaves the line broken there (the generators below skip a point that is not a number)
  const pts = missingMode === "connect" ? every.filter(p => !isNaN(p._v)) : every;
  seriesG.append("path").datum(pts).attr("d", areaGen)
    .attr("fill", color)
    .attr("fill-opacity", keys.length === 1 ? 0.12 : 0.06);
  seriesG.append("path").datum(pts).attr("fill", "none")
    .attr("stroke", color).attr("stroke-width", 2)
    .attr("stroke-linejoin", "round").attr("stroke-linecap", "round")
    .attr("opacity", op).attr("d", lineGen);
});

// ── dots ──────────────────────────────────────────────────────────────────────
keys.forEach((k, i) => {
  const color = COLORS[i % COLORS.length];
  const pts = data.map(d => ({ name: d.name, _v: valueAt(d, k), _k: k, _i: i }));

  const dots = seriesG.selectAll(\`.dot-\${i}\`)
    .data(pts.filter(d => !isNaN(d._v)))
    .join("circle")
    .attr("class", \`dot-series interactive-mark\`)
    .attr("cx", d => x(d.name))
    .attr("cy", d => y(d._v))
    .attr("r", 3.5)
    .attr("fill", color)
    .attr("stroke", "#0f1117").attr("stroke-width", 1.5)
    .attr("opacity", op);

  ${showTooltip ? `
  dots
    .on("mouseover", function(event, d) {
      d3.select(this).raise().attr("r", 6).attr("stroke-width", 2.5);
      seriesG.selectAll(".interactive-mark")
        .filter(function() { return this !== event.currentTarget; })
        .attr("opacity", 0.2);
      showTip(pointCard(d.name), event);
    })
    .on("mousemove", event => {
      placeTip(event);
    })
    .on("mouseout", function() {
      d3.select(this).attr("r", 3.5).attr("stroke-width", 1.5);
      seriesG.selectAll(".interactive-mark").attr("opacity", op);
      hideTip();
    });
  ` : ""}
});

// ── analytics overlays: trend line / moving average / forecast ──────────────
${trendSnippet}
${movingAvgSnippet}
${forecastSnippet}

// ── click selection (dots) ───────────────────────────────────────────────────
let selectedName = null;
const mergedDots = seriesG.selectAll(".interactive-mark");
mergedDots.on("click", function(event, d) {
  event.stopPropagation();
  __dlwayEmit("cross-filter", d.name);
  if (selectedName === d.name) {
    selectedName = null;
    mergedDots.attr("stroke", "#0f1117").attr("r", 3.5).attr("stroke-width", 1.5);
    xAxisG.selectAll(".tick text").classed("selected-tick", false);
    hideTip();
  } else {
    selectedName = d.name;
    mergedDots.attr("stroke", "#0f1117").attr("r", 3.5).attr("stroke-width", 1.5);
    mergedDots.filter(dd => dd.name === d.name)
      .attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 2.5).attr("r", 5.5);
    xAxisG.selectAll(".tick text").classed("selected-tick", false);
    xAxisG.selectAll(".tick text")
      .filter(t => t === d.name)
      .classed("selected-tick", true);
  }
});
mergedDots.on("contextmenu", function(event, d) {
  event.preventDefault();
  event.stopPropagation();
  __dlwayEmit("drillthrough", d.name);
});

// ── x-axis label click → tooltip + select ──────────────────────────────────
${showTooltip ? `
const tickStyle = document.createElement('style');
tickStyle.textContent = '.selected-tick { font-weight: 700 !important; fill: ${TEXT_BRIGHT} !important; }';
document.head.appendChild(tickStyle);

xAxisG.selectAll(".tick text")
  .style("cursor", "pointer")
  .on("click", function(event, d) {
    event.stopPropagation();
    const name = d;
    const row = data.find(r => r.name === name);
    if (!row) return;

    if (selectedName === name) {
      // deselect
      selectedName = null;
      seriesG.selectAll(".interactive-mark")
        .attr("stroke", "#0f1117").attr("r", 3.5).attr("stroke-width", 1.5);
      xAxisG.selectAll(".tick text").classed("selected-tick", false);
      hideTip();
      return;
    }

    // highlight tick
    xAxisG.selectAll(".tick text").classed("selected-tick", false);
    d3.select(this).classed("selected-tick", true);

    // the tooltip goes by the data point, not by the axis label
    showTip(pointCard(name), pagePoint(x(name), y(+row[keys[0]] || 0)));

    // select point(s)
    selectedName = name;
    seriesG.selectAll(".interactive-mark")
      .attr("stroke", "#0f1117").attr("r", 3.5).attr("stroke-width", 1.5);
    seriesG.selectAll(".interactive-mark")
      .filter(dd => dd.name === name)
      .attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 2.5).attr("r", 5.5);
  });` : ""}

// ── value labels ──────────────────────────────────────────────────────────────
${showLabels ? `
keys.forEach((k, i) => {
  const pts = data.map(d => ({ name: d.name, _v: +d[k] || 0 }));
  seriesG.selectAll(\`.lbl-\${i}\`).data(pts).join("text")
    .attr("class", \`lbl-\${i}\`)
    .attr("x", d => x(d.name))
    .attr("y", d => y(d._v) - 9)
    .attr("text-anchor", "middle")
    .style("font-size", "${labelFontSize}px").style("fill", "${TEXT_DIM}")
    .text(d => fmt(d._v));
});` : ""}

// ── keyboard navigation ───────────────────────────────────────────────────────
let focusIdx = -1;
const focusRing = g.append("circle")
  .attr("r", 9).attr("fill", "none")
  .attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 1.5)
  .attr("stroke-dasharray", "3,2").style("opacity", 0).style("pointer-events", "none");

d3.select(window).on("keydown.line", function(event) {
  if (!["ArrowLeft", "ArrowRight", "Escape"].includes(event.key)) return;
  event.preventDefault();
  if (event.key === "Escape") { focusIdx = -1; focusRing.style("opacity", 0); hideTip(); return; }
  focusIdx = event.key === "ArrowRight"
    ? Math.min(focusIdx + 1, data.length - 1)
    : Math.max(focusIdx - 1, 0);
  if (focusIdx < 0) focusIdx = 0;
  const d = data[focusIdx];
  const cx = x(d.name), cy = y(+d[keys[0]] || 0);
  focusRing.attr("cx", cx).attr("cy", cy).style("opacity", 1);
  showTip(pointCard(d.name), pagePoint(cx, cy));
});

// ── legend ────────────────────────────────────────────────────────────────────
if (keys.length > 1 && ${showLegend}) {
  legendRow(svg_.append("g").attr("transform", "translate(" + marginLeft + "," + (${title ? 22 : 0} + 12) + ")"),
    keys.map((k, i) => ({ label: measureName(k), color: COLORS[i % COLORS.length], swatch: "line" })),
    { maxWidth: Math.min(svgWidth, width) - marginLeft - 8 });
}

// ── export listener ───────────────────────────────────────────────────────────
window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "line-chart.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const escCsv = (v) => {
      let s = String(v);
      if (/^[=+\\-@]/.test(s)) s = "'" + s;
      if (/[",\\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
      return s;
    };
    const headers = ["name", ...keys];
    const rows = data.map(d => headers.map(h => escCsv(d[h] ?? '')).join(","));
    navigator.clipboard.writeText([headers.map(h => escCsv(measureName(h))).join(","), ...rows].join("\\n")).catch(() => {});
  }
});

// ── a11y ──────────────────────────────────────────────────────────────────────
svg_.attr("role", "img")
  .attr("aria-label", \`Line chart with \${keys.length} series, \${data.length} points\`);

// Global deselect (canvas click or Escape)
svg_.on("click.deselect", () => {
  selectedName = null;
  seriesG.selectAll(".interactive-mark")
    .attr("stroke", "#0f1117").attr("r", 3.5).attr("stroke-width", 1.5);
  xAxisG.selectAll(".tick text").classed("selected-tick", false);
  hideTip();
});
`.trim();
}
