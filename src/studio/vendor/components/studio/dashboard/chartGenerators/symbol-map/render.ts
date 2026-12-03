import { paletteSnippet, fmtSnippet, tooltipDiv, TEXT_DIM, TEXT_BRIGHT, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import { geoTopologySnippet } from "../shared/geo";
import type { ChartDataRow } from "../types";
import type { SymbolMapChartConfig } from "./types";

// Optionally draws a basemap outline (world countries or US states, from the same bundled
// topology choropleth uses) behind the plotted points — off by default (cfg.geoScope unset),
// since the lon/lat measures driving this chart aren't guaranteed to actually BE real-world
// coordinates. When enabled, the basemap is projected through the SAME linear x/y scales the
// points already use (via d3.geoTransform) rather than a separate geographic projection, so it
// always lines up with wherever the data's own coordinate range happens to sit — including
// data confined to one country/region, where a standard-fit projection would zoom out too far.
export function buildSymbolMapCode(data: ChartDataRow[], cfg: SymbolMapChartConfig): string {
  const keyLon = cfg.measureKeys[0];
  if (!keyLon) return `// Symbol map needs at least one measure (longitude)`;

  data = applySortOrder(data, keyLon, cfg.sortOrder, cfg.customSortValues);

  const keyLat = cfg.measureKeys[1] ?? null;
  // Size shelf (cfg.sizeKey) is the primary source, matching every other
  // bubble-encoded chart (scatter, packed-bubble); measureKeys[2] is a
  // fallback for widgets built before the dedicated Size well existed.
  const keySize = cfg.sizeKey ?? cfg.measureKeys[2] ?? null;

  const op = (cfg.opacity ?? 90) / 100;
  const showLabels = cfg.showLabels ?? false;
  const showTooltip = cfg.showTooltip ?? true;
  const geoScope = cfg.geoScope ?? null;

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}
${geoScope ? geoTopologySnippet(geoScope) : ""}

const data = ${JSON.stringify(data)};
const keyLon = ${JSON.stringify(keyLon)};
const keyLat = ${JSON.stringify(keyLat)};
const keySize = ${JSON.stringify(keySize)};

const points = data.map((d, i) => ({
  name: d.name,
  lon: +d[keyLon] || 0,
  lat: keyLat ? (+d[keyLat] || 0) : 0,
  size: keySize ? Math.max(0, +d[keySize] || 0) : null,
}));

const marginTop = 24, marginRight = 16, marginBottom = 16, marginLeft = 16;
const svgWidth = Math.max(width, 280);
const svgHeight = Math.max(height, 180);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const w = svgWidth - marginLeft - marginRight;
const h = svgHeight - marginTop - marginBottom;

const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
svg_.append("text").attr("x", svgWidth / 2).attr("y", 14).attr("text-anchor", "middle")
  .style("font-size", "9px").style("fill", "${TEXT_DIM}")
  .text(${JSON.stringify(cfg.title?.trim() || (geoScope ? "Symbol map" : "Symbol map (coordinate plot. No basemap)"))});

const g = svg_.append("g").attr("transform", \`translate(\${marginLeft},\${marginTop})\`);

const lonExtent = d3.extent(points, d => d.lon);
const latExtent = d3.extent(points, d => d.lat);
const lonPad = (lonExtent[1] - lonExtent[0]) * 0.1 || 1;
const latPad = (latExtent[1] - latExtent[0]) * 0.1 || 1;
const x = d3.scaleLinear().domain([lonExtent[0] - lonPad, lonExtent[1] + lonPad]).range([0, w]);
const y = d3.scaleLinear().domain([latExtent[0] - latPad, latExtent[1] + latPad]).range([h, 0]);

${geoScope ? `
// Basemap outline, drawn through the SAME x/y scales the points use (not a separate
// geographic projection) so it always aligns with wherever this data's own lon/lat range is.
const basemapProjection = d3.geoTransform({ point(lon, lat) { this.stream.point(x(lon), y(lat)); } });
const basemapPath = d3.geoPath(basemapProjection);
g.selectAll(".basemap-region").data(geoFeatures).join("path")
  .attr("class", "basemap-region")
  .attr("d", basemapPath)
  .attr("fill", "rgba(148,163,184,0.06)")
  .attr("stroke", "rgba(148,163,184,0.3)")
  .attr("stroke-width", 0.6);` : ""}

g.append("rect").attr("width", w).attr("height", h).attr("fill", "none").attr("stroke", "rgba(148,163,184,0.25)");
g.append("g").attr("class", "graticule")
  .call(d3.axisBottom(x).ticks(6).tickSize(h).tickFormat(() => ""))
  .attr("transform", \`translate(0,0)\`)
  .call(a => { a.select(".domain").remove(); a.selectAll("line").style("stroke", "rgba(148,163,184,0.1)"); });
g.append("g").attr("class", "graticule")
  .call(d3.axisLeft(y).ticks(6).tickSize(-w).tickFormat(() => ""))
  .call(a => { a.select(".domain").remove(); a.selectAll("line").style("stroke", "rgba(148,163,184,0.1)"); });

const xAxisG = g.append("g").attr("transform", \`translate(0,\${h})\`).call(d3.axisBottom(x).ticks(5).tickFormat(fmt));
xAxisG.select(".domain").remove();
xAxisG.selectAll("text").style("font-size", "9px").style("fill", "${TEXT_DIM}");
const yAxisG = g.append("g").call(d3.axisLeft(y).ticks(5).tickFormat(fmt));
yAxisG.select(".domain").remove();
yAxisG.selectAll("text").style("font-size", "9px").style("fill", "${TEXT_DIM}");

const rScale = keySize
  ? d3.scaleSqrt().domain([0, d3.max(points, d => d.size) || 1]).range([4, Math.min(w, h) * 0.08 + 6])
  : () => 5;

const dots = g.selectAll(".dot")
  .data(points)
  .join("circle")
  .attr("class", "interactive-mark")
  .attr("cx", d => x(d.lon)).attr("cy", d => y(d.lat))
  .attr("r", d => rScale(d.size ?? 0))
  .attr("fill", (d, i) => COLORS[i % COLORS.length])
  .attr("fill-opacity", ${op})
  .attr("stroke", "#0f1117").attr("stroke-width", 1);

${showTooltip ? `
dots
  .on("mouseover", function(event, d) {
    d3.select(this).raise().attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 2);
    dots.filter(function() { return this !== event.currentTarget; }).attr("fill-opacity", 0.2);
    const sizeLine = keySize ? \`<br/>\${keySize}: \${fmt(d.size)}\` : "";
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${d.name}</div>\${keyLon}: \${fmt(d.lon)}\${keyLat ? '<br/>' + keyLat + ': ' + fmt(d.lat) : ''}\${sizeLine}\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    dots.attr("stroke", "#0f1117").attr("stroke-width", 1).attr("fill-opacity", ${op});
    hideTip();
  });` : ""}

${showLabels ? `
g.selectAll(".dot-label").data(points).join("text")
  .attr("class", "dot-label")
  .attr("x", d => x(d.lon) + rScale(d.size ?? 0) + 4).attr("y", d => y(d.lat) + 3)
  .style("font-size", "8px").style("fill", "${TEXT_DIM}")
  .text(d => d.name);` : ""}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "symbol-map.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = points.map(d => \`\${d.name},\${d.lon},\${d.lat}\`);
    navigator.clipboard.writeText(["name," + keyLon + "," + (keyLat ?? "lat"), ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Symbol map with \${points.length} points${geoScope ? " and a basemap outline" : ""}\`);
`.trim();
}
