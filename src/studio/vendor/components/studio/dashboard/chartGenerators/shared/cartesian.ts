// Shared cartesian frame builder — margins, scales, grid, axes, clip-path.
// Used by every bar/column/area-family generator so each chart file only has
// to describe its marks + interactions, not re-derive layout math.
import { paletteSnippet, fmtSnippet, chartTextSnippet, TEXT_DIM, TEXT_BRIGHT, GRID_DASH } from "./theme";
import { buildFmtSnippet, isDefaultFormat, type DisplayUnit, type NumberFormatKind } from "./format";
import { resolveReferenceMarks, referenceMarksSnippet, type ReferenceLineSpec } from "./referenceLines";
import { resolveAnnotations, annotationsSnippet, type AnnotationSpec } from "./annotations";
import type { ChartDataRow } from "../types";

export interface CartesianFrameOptions {
  /** "vertical" = categories on x (columns); "horizontal" = categories on y (bars) */
  orientation?: "vertical" | "horizontal";
  /** Scale used for the category axis. Bars/columns need "band" (has width); line/area-ish marks want "point". */
  catScaleType?: "band" | "point";
  bandPadding?: number;
  /** [min, max] for the value axis, pre-computed by the caller (handles stacking/percent/negatives). */
  valueDomain: [number, number];
  valueTicks?: number;
  /** Render value-axis ticks as "N%" instead of the compact number formatter. */
  percent?: boolean;
  minCategoryPx?: number;
  showTooltip?: boolean;
  /** What each measure is called on the shelves, by its key: the frame's `measureName` (theme.ts chartTextSnippet) reads it for legends and tooltips. */
  measureLabels?: Record<string, string>;
  /** Extra px reserved on the margin opposite the category-label margin (e.g. for a legend row). */
  extraTopMargin?: number;
  /** Chart title, rendered centered above the plot. */
  title?: string;
  /** Base tick/label font size in px (default 10). */
  fontSize?: number;
  xAxisTitle?: string;
  yAxisTitle?: string;
  titleColor?: string;
  /** Applies to axis tick labels + axis titles. */
  axisLabelColor?: string;
  /** Overrides the auto-computed value-axis domain (Power BI's fixed axis min/max). */
  yAxisMin?: number;
  yAxisMax?: number;
  /** Overrides the default K/M/B compact formatter. */
  displayUnit?: DisplayUnit;
  numberFormat?: NumberFormatKind;
  /** "grouped": a category name made of levels ("East › Technology") is drawn with its last level under the mark and the outer ones once under each run. */
  axisLabelMode?: "flat" | "grouped";
  /** Constant/average/min/max reference lines + shaded bands. */
  referenceMarks?: ReferenceLineSpec[];
  /** Point annotations (marker + callout label pinned to one category's value). */
  annotations?: AnnotationSpec[];
  /** Adds a bottom-pinned range slider that scrubs horizontal scroll position — only rendered
   *  when the chart is actually wider than its container (many categories). */
  zoomEnabled?: boolean;
}

/** What separates the levels of a category name drawn as a grouped axis. */
export const AXIS_LEVEL_SEPARATOR = " › ";

export interface CartesianFrame {
  code: string;
}

/** Maps the MarksPanel "Bar Size" slider (10-80, default 40) to a d3 band-scale padding fraction. */
export function bandPaddingFromBarSize(barSize?: number): number {
  const v = Math.min(Math.max(barSize ?? 40, 10), 90);
  return Math.min(Math.max(1 - v / 100, 0.08), 0.75);
}

