import { paletteSnippet, fmtSnippet, tooltipDiv, TEXT_DIM, TEXT_BRIGHT, GRID_DASH, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { DualLineChartConfig } from "./types";

export function buildDualLineCode(data: ChartDataRow[], cfg: DualLineChartConfig): string {
  const keyA = cfg.measureKeys[0];
  const keyB = cfg.measureKeys[1] ?? cfg.measureKeys[0];
  if (!keyA) return `// Dual line needs at least one measure`;

  data = applySortOrder(data, [keyA, keyB], cfg.sortOrder, cfg.customSortValues);

  const op = (cfg.opacity ?? 90) / 100;
  const showTooltip = cfg.showTooltip ?? true;
  const showLegend = cfg.showLegend ?? true;
  const smoothing = cfg.smoothing ?? 0.5;
  const fontSize = cfg.fontSize ?? 10;
  const title = cfg.title?.trim();
  const xAxisTitle = cfg.xAxisTitle?.trim();
  const yAxisTitle = cfg.yAxisTitle?.trim();
  const titleColor = cfg.titleColor?.trim() || TEXT_BRIGHT;
  const axisLabelColor = cfg.axisLabelColor?.trim() || TEXT_DIM;

  const maxLabelLen = Math.max(...data.map((d) => String(d.name ?? "").length), 4);
  const willRotate = data.length > 8;
  const bottomMargin = (willRotate ? Math.min(20 + maxLabelLen * 5, 110) : 48) + (xAxisTitle ? 16 : 0);

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const data = ${JSON.stringify(data)};
const keyA = ${JSON.stringify(keyA)};
const keyB = ${JSON.stringify(keyB)};
const sameKey = keyA === keyB;

const marginTop = ${title ? 28 + 20 : 28};
const marginRight = 58;
const marginBottom = ${bottomMargin};
const marginLeft = ${58 + (yAxisTitle ? 14 : 0)};

const minWidth = data.length * 42 + marginLeft + marginRight;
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

const x = d3.scalePoint().domain(data.map(d => d.name)).range([0, w]).padding(0.4);

const valsA = data.map(d => +d[keyA] || 0);
const valsB = data.map(d => +d[keyB] || 0);
const padA = (d3.max(valsA) - d3.min(valsA)) * 0.15 || 1;
const padB = (d3.max(valsB) - d3.min(valsB)) * 0.15 || 1;
const yA = d3.scaleLinear().domain([Math.min(0, d3.min(valsA) - padA), d3.max(valsA) + padA]).nice().range([h, 0]);
const yB = d3.scaleLinear().domain([Math.min(0, d3.min(valsB) - padB), d3.max(valsB) + padB]).nice().range([h, 0]);

g.append("g").attr("class", "grid")
  .call(d3.axisLeft(yA).ticks(5).tickSize(-w).tickFormat(() => ""))
  .call(a => { a.select(".domain").remove(); a.selectAll("line").style("stroke", "${GRID_DASH}").style("stroke-dasharray", "3,3"); });

const xAxisG = g.append("g").attr("transform", \`translate(0,\${h})\`).call(d3.axisBottom(x).tickSize(0));
xAxisG.select(".domain").remove();
xAxisG.selectAll("text").style("font-size", "${fontSize}px").style("fill", "${axisLabelColor}").attr("dy", "1.2em");
if (data.length > 8) xAxisG.selectAll("text").attr("transform", "rotate(-35)").attr("text-anchor", "end").attr("dx", "-0.5em").attr("dy", "0.5em");

const yAxisGA = g.append("g").call(d3.axisLeft(yA).ticks(5).tickFormat(fmt));
yAxisGA.select(".domain").remove();
yAxisGA.selectAll("text").style("font-size", "${fontSize}px").style("fill", COLORS[0]);

const yAxisGB = g.append("g").attr("transform", \`translate(\${w},0)\`).call(d3.axisRight(yB).ticks(5).tickFormat(fmt));
yAxisGB.select(".domain").remove();
yAxisGB.selectAll("text").style("font-size", "${fontSize}px").style("fill", COLORS[1 % COLORS.length]);

${xAxisTitle ? `
g.append("text").attr("x", w / 2).attr("y", h + marginBottom - 6).attr("text-anchor", "middle")
  .style("font-size", "${fontSize}px").style("fill", "${axisLabelColor}").text(${JSON.stringify(xAxisTitle)});` : ""}
${yAxisTitle ? `
g.append("text").attr("transform", "rotate(-90)").attr("x", -h / 2).attr("y", -marginLeft + 12).attr("text-anchor", "middle")
  .style("font-size", "${fontSize}px").style("fill", "${axisLabelColor}").text(${JSON.stringify(yAxisTitle)});` : ""}

svg_.append("defs").append("clipPath").attr("id", "plot-clip").append("rect").attr("width", w).attr("height", h + 2).attr("y", -1);
const seriesG = g.append("g").attr("clip-path", "url(#plot-clip)");

const lineA = d3.line().x(d => x(d.name)).y(d => yA(d.v)).curve(d3.curveCatmullRom.alpha(${smoothing}));
const lineB = d3.line().x(d => x(d.name)).y(d => yB(d.v)).curve(d3.curveCatmullRom.alpha(${smoothing}));

const ptsA = data.map(d => ({ name: d.name, v: +d[keyA] || 0 }));
const ptsB = data.map(d => ({ name: d.name, v: +d[keyB] || 0 }));

seriesG.append("path").datum(ptsA).attr("fill", "none").attr("stroke", COLORS[0]).attr("stroke-width", 2.2)
  .attr("opacity", ${op}).attr("d", lineA);
if (!sameKey) {
  seriesG.append("path").datum(ptsB).attr("fill", "none").attr("stroke", COLORS[1 % COLORS.length]).attr("stroke-width", 2.2)
    .attr("stroke-dasharray", "5,3").attr("opacity", ${op}).attr("d", lineB);
}

const dotsA = seriesG.selectAll(".dotA").data(ptsA).join("circle")
  .attr("class", "interactive-mark").attr("cx", d => x(d.name)).attr("cy", d => yA(d.v)).attr("r", 3.5)
  .attr("fill", COLORS[0]).attr("stroke", "#0f1117").attr("stroke-width", 1.5).attr("opacity", ${op});
const dotsB = sameKey ? d3.selectAll([]) : seriesG.selectAll(".dotB").data(ptsB).join("circle")
  .attr("class", "interactive-mark").attr("cx", d => x(d.name)).attr("cy", d => yB(d.v)).attr("r", 3.5)
  .attr("fill", COLORS[1 % COLORS.length]).attr("stroke", "#0f1117").attr("stroke-width", 1.5).attr("opacity", ${op});

${showTooltip ? `
function showRowTip(event, name) {
  const rowA = ptsA.find(p => p.name === name);
  const rowB = ptsB.find(p => p.name === name);
  const html = \`<div style="font-weight:600;margin-bottom:6px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${name}</div>\` +
    \`<span style="color:\${COLORS[0]}">●</span> <span style="color:${TEXT_DIM}">\${keyA}</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(rowA.v)}</span>\` +
    (sameKey ? "" : \`<br/><span style="color:\${COLORS[1 % COLORS.length]}">●</span> <span style="color:${TEXT_DIM}">\${keyB}</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(rowB.v)}</span>\`);
  showTip(html, event);
}
[dotsA, dotsB].forEach(sel => sel
  .on("mouseover", function(event, d) {
    d3.select(this).raise().attr("r", 6);
    showRowTip(event, d.name);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() { d3.select(this).attr("r", 3.5); hideTip(); }));` : ""}

// crosshair
const crossV = g.append("line").attr("y1", 0).attr("y2", h)
  .style("stroke", "${GRID_DASH}").style("stroke-dasharray", "4,3").style("opacity", 0).style("pointer-events", "none");
g.append("rect").attr("width", w).attr("height", h).attr("fill", "none").style("pointer-events", "all")
  .on("mousemove", function(event) {
    const [mx] = d3.pointer(event);
    const xVals = data.map(d => x(d.name));
    const closest = xVals.reduce((a, b) => Math.abs(b - mx) < Math.abs(a - mx) ? b : a);
    crossV.attr("x1", closest).attr("x2", closest).style("opacity", 1);
  })
  .on("mouseleave", () => { crossV.style("opacity", 0); hideTip(); });

// legend
if (${showLegend}) {
  const leg = svg_.append("g").attr("transform", \`translate(\${marginLeft}, 10)\`);
  leg.append("line").attr("x1", 0).attr("y1", 5).attr("x2", 16).attr("y2", 5).attr("stroke", COLORS[0]).attr("stroke-width", 2);
  leg.append("text").attr("x", 20).attr("y", 9).style("font-size", "${fontSize}px").style("fill", "${TEXT_DIM}").text(keyA + " (left axis)");
  if (!sameKey) {
    const leg2 = leg.append("g").attr("transform", \`translate(\${(keyA.length + 14) * 6}, 0)\`);
    leg2.append("line").attr("x1", 0).attr("y1", 5).attr("x2", 16).attr("y2", 5).attr("stroke", COLORS[1 % COLORS.length]).attr("stroke-width", 2).attr("stroke-dasharray", "5,3");
    leg2.append("text").attr("x", 20).attr("y", 9).style("font-size", "${fontSize}px").style("fill", "${TEXT_DIM}").text(keyB + " (right axis)");
  }
}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "dual-line.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = data.map(d => \`\${d.name},\${d[keyA] ?? ''},\${d[keyB] ?? ''}\`);
    navigator.clipboard.writeText(["name," + keyA + "," + keyB, ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Dual axis line chart comparing \${keyA} and \${keyB}\`);
`.trim();
}
