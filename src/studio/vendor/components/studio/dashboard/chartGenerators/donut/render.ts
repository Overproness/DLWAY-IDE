import { paletteSnippet, categoryColorsSnippet, fmtSnippet, tooltipDiv, titleSnippet, crossFilterEmitSnippet, TEXT_DIM, TEXT_BRIGHT, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { DonutChartConfig } from "./types";

const MAX_SLICES = 11; // + one "Other" slice if there's more than this many categories

export function buildDonutCode(data: ChartDataRow[], cfg: DonutChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Donut chart needs at least one measure`;

  data = applySortOrder(data, key, cfg.sortOrder ?? "desc", cfg.customSortValues);

  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? false;
  const showTooltip = cfg.showTooltip ?? true;
  const showLegend = cfg.showLegend ?? true;
  const fontSize = cfg.fontSize ?? 10;

  return `
${paletteSnippet(cfg.palette)}
${categoryColorsSnippet(cfg.categoryColors)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const key = ${JSON.stringify(key)};
const allSlices = data.map(d => ({ name: d.name, v: Math.max(0, +d[key] || 0) })).filter(d => d.v > 0);

// Cap to the top ${MAX_SLICES} categories + one "Other" slice, a donut with
// hundreds of hairline slivers (and a legend running off-screen) reads as
// noise, not a chart. \`data\` is already sorted by value, so this keeps the
// biggest contributors and folds the long tail together.
let slices = allSlices;
if (allSlices.length > ${MAX_SLICES + 1}) {
  const kept = allSlices.slice(0, ${MAX_SLICES});
  const rest = allSlices.slice(${MAX_SLICES});
  const otherTotal = d3.sum(rest, d => d.v);
  slices = [...kept, { name: "Other (" + rest.length + ")", v: otherTotal, __other: true }];
}
const total = d3.sum(slices, d => d.v) || 1;

const svgWidth = Math.max(width, 220);
const svgHeight = Math.max(height, 180);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);

const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
${crossFilterEmitSnippet(cfg.rawGroupByField, cfg.widgetId, cfg.urlAction)}
const titleH = ${cfg.title?.trim() ? 22 : 0};

const showLegendFlag = slices.length > 1 && ${showLegend};
const legendW = showLegendFlag ? Math.min(150, svgWidth * 0.36) : 0;
const plotW = svgWidth - legendW;
const radius = Math.min(plotW, svgHeight - titleH) / 2 - 14;
const cx = plotW / 2, cy = titleH + (svgHeight - titleH) / 2;
const g = svg_.append("g").attr("transform", \`translate(\${cx},\${cy})\`);

const otherColor = "#64748b";
const colorFor = (d, i) => d.__other ? otherColor : categoryColor(d.name, COLORS[i % COLORS.length]);

const pie = d3.pie().value(d => d.v).sort(null).padAngle(slices.length > 20 ? 0.004 : 0.012);
const arcs = pie(slices);
const arcGen = d3.arc().innerRadius(radius * 0.58).outerRadius(radius).cornerRadius(2);
const arcHover = d3.arc().innerRadius(radius * 0.56).outerRadius(radius * 1.06).cornerRadius(2);

const paths = g.selectAll("path")
  .data(arcs)
  .join("path")
  .attr("class", "interactive-mark")
  .attr("d", arcGen)
  .attr("fill", (d, i) => colorFor(d.data, i))
  .attr("opacity", d => d.data.__other ? ${op} * 0.7 : ${op})
  .attr("stroke", "#0f1117").attr("stroke-width", 1.5);

// center total
${cfg.showCenterTotal !== false ? `
const centerLabel = g.append("text").attr("text-anchor", "middle").attr("dy", "-0.2em")
  .style("font-size", "18px").style("font-weight", "700").style("fill", "${TEXT_BRIGHT}")
  .text(fmt(total));
g.append("text").attr("text-anchor", "middle").attr("dy", "1.3em")
  .style("font-size", "${fontSize}px").style("fill", "${TEXT_DIM}").text("${key.replace(/"/g, '\\"')} total");` : ""}

${showTooltip ? `
paths
  .on("mouseover", function(event, d) {
    d3.select(this).transition().duration(120).attr("d", arcHover);
    paths.filter(function() { return this !== event.currentTarget; }).attr("opacity", 0.25);
    const pct = ((d.data.v / total) * 100).toFixed(1);
    const suffix = d.data.__other ? "<br/><span style=\\"color:${TEXT_DIM}\\">smallest categories, grouped</span>" : "";
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${d.data.name}</div><span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(d.data.v)}</span> <span style="color:${TEXT_DIM}">(\${pct}%)</span>\${suffix}\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function(event, d) {
    if (selectedName !== d.data.name) d3.select(this).transition().duration(120).attr("d", arcGen);
    paths.attr("opacity", d2 => !selectedName || d2.data.name === selectedName ? (d2.data.__other ? ${op} * 0.7 : ${op}) : 0.25);
    hideTip();
  });` : ""}

let selectedName = null;
paths.on("click", function(event, d) {
  event.stopPropagation();
  if (selectedName === d.data.name) {
    selectedName = null;
    paths.transition().duration(120).attr("d", arcGen);
    paths.attr("opacity", d2 => d2.data.__other ? ${op} * 0.7 : ${op});
  } else {
    selectedName = d.data.name;
    paths.transition().duration(120).attr("d", dd => dd.data.name === selectedName ? arcHover : arcGen);
    paths.attr("opacity", dd => dd.data.name === selectedName ? 1 : 0.25);
  }
  if (!d.data.__other) __dlwayEmit("cross-filter", d.data.name);
});
paths.on("contextmenu", function(event, d) {
  event.preventDefault();
  event.stopPropagation();
  if (!d.data.__other) __dlwayEmit("drillthrough", d.data.name);
});
svg_.on("click.deselect", () => {
  selectedName = null;
  paths.transition().duration(120).attr("d", arcGen);
  paths.attr("opacity", d => d.data.__other ? ${op} * 0.7 : ${op});
});

${showLabels ? `
g.selectAll(".pct-label").data(arcs.filter(d => (d.data.v/total) > 0.04)).join("text")
  .attr("class", "pct-label")
  .attr("transform", d => \`translate(\${arcGen.centroid(d)})\`)
  .attr("text-anchor", "middle").attr("dy", "0.32em")
  .style("font-size", "9px").style("fill", "#0f1117").style("font-weight", "600")
  .text(d => ((d.data.v / total) * 100).toFixed(0) + "%");` : ""}

// HTML legend (scrollable, an SVG text list runs off-canvas past a
// handful of entries, which is exactly what made this unreadable before).
let legendRoot = document.getElementById("donut-legend");
if (!legendRoot) {
  legendRoot = document.createElement("div");
  legendRoot.id = "donut-legend";
  const chartInner = document.getElementById("chart-inner");
  chartInner.style.position = "relative";
  chartInner.appendChild(legendRoot);
}
legendRoot.innerHTML = "";
if (showLegendFlag) {
  legendRoot.style.cssText = \`position:absolute; right:6px; top:\${titleH + 4}px; bottom:4px; width:\${legendW - 12}px; overflow-y:auto; font-family:ui-sans-serif,system-ui,sans-serif;\`;
  slices.forEach((s, i) => {
    const row = document.createElement("div");
    row.style.cssText = \`display:flex; align-items:center; gap:6px; padding:2.5px 2px; cursor:pointer; font-size:${fontSize}px; color:${TEXT_DIM}; border-radius:3px;\`;
    row.addEventListener("mouseover", (event) => {
      row.style.background = "rgba(148,163,184,0.1)";
      const idx = arcs.findIndex(a => a.data.name === s.name);
      paths.nodes()[idx]?.dispatchEvent(new MouseEvent("mouseover", { clientX: event.clientX, clientY: event.clientY }));
    });
    row.addEventListener("mouseout", () => { row.style.background = "transparent"; paths.dispatch("mouseout"); });
    row.addEventListener("click", (event) => {
      event.stopPropagation();
      const idx = arcs.findIndex(a => a.data.name === s.name);
      paths.nodes()[idx]?.dispatchEvent(new Event("click"));
    });
    const swatch = document.createElement("span");
    swatch.style.cssText = "width:9px; height:9px; border-radius:2px; flex-shrink:0;";
    swatch.style.background = colorFor(s, i);
    const label = document.createElement("span");
    label.style.cssText = "overflow:hidden; text-overflow:ellipsis; white-space:nowrap;";
    label.textContent = s.name;
    row.appendChild(swatch);
    row.appendChild(label);
    legendRoot.appendChild(row);
  });
} else {
  legendRoot.style.display = "none";
}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "donut-chart.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = slices.map(d => \`\${d.name},\${d.v}\`);
    navigator.clipboard.writeText(["name," + key, ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Donut chart of ${key} across \${slices.length} categories, total \${total}\`);
`.trim();
}