export function cartesianFrameSnippet(
  data: ChartDataRow[],
  keys: string[],
  palette: string[] | undefined,
  opts: CartesianFrameOptions,
): string {
  const orientation = opts.orientation ?? "vertical";
  const catScaleType = opts.catScaleType ?? "band";
  const bandPadding = opts.bandPadding ?? 0.3;
  const showTooltip = opts.showTooltip ?? true;
  const minCategoryPx = opts.minCategoryPx ?? (orientation === "vertical" ? 42 : 28);
  const valueTicks = opts.valueTicks ?? 5;
  const fontSize = opts.fontSize ?? 10;
  const title = opts.title?.trim();
  const xAxisTitle = opts.xAxisTitle?.trim();
  const yAxisTitle = opts.yAxisTitle?.trim();
  const titleColor = opts.titleColor?.trim() || TEXT_BRIGHT;
  const axisLabelColor = opts.axisLabelColor?.trim() || TEXT_DIM;
  const titleHeight = title ? 22 : 0;
  const extraTopMargin = (opts.extraTopMargin ?? 0) + titleHeight;

  // A grouped axis shows each name's last level under its mark and the levels above it once under the run of marks that share them.
  const grouped = opts.axisLabelMode === "grouped" && data.length > 0 && data.every((d) => String(d.name ?? "").indexOf(AXIS_LEVEL_SEPARATOR) > 0);
  const levelCount = grouped ? Math.max(...data.map((d) => String(d.name).split(AXIS_LEVEL_SEPARATOR).length)) : 1;
  const maxLabelLen = Math.max(...data.map((d) => String(grouped ? String(d.name).split(AXIS_LEVEL_SEPARATOR).pop() : d.name ?? "").length), 4);

  // Vertical: category labels sit under the x-axis, may rotate when tight.
  const willRotate = orientation === "vertical" && data.length > 8;
  const categoryMargin =
    orientation === "vertical"
      ? willRotate
        ? Math.min(20 + maxLabelLen * 5, 110)
        : 48
      : Math.min(24 + maxLabelLen * 6, 170);

  const marginTop = 20 + extraTopMargin;
  const marginRight = orientation === "vertical" ? (keys.length > 1 ? 24 : 16) : 28;
  const groupedExtra = grouped ? (levelCount - 1) * 18 : 0;
  const marginBottom = (orientation === "vertical" ? categoryMargin + groupedExtra : 40) + (xAxisTitle ? 16 : 0);
  const marginLeft = (orientation === "vertical" ? 58 : categoryMargin + groupedExtra * 2) + (yAxisTitle ? 14 : 0);

  const useCustomFmt = !isDefaultFormat(opts.displayUnit, opts.numberFormat);
  const resolvedRefMarks = resolveReferenceMarks(data, opts.referenceMarks, keys[0] ?? "");
  const resolvedAnnotations = resolveAnnotations(data, opts.annotations, keys[0] ?? "");
  const overriddenDomain: [number, number] = [
    opts.yAxisMin ?? opts.valueDomain[0],
    opts.yAxisMax ?? opts.valueDomain[1],
  ];

  return `
${paletteSnippet(palette)}
${useCustomFmt ? buildFmtSnippet(opts.displayUnit, opts.numberFormat) : fmtSnippet}
${chartTextSnippet(showTooltip, opts.measureLabels)}

const data = ${JSON.stringify(data)};
const keys = ${JSON.stringify(keys)};
const horizontal = ${orientation === "horizontal"};
const percentAxis = ${!!opts.percent};
const fontSize = ${fontSize};

const marginTop = ${marginTop};
const titleBand = ${titleHeight};
const marginRight = ${marginRight};
const marginBottom = ${marginBottom};
const marginLeft = ${marginLeft};

const minWidth = horizontal ? 320 : (data.length * ${minCategoryPx} + marginLeft + marginRight);
const minHeight = horizontal ? Math.max(data.length * ${minCategoryPx}, 120) + marginTop + marginBottom : 160;
const svgWidth = Math.max(width, minWidth);
const svgHeight = Math.max(height, horizontal ? minHeight : height);

d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);

const w = svgWidth - marginLeft - marginRight;
const h = svgHeight - marginTop - marginBottom;

const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
const g = svg_.append("g").attr("transform", \`translate(\${marginLeft},\${marginTop})\`);

${title ? `
svg_.append("text").attr("x", svgWidth / 2).attr("y", 16).attr("text-anchor", "middle")
  .style("font-size", (fontSize + 2) + "px").style("font-weight", "600").style("fill", "${titleColor}")
  .text(${JSON.stringify(title)});` : ""}

// ── scales ──────────────────────────────────────────────────────────────────
const catRange = horizontal ? [0, h] : [0, w];
const catScale = ${catScaleType === "band" ? `d3.scaleBand().domain(data.map(d => d.name)).range(catRange).padding(${bandPadding})` : `d3.scalePoint().domain(data.map(d => d.name)).range(catRange).padding(0.4)`};
const valDomain = ${JSON.stringify(overriddenDomain)};
const valScale = d3.scaleLinear().domain(valDomain).nice().range(horizontal ? [0, w] : [h, 0]);
const valFmt = percentAxis ? (v => Math.round(v) + "%") : fmt;

const x = horizontal ? valScale : catScale;
const y = horizontal ? catScale : valScale;

// ── grid ────────────────────────────────────────────────────────────────────
g.append("g").attr("class", "grid")
  .call(horizontal
    ? d3.axisBottom(valScale).ticks(${valueTicks}).tickSize(h).tickFormat(() => "")
    : d3.axisLeft(valScale).ticks(${valueTicks}).tickSize(-w).tickFormat(() => ""))
  .call(a => {
    a.select(".domain").remove();
    a.selectAll("line").style("stroke", "${GRID_DASH}").style("stroke-dasharray", "3,3");
  });

// ── category axis ─────────────────────────────────────────────────────────────
const catAxisG = g.append("g")
  .attr("transform", horizontal ? "translate(0,0)" : \`translate(0,\${h})\`)
  .call(horizontal ? d3.axisLeft(catScale).tickSize(0) : d3.axisBottom(catScale).tickSize(0));
catAxisG.select(".domain").remove();
catAxisG.selectAll("text").style("font-size", fontSize + "px").style("fill", "${axisLabelColor}")
  .attr("dy", horizontal ? "0.32em" : "1.2em");

const grouped = ${grouped};
if (grouped) {
  // inner label under the mark; every level above it once under its run of marks, with a rule over the run
  const sep = ${JSON.stringify(AXIS_LEVEL_SEPARATOR)};
  catAxisG.selectAll("text").text(n => String(n).split(sep).pop());
  const levels = Math.max(...data.map(d => String(d.name).split(sep).length)) - 1;
  for (let lv = 0; lv < levels; lv++) {
    const runs = [];
    data.forEach(d => {
      const parts = String(d.name).split(sep);
      const key = parts.slice(0, lv + 1).join(sep), text = parts[lv];
      const last = runs[runs.length - 1];
      if (last && last.key === key) last.names.push(d.name); else runs.push({ key, text, names: [d.name] });
    });
    runs.forEach(r => {
      const a = catScale(r.names[0]), b = catScale(r.names[r.names.length - 1]) + (catScale.bandwidth ? catScale.bandwidth() : 0);
      const offset = (levels - lv) * 18;
      if (horizontal) {
        g.append("line").attr("class", "axis-group-rule").attr("x1", -marginLeft + 4 + (lv * 0)).attr("x2", -marginLeft + 4).attr("y1", a).attr("y2", b).style("stroke", "${GRID_DASH}");
        g.append("text").attr("class", "axis-group-label").attr("transform", "translate(" + (-marginLeft + 14) + "," + ((a + b) / 2) + ") rotate(-90)").attr("text-anchor", "middle")
          .style("font-size", fontSize + "px").style("font-weight", "600").style("fill", "${axisLabelColor}").text(r.text);
      } else {
        g.append("line").attr("class", "axis-group-rule").attr("x1", a).attr("x2", b).attr("y1", h + 26 + offset - 14).attr("y2", h + 26 + offset - 14).style("stroke", "${GRID_DASH}");
        g.append("text").attr("class", "axis-group-label").attr("x", (a + b) / 2).attr("y", h + 26 + offset).attr("text-anchor", "middle")
          .style("font-size", fontSize + "px").style("font-weight", "600").style("fill", "${axisLabelColor}").text(r.text);
      }
    });
  }
}

if (!horizontal && !grouped) {
  const slotPx = w / data.length;
  const longestLabel = d3.max(data, d => String(d.name).length) ?? 0;
  const approxLabelPx = longestLabel * 6.5;
  if (data.length > 8 || approxLabelPx > slotPx) {
    catAxisG.selectAll("text")
      .attr("transform", "rotate(-35)")
      .attr("text-anchor", "end")
      .attr("dx", "-0.5em")
      .attr("dy", "0.5em");
  }
}

// ── value axis ─────────────────────────────────────────────────────────────────
const valAxisG = g.append("g")
  .attr("transform", horizontal ? \`translate(0,\${h})\` : "translate(0,0)")
  .call(horizontal ? d3.axisBottom(valScale).ticks(${valueTicks}).tickFormat(valFmt) : d3.axisLeft(valScale).ticks(${valueTicks}).tickFormat(valFmt));
valAxisG.select(".domain").remove();
valAxisG.selectAll("text").style("font-size", fontSize + "px").style("fill", "${axisLabelColor}");

${xAxisTitle ? `
g.append("text").attr("x", w / 2).attr("y", h + marginBottom - 6).attr("text-anchor", "middle")
  .style("font-size", fontSize + "px").style("fill", "${axisLabelColor}").text(${JSON.stringify(xAxisTitle)});` : ""}

${yAxisTitle ? `
g.append("text").attr("transform", "rotate(-90)").attr("x", -h / 2).attr("y", -marginLeft + 12).attr("text-anchor", "middle")
  .style("font-size", fontSize + "px").style("fill", "${axisLabelColor}").text(${JSON.stringify(yAxisTitle)});` : ""}

// ── clip + zero baseline ─────────────────────────────────────────────────────
svg_.append("defs").append("clipPath").attr("id", "plot-clip")
  .append("rect").attr("x", -1).attr("y", -1).attr("width", w + 2).attr("height", h + 2);

if (valDomain[0] < 0 && valDomain[1] > 0) {
  const zero = valScale(0);
  g.append("line")
    .attr("x1", horizontal ? zero : 0).attr("x2", horizontal ? zero : w)
    .attr("y1", horizontal ? 0 : zero).attr("y2", horizontal ? h : zero)
    .style("stroke", "${GRID_DASH}").style("stroke-width", "1");
}

${referenceMarksSnippet(resolvedRefMarks)}
${annotationsSnippet(resolvedAnnotations)}

${opts.zoomEnabled ? `
// Zoom slider. Only meaningful once the chart is actually wider than its container (many
// categories); scrubs the scroll-container's horizontal position rather than re-scaling marks,
// which keeps this a single addition here instead of touching every chart type's draw code.
(function() {
  const stale = document.getElementById("zoom-slider");
  if (stale) stale.remove();
  if (svgWidth <= containerW) return;
  const zoomBar = document.createElement("input");
  zoomBar.type = "range";
  zoomBar.id = "zoom-slider";
  zoomBar.min = "0";
  zoomBar.max = "1000";
  zoomBar.value = "0";
  zoomBar.title = "Zoom / scroll";
  Object.assign(zoomBar.style, { position: "fixed", left: "8px", right: "8px", bottom: "2px", zIndex: "6", width: "calc(100% - 16px)", height: "14px" });
  zoomBar.addEventListener("input", () => {
    const maxScroll = container.scrollWidth - container.clientWidth;
    container.scrollLeft = (+zoomBar.value / 1000) * maxScroll;
  });
  document.body.appendChild(zoomBar);
})();` : ""}

const seriesG = g.append("g").attr("clip-path", "url(#plot-clip)");
`.trim();
}

/** The series legend above the plot, under the title, in the room `extraTopMargin` keeps for it: one row that never runs past the visible width (theme.ts
 *  legendRow). Pass `show=false` (or a single series) to skip it. */
export function legendSnippet(keysVar = "keys", show = true, topOffset = -12): string {
  if (!show) return "";
  return `
if (${keysVar}.length > 1) {
  legendRow(svg_.append("g").attr("transform", "translate(" + marginLeft + "," + (${topOffset < 0 ? "titleBand + 12" : topOffset}) + ")"),
    ${keysVar}.map((k, i) => ({ label: measureName(k), color: COLORS[i % COLORS.length], swatch: "square" })),
    { maxWidth: Math.min(svgWidth, width) - marginLeft - 8 });
}`.trim();
}
