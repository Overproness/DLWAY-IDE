import { cartesianFrameSnippet, bandPaddingFromBarSize } from "../shared/cartesian";
import { TEXT_BRIGHT, TEXT_DIM, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { BoxplotChartConfig } from "./types";

function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return sorted[base + 1] !== undefined
    ? sorted[base] + rest * (sorted[base + 1] - sorted[base])
    : sorted[base];
}

interface BoxStat {
  name: string;
  sub: string;
  subIndex: number;
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  outliers: number[];
}

function computeStats(vals: number[], name: string, sub: string, subIndex: number): BoxStat {
  const q1 = quantile(vals, 0.25);
  const q3 = quantile(vals, 0.75);
  const iqr = q3 - q1;
  const lo = q1 - 1.5 * iqr;
  const hi = q3 + 1.5 * iqr;
  const inliers = vals.filter((v) => v >= lo && v <= hi);
  const outliers = vals.filter((v) => v < lo || v > hi);
  return {
    name,
    sub,
    subIndex,
    min: inliers.length ? inliers[0] : vals[0],
    q1,
    median: quantile(vals, 0.5),
    q3,
    max: inliers.length ? inliers[inliers.length - 1] : vals[vals.length - 1],
    outliers,
  };
}

export function buildBoxplotCode(
  data: ChartDataRow[],
  rawRecords: Record<string, unknown>[],
  cfg: BoxplotChartConfig,
): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Box plot needs at least one measure`;

  const op = (cfg.opacity ?? 90) / 100;
  const showTooltip = cfg.showTooltip ?? true;
  const showLegend = cfg.showLegend ?? true;
  const groupField = cfg.rawGroupByField;
  const colorField = cfg.colorKey ?? null;
  const degenerate = !groupField || rawRecords.length === 0;

  // Determines category (x-axis) order below — "asc"/"desc" sorts by this
  // measure's per-category aggregate, "axis-asc"/"axis-desc" by category name.
  data = applySortOrder(data, key, cfg.sortOrder, cfg.customSortValues);

  // catName -> subName -> raw values (subName is "__all__" with no Color field —
  // a secondary grouping dimension, e.g. Region x Gender per Lab 5's boxplot task).
  const groups: Record<string, Record<string, number[]>> = {};
  if (!degenerate) {
    for (const row of rawRecords) {
      const cat = String(row[groupField!] ?? "");
      const sub = colorField ? String(row[colorField] ?? "") : "__all__";
      const v = Number(row[key]);
      if (!Number.isFinite(v)) continue;
      (groups[cat] ??= {});
      (groups[cat][sub] ??= []).push(v);
    }
  }

  const subKeys = colorField
    ? Array.from(new Set(Object.values(groups).flatMap((g) => Object.keys(g)))).slice(0, 8)
    : ["__all__"];

  const stats: BoxStat[] = data.flatMap((d) => {
    if (degenerate) return [computeStats([Number(d[key]) || 0], String(d.name), "__all__", 0)];
    const catGroups = groups[d.name as string] ?? {};
    return subKeys
      .map((sub, i) => {
        const vals = (catGroups[sub] ?? []).slice().sort((a, b) => a - b);
        return vals.length ? computeStats(vals, String(d.name), sub, i) : null;
      })
      .filter((s): s is BoxStat => s !== null);
  });

  const allVals = stats.flatMap((s) => [s.min, s.max, ...s.outliers]);
  const vMin = Math.min(0, ...allVals);
  const vMax = Math.max(...allVals, 1);
  const pad = (vMax - vMin) * 0.08 || 1;
  const valueDomain: [number, number] = [vMin, vMax + pad];

  const frame = cartesianFrameSnippet(data, [key], cfg.palette, {
    orientation: "vertical",
    catScaleType: "band",
    bandPadding: bandPaddingFromBarSize(cfg.barSize),
    valueDomain,
    showTooltip,
    extraTopMargin: subKeys.length > 1 && showLegend ? 14 : 0,
    title: cfg.title,
    fontSize: cfg.fontSize,
    xAxisTitle: cfg.xAxisTitle,
    yAxisTitle: cfg.yAxisTitle,
    titleColor: cfg.titleColor,
    axisLabelColor: cfg.axisLabelColor,
    referenceMarks: cfg.referenceMarks,
    annotations: cfg.annotations,
    zoomEnabled: cfg.zoomEnabled,
    yAxisMin: cfg.yAxisMin,
    yAxisMax: cfg.yAxisMax,
    displayUnit: cfg.displayUnit,
    numberFormat: cfg.numberFormat,
  });

  return `
${frame}

const stats = ${JSON.stringify(stats)};
const subKeys = ${JSON.stringify(subKeys)};
const bw = catScale.bandwidth();
const subBw = bw / subKeys.length;
const boxW = Math.min(subBw * 0.65, subKeys.length > 1 ? 36 : 48);
const boxX = d => catScale(d.name) + d.subIndex * subBw + subBw / 2;

