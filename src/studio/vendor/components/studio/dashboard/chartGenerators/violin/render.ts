import { cartesianFrameSnippet, bandPaddingFromBarSize } from "../shared/cartesian";
import { TEXT_BRIGHT, TEXT_DIM, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { ViolinChartConfig } from "./types";

const SAMPLE_POINTS = 40;

function silvermanBandwidth(values: number[]): number {
  const n = values.length;
  if (n < 2) return 1;
  const mean = values.reduce((s, v) => s + v, 0) / n;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1);
  const std = Math.sqrt(variance) || 1;
  return Math.max(1.06 * std * Math.pow(n, -0.2), 1e-6);
}

function gaussianKDE(values: number[], bandwidth: number, samplePoints: number[]): number[] {
  const n = values.length;
  return samplePoints.map((x) => {
    let sum = 0;
    for (const v of values) {
      const u = (x - v) / bandwidth;
      sum += Math.exp(-0.5 * u * u);
    }
    return sum / (n * bandwidth * Math.sqrt(2 * Math.PI));
  });
}

interface ViolinSeries {
  name: string;
  samples: number[]; // y-positions
  density: number[]; // matching density at each sample
  median: number;
  count: number;
}

export function buildViolinCode(
  data: ChartDataRow[],
  rawRecords: Record<string, unknown>[],
  cfg: ViolinChartConfig,
): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Violin plot needs at least one measure`;

  const op = (cfg.opacity ?? 90) / 100;
  const showTooltip = cfg.showTooltip ?? true;
  const groupField = cfg.rawGroupByField;
  const degenerate = !groupField || rawRecords.length === 0;

  // Determines category (x-axis) order below.
  data = applySortOrder(data, key, cfg.sortOrder, cfg.customSortValues);

  const groups: Record<string, number[]> = {};
  if (!degenerate) {
    for (const row of rawRecords) {
      const cat = String(row[groupField!] ?? "");
      const v = Number(row[key]);
      if (!Number.isFinite(v)) continue;
      (groups[cat] ??= []).push(v);
    }
  }

  const allValues = degenerate ? data.map((d) => Number(d[key]) || 0) : Object.values(groups).flat();
  const vMin = Math.min(...allValues, 0);
  const vMax = Math.max(...allValues, 1);
  const pad = (vMax - vMin) * 0.08 || 1;
  const valueDomain: [number, number] = [vMin - pad, vMax + pad];
  const samplePoints = Array.from({ length: SAMPLE_POINTS }, (_, i) => valueDomain[0] + ((valueDomain[1] - valueDomain[0]) * i) / (SAMPLE_POINTS - 1));

  const series: ViolinSeries[] = data.map((d) => {
    const vals = degenerate ? [Number(d[key]) || 0] : (groups[d.name as string] ?? []).slice().sort((a, b) => a - b);
    if (vals.length < 2) {
      return { name: String(d.name), samples: samplePoints, density: samplePoints.map(() => 0), median: vals[0] ?? 0, count: vals.length };
    }
    const bw = silvermanBandwidth(vals);
    const density = gaussianKDE(vals, bw, samplePoints);
    const maxD = Math.max(...density) || 1;
    const mid = vals[Math.floor(vals.length / 2)];
    return { name: String(d.name), samples: samplePoints, density: density.map((v) => v / maxD), median: mid, count: vals.length };
  });

  const frame = cartesianFrameSnippet(data, [key], cfg.palette, {
    orientation: "vertical",
    catScaleType: "band",
    bandPadding: bandPaddingFromBarSize(cfg.barSize),
    valueDomain,
    showTooltip,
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

const series = ${JSON.stringify(series)};
const bw = catScale.bandwidth();
const halfW = Math.min(bw * 0.42, 44);

${degenerate ? `
g.append("text").attr("x", w / 2).attr("y", -6).attr("text-anchor", "middle")
  .style("font-size", "9px").style("fill", "${TEXT_DIM}")
  .text("Showing per-category single values only, load the raw dataset for a real density estimate");` : ""}

const violinArea = d3.area()
  .x0(d => -d.density * halfW)
  .x1(d => d.density * halfW)
  .y(d => valScale(d.y))
  .curve(d3.curveCatmullRom);

const violinG = seriesG.selectAll(".violin").data(series).join("g")
  .attr("class", "violin interactive-mark")
  .attr("transform", d => \`translate(\${catScale(d.name) + bw / 2},0)\`);

violinG.append("path")
  .datum(d => d.samples.map((y, i) => ({ y, density: d.density[i] })))
  .attr("d", violinArea)
  .attr("fill", COLORS[0]).attr("fill-opacity", ${op}).attr("stroke", COLORS[0]).attr("stroke-width", 1);

// median tick
violinG.append("line")
  .attr("x1", -halfW * 0.5).attr("x2", halfW * 0.5)
  .attr("y1", d => valScale(d.median)).attr("y2", d => valScale(d.median))
  .style("stroke", "${TEXT_BRIGHT}").style("stroke-width", 2);

${showTooltip ? `
violinG
  .on("mouseover", function(event, d) {
    d3.select(this).style("opacity", 1);
    violinG.filter(function() { return this !== event.currentTarget; }).style("opacity", 0.35);
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${d.name}</div>Median: <b style="color:${TEXT_BRIGHT}">\${fmt(d.median)}</b><br/><span style="color:${TEXT_DIM}">\${d.count} values</span>\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    violinG.style("opacity", 1);
    hideTip();
  });` : ""}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "violin-plot.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = series.map(d => \`\${d.name},\${d.median},\${d.count}\`);
    navigator.clipboard.writeText(["name,median,count", ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Violin plot of ${key} across \${series.length} categories\`);
`.trim();
}
