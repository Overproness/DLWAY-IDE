// _stubs.ts – placeholder generators for charts not yet refactored
import type { ChartGenerator } from "./types";

const stub = (name: string): ChartGenerator => () =>
  `// ${name}, coming soon
const g = d3.select(svg);
g.append("rect").attr("width", width).attr("height", height).attr("fill", "#1e293b").attr("rx", 8);
g.append("text").attr("x", width/2).attr("y", height/2 - 10).attr("text-anchor", "middle")
  .style("fill", "#94a3b8").style("font-size", "16px").text("${name}");
g.append("text").attr("x", width/2).attr("y", height/2 + 16).attr("text-anchor", "middle")
  .style("fill", "#64748b").style("font-size", "12px").text("Coming soon");
`;

// True geographic renders (region fills, tile-based density) need bundled
// boundary/topology data (e.g. a world TopoJSON atlas) that this app doesn't
// ship. Rather than fake a map, these are honest placeholders — use
// "Symbol Map" for coordinate-based points, which works without basemap data.
const geoStub = (name: string): ChartGenerator => () =>
  `// ${name}, requires geographic boundary data
const g = d3.select(svg);
g.append("rect").attr("width", width).attr("height", height).attr("fill", "#1e293b").attr("rx", 8);
g.append("text").attr("x", width/2).attr("y", height/2 - 14).attr("text-anchor", "middle")
  .style("fill", "#94a3b8").style("font-size", "15px").text("${name}");
g.append("text").attr("x", width/2).attr("y", height/2 + 10).attr("text-anchor", "middle")
  .style("fill", "#64748b").style("font-size", "11px").text("Needs bundled map boundary data (not yet included)");
g.append("text").attr("x", width/2).attr("y", height/2 + 28).attr("text-anchor", "middle")
  .style("fill", "#64748b").style("font-size", "11px").text("Try Symbol Map for coordinate-based points instead");
`;

// Everything below is either not reachable from CHART_REGISTRY (kept only so
// older references don't break) or a true geographic chart that needs
// boundary/topology data this app doesn't bundle (see geoStub above).
export const circleView          = stub("Circle View");
export const sideBySideCircle    = stub("Side‑by‑Side Circle");

export const choropleth          = geoStub("Choropleth Map");
export const densityMap          = geoStub("Density Map");
export const polygonMap          = geoStub("Polygon Map");

export const shapeMap            = stub("Shape Map");
export const keyInfluencers      = stub("Key Influencers");
export const qaVisual            = stub("Q&A Visual");
export const smartNarrative      = stub("Smart Narrative");