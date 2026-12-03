import { paletteSnippet, fmtSnippet, tooltipDiv, titleSnippet, crossFilterEmitSnippet, TEXT_BRIGHT, TEXT_DIM, BORDER } from "../shared/theme";
import { geoTopologySnippet } from "../shared/geo";
import type { ChartDataRow } from "../types";
import type { ChoroplethChartConfig } from "./types";

// Region matching is by name (case-insensitive, trimmed) against the bundled topology's
// properties.name — world-atlas countries use common English names (e.g. "United States of
// America"), us-atlas states use full state names (e.g. "California"); a dimension field with
// those exact values (or close enough after normalization) will match.
export function buildChoroplethCode(data: ChartDataRow[], cfg: ChoroplethChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return `// Choropleth needs at least one measure`;

  const scope = cfg.geoScope ?? "world";
  const showTooltip = cfg.showTooltip ?? true;
  const op = (cfg.opacity ?? 90) / 100;

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}
${geoTopologySnippet(scope)}

const data = ${JSON.stringify(data)};
const key = ${JSON.stringify(key)};
const normalize = s => String(s ?? "").trim().toLowerCase();
const valueByName = new Map(data.map(d => [normalize(d.name), +d[key] || 0]));

const svgWidth = Math.max(width, 280);
const svgHeight = Math.max(height, 200);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
${crossFilterEmitSnippet(cfg.rawGroupByField, cfg.widgetId, cfg.urlAction)}
const titleH = ${cfg.title?.trim() ? 22 : 0};
const g = svg_.append("g").attr("transform", \`translate(0,\${titleH})\`);
const plotH = svgHeight - titleH;

const geoCollection = { type: "FeatureCollection", features: geoFeatures };
const projection = ${scope === "us-states" ? "d3.geoAlbersUsa()" : "d3.geoMercator()"}.fitSize([svgWidth, plotH], geoCollection);
const path = d3.geoPath(projection);

const matchedVals = Array.from(valueByName.values());
const vExtent = d3.extent(matchedVals);
const gradient = d3.interpolateRgbBasis(COLORS);
const colorFor = v => {
  const [lo, hi] = vExtent;
  const t = hi > lo ? (v - lo) / (hi - lo) : 0.5;
  return gradient(t);
};

const regions = g.selectAll(".region").data(geoFeatures).join("path")
  .attr("class", "region interactive-mark")
  .attr("d", path)
  .attr("fill", d => {
    const v = valueByName.get(normalize(d.properties && d.properties.name));
    return v === undefined ? "${TEXT_DIM}" : colorFor(v);
  })
  .attr("fill-opacity", d => valueByName.has(normalize(d.properties && d.properties.name)) ? ${op} : 0.12)
  .attr("stroke", "#0f1117").attr("stroke-width", 0.5)
  .style("cursor", "pointer");

${showTooltip ? `
regions
  .on("mouseover", function(event, d) {
    const name = d.properties && d.properties.name;
    const v = valueByName.get(normalize(name));
    d3.select(this).attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 1.5);
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${name}</div>\${v === undefined ? '<span style="color:${TEXT_DIM}">No data</span>' : '<span style="color:${TEXT_DIM}">' + key + '</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">' + fmt(v) + '</span>'}\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    regions.attr("stroke", "#0f1117").attr("stroke-width", 0.5);
    hideTip();
  });` : ""}

regions.on("click", function(event, d) {
  event.stopPropagation();
  const name = d.properties && d.properties.name;
  if (valueByName.has(normalize(name))) __dlwayEmit("cross-filter", name);
});

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "choropleth.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = data.map(d => \`\${d.name},\${d[key] ?? ''}\`);
    navigator.clipboard.writeText(["name," + key, ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Choropleth of ${key} across \${valueByName.size} matched regions\`);
`.trim();
}
