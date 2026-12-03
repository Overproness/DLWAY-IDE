import { paletteSnippet, fmtSnippet, tooltipDiv, TEXT_DIM, TEXT_BRIGHT, GRID_DASH, BORDER } from "../shared/theme";
import { bandPaddingFromBarSize } from "../shared/cartesian";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { ComboChartConfig } from "./types";

export function buildComboCode(data: ChartDataRow[], cfg: ComboChartConfig): string {
  const keyBar = cfg.measureKeys[0];
  const keyLine = cfg.measureKeys[1] ?? cfg.measureKeys[0];
  if (!keyBar) return `// Combo chart needs at least one measure`;

  data = applySortOrder(data, [keyBar, keyLine], cfg.sortOrder, cfg.customSortValues);

  const op = (cfg.opacity ?? 90) / 100;
  const showTooltip = cfg.showTooltip ?? true;
  const showLabels = cfg.showLabels ?? false;
  const showLegend = cfg.showLegend ?? true;
  const padding = bandPaddingFromBarSize(cfg.barSize);
  const smoothing = cfg.smoothing ?? 0.5;
  const fontSize = cfg.fontSize ?? 10;
  const labelFontSize = Math.max(8, fontSize - 1);
  const title = cfg.title?.trim();
  const xAxisTitle = cfg.xAxisTitle?.trim();
  const yAxisTitle = cfg.yAxisTitle?.trim();
  const titleColor = cfg.titleColor?.trim() || TEXT_BRIGHT;
  const axisLabelColor = cfg.axisLabelColor?.trim() || TEXT_DIM;

  const maxLabelLen = Math.max(...data.map((d) => String(d.name ?? "").length), 4);
  const bottomMargin = (data.length > 8 ? Math.min(20 + maxLabelLen * 5, 110) : 48) + (xAxisTitle ? 16 : 0);

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const keyBar = ${JSON.stringify(keyBar)};
const keyLine = ${JSON.stringify(keyLine)};
const sameKey = keyBar === keyLine;

const marginTop = ${title ? 28 + 20 : 28}, marginRight = sameKey ? 20 : 58, marginBottom = ${bottomMargin}, marginLeft = ${58 + (yAxisTitle ? 14 : 0)};
const minWidth = data.length * 46 + marginLeft + marginRight;
const svgWidth = Math.max(width, minWidth);
const svgHeight = height;
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const w = svgWidth - marginLeft - marginRight;
const h = svgHeight - marginTop - marginBottom;

const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
const g = svg_.append("g").attr("transform", \`translate(\${marginLeft},\${marginTop})\`);

${title ? `
svg_.append("text").attr("x", svgWidth / 2).attr("y", 16).attr("text-anchor", "middle")
  .style("font-size", "${fontSize + 2}px").style("font-weight", "600").style("fill", "${titleColor}")
  .text(${JSON.stringify(title)});` : ""}

const catScale = d3.scaleBand().domain(data.map(d => d.name)).range([0, w]).padding(${padding});
const barVals = data.map(d => +d[keyBar] || 0);
const lineVals = data.map(d => +d[keyLine] || 0);
const yBar = d3.scaleLinear().domain([Math.min(0, d3.min(barVals)), d3.max(barVals) * 1.15 || 1]).nice().range([h, 0]);
const yLine = sameKey ? yBar : d3.scaleLinear().domain([Math.min(0, d3.min(lineVals)), d3.max(lineVals) * 1.15 || 1]).nice().range([h, 0]);

g.append("g").attr("class", "grid")
  .call(d3.axisLeft(yBar).ticks(5).tickSize(-w).tickFormat(() => ""))
  .call(a => { a.select(".domain").remove(); a.selectAll("line").style("stroke", "${GRID_DASH}").style("stroke-dasharray", "3,3"); });

const xAxisG = g.append("g").attr("transform", \`translate(0,\${h})\`).call(d3.axisBottom(catScale).tickSize(0));
xAxisG.select(".domain").remove();
xAxisG.selectAll("text").style("font-size", "${fontSize}px").style("fill", "${axisLabelColor}").attr("dy", "1.2em");
if (data.length > 8) xAxisG.selectAll("text").attr("transform", "rotate(-35)").attr("text-anchor", "end").attr("dx", "-0.5em").attr("dy", "0.5em");

const yAxisG = g.append("g").call(d3.axisLeft(yBar).ticks(5).tickFormat(fmt));
yAxisG.select(".domain").remove();
yAxisG.selectAll("text").style("font-size", "${fontSize}px").style("fill", "${axisLabelColor}");
if (!sameKey) {
  const yAxisG2 = g.append("g").attr("transform", \`translate(\${w},0)\`).call(d3.axisRight(yLine).ticks(5).tickFormat(fmt));
  yAxisG2.select(".domain").remove();
  yAxisG2.selectAll("text").style("font-size", "${fontSize}px").style("fill", COLORS[1 % COLORS.length]);
}

${xAxisTitle ? `
g.append("text").attr("x", w / 2).attr("y", h + marginBottom - 6).attr("text-anchor", "middle")
  .style("font-size", "${fontSize}px").style("fill", "${axisLabelColor}").text(${JSON.stringify(xAxisTitle)});` : ""}
${yAxisTitle ? `
g.append("text").attr("transform", "rotate(-90)").attr("x", -h / 2).attr("y", -marginLeft + 12).attr("text-anchor", "middle")
  .style("font-size", "${fontSize}px").style("fill", "${axisLabelColor}").text(${JSON.stringify(yAxisTitle)});` : ""}

svg_.append("defs").append("clipPath").attr("id", "plot-clip").append("rect").attr("width", w).attr("height", h + 2).attr("y", -1);
const seriesG = g.append("g").attr("clip-path", "url(#plot-clip)");

const zeroY = yBar(0);
const barsData = data.map(d => ({ name: d.name, v: +d[keyBar] || 0 }));
const bars = seriesG.selectAll(".bar").data(barsData).join("rect")
  .attr("class", "bar interactive-mark")
  .attr("x", d => catScale(d.name)).attr("width", catScale.bandwidth())
  .attr("y", d => Math.min(yBar(d.v), zeroY)).attr("height", d => Math.max(1, Math.abs(yBar(d.v) - zeroY)))
  .attr("rx", 3).attr("fill", COLORS[0]).attr("opacity", ${op});

const lineGen = d3.line().x(d => catScale(d.name) + catScale.bandwidth() / 2).y(d => yLine(d.v)).curve(d3.curveCatmullRom.alpha(${smoothing}));
const linePts = data.map(d => ({ name: d.name, v: +d[keyLine] || 0 }));
seriesG.append("path").datum(linePts).attr("fill", "none").attr("stroke", COLORS[1 % COLORS.length])
  .attr("stroke-width", 2.5).attr("d", lineGen);
const dots = seriesG.selectAll(".dot").data(linePts).join("circle")
  .attr("class", "interactive-mark").attr("cx", d => catScale(d.name) + catScale.bandwidth() / 2).attr("cy", d => yLine(d.v))
  .attr("r", 4).attr("fill", COLORS[1 % COLORS.length]).attr("stroke", "#0f1117").attr("stroke-width", 1.5);

${showTooltip ? `
function showComboTip(event, name) {
  const b = barsData.find(p => p.name === name), l = linePts.find(p => p.name === name);
  showTip(\`<div style="font-weight:600;margin-bottom:6px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${name}</div>\` +
    \`<span style="color:\${COLORS[0]}">■</span> \${keyBar}: <span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(b.v)}</span><br/>\` +
    \`<span style="color:\${COLORS[1 % COLORS.length]}">●</span> \${keyLine}: <span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(l.v)}</span>\`, event);
}
bars.on("mouseover", function(event, d) { d3.select(this).attr("opacity", 1); showComboTip(event, d.name); })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() { bars.attr("opacity", ${op}); hideTip(); });
dots.on("mouseover", function(event, d) { d3.select(this).attr("r", 6); showComboTip(event, d.name); })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() { dots.attr("r", 4); hideTip(); });` : ""}

${showLabels ? `
seriesG.selectAll(".bar-label").data(barsData).join("text").attr("class", "bar-label")
  .attr("x", d => catScale(d.name) + catScale.bandwidth() / 2).attr("y", d => Math.min(yBar(d.v), zeroY) - 6)
  .attr("text-anchor", "middle").style("font-size", "${labelFontSize}px").style("fill", "${TEXT_DIM}").text(d => fmt(d.v));` : ""}

${showLegend ? `
const leg = svg_.append("g").attr("transform", \`translate(\${marginLeft}, 10)\`);
leg.append("rect").attr("width", 10).attr("height", 10).attr("y", -8).attr("rx", 2).attr("fill", COLORS[0]);
leg.append("text").attr("x", 15).attr("y", 1).style("font-size", "${fontSize}px").style("fill", "${TEXT_DIM}").text(keyBar);
const leg2 = leg.append("g").attr("transform", \`translate(\${(keyBar.length + 4) * 6.5}, 0)\`);
leg2.append("line").attr("x1", 0).attr("y1", -3).attr("x2", 14).attr("y2", -3).attr("stroke", COLORS[1 % COLORS.length]).attr("stroke-width", 2.5);
leg2.append("text").attr("x", 18).attr("y", 1).style("font-size", "${fontSize}px").style("fill", "${TEXT_DIM}").text(keyLine);` : ""}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "combo-chart.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = data.map(d => \`\${d.name},\${d[keyBar] ?? ''},\${d[keyLine] ?? ''}\`);
    navigator.clipboard.writeText(["name," + keyBar + "," + keyLine, ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Combo chart: \${keyBar} columns with \${keyLine} line overlay\`);
`.trim();
}