${degenerate ? `
g.append("text").attr("x", w / 2).attr("y", -6).attr("text-anchor", "middle")
  .style("font-size", "9px").style("fill", "${TEXT_DIM}")
  .text("Showing per-category totals only, load the raw dataset for true quartiles");` : ""}

const boxG = seriesG.selectAll(".box").data(stats).join("g").attr("class", "box interactive-mark");

// whiskers
boxG.append("line")
  .attr("x1", boxX).attr("x2", boxX)
  .attr("y1", d => valScale(d.min)).attr("y2", d => valScale(d.q1))
  .style("stroke", "${TEXT_DIM}").style("stroke-width", 1.5);
boxG.append("line")
  .attr("x1", boxX).attr("x2", boxX)
  .attr("y1", d => valScale(d.q3)).attr("y2", d => valScale(d.max))
  .style("stroke", "${TEXT_DIM}").style("stroke-width", 1.5);
boxG.append("line")
  .attr("x1", d => boxX(d) - boxW * 0.25).attr("x2", d => boxX(d) + boxW * 0.25)
  .attr("y1", d => valScale(d.min)).attr("y2", d => valScale(d.min))
  .style("stroke", "${TEXT_DIM}").style("stroke-width", 1.5);
boxG.append("line")
  .attr("x1", d => boxX(d) - boxW * 0.25).attr("x2", d => boxX(d) + boxW * 0.25)
  .attr("y1", d => valScale(d.max)).attr("y2", d => valScale(d.max))
  .style("stroke", "${TEXT_DIM}").style("stroke-width", 1.5);

// box (Q1-Q3)
boxG.append("rect")
  .attr("x", d => boxX(d) - boxW / 2)
  .attr("width", boxW)
  .attr("y", d => valScale(d.q3))
  .attr("height", d => Math.max(1, valScale(d.q1) - valScale(d.q3)))
  .attr("fill", d => COLORS[d.subIndex % COLORS.length]).attr("opacity", ${op}).attr("stroke", "${TEXT_DIM}").attr("stroke-width", 1).attr("rx", 2);

// median line
boxG.append("line")
  .attr("x1", d => boxX(d) - boxW / 2).attr("x2", d => boxX(d) + boxW / 2)
  .attr("y1", d => valScale(d.median)).attr("y2", d => valScale(d.median))
  .style("stroke", "${TEXT_BRIGHT}").style("stroke-width", 2);

// outliers
boxG.each(function(d) {
  d3.select(this).selectAll(".outlier").data(d.outliers).join("circle")
    .attr("class", "outlier")
    .attr("cx", boxX(d)).attr("cy", v => valScale(v))
    .attr("r", 2.5).attr("fill", "none").attr("stroke", COLORS[d.subIndex % COLORS.length]).attr("stroke-width", 1.2);
});

${showTooltip ? `
boxG
  .on("mouseover", function(event, d) {
    d3.select(this).style("opacity", 1);
    boxG.filter(function() { return this !== event.currentTarget; }).style("opacity", 0.35);
    const subLine = d.sub !== "__all__" ? \`<div style="opacity:.7">\${d.sub}</div>\` : "";
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${d.name}</div>\${subLine}Max: <b style="color:${TEXT_BRIGHT}">\${fmt(d.max)}</b><br/>Q3: \${fmt(d.q3)}<br/>Median: <b style="color:${TEXT_BRIGHT}">\${fmt(d.median)}</b><br/>Q1: \${fmt(d.q1)}<br/>Min: <b style="color:${TEXT_BRIGHT}">\${fmt(d.min)}</b>\${d.outliers.length ? '<br/><span style="color:${TEXT_DIM}">' + d.outliers.length + ' outlier(s)</span>' : ''}\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    boxG.style("opacity", 1);
    hideTip();
  });` : ""}

${showLegend ? `
if (subKeys.length > 1) {
  const leg = svg_.append("g").attr("transform", \`translate(\${marginLeft}, 10)\`);
  subKeys.forEach((k, i) => {
    const lg = leg.append("g").attr("transform", \`translate(\${i * 90}, 0)\`);
    lg.append("rect").attr("width", 10).attr("height", 10).attr("y", -8).attr("rx", 2).attr("fill", COLORS[i % COLORS.length]);
    lg.append("text").attr("x", 14).attr("y", 1).style("font-size", "10px").style("fill", "${TEXT_DIM}").text(k);
  });
}` : ""}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "boxplot.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = stats.map(d => \`\${d.name},\${d.sub},\${d.min},\${d.q1},\${d.median},\${d.q3},\${d.max}\`);
    navigator.clipboard.writeText(["name,sub,min,q1,median,q3,max", ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Box plot of ${key} across \${stats.length} categories\`);
`.trim();
}
