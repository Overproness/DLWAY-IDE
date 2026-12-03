import { paletteSnippet, fmtSnippet, rowLabelSnippet, crossFilterEmitSnippet, TEXT_DIM, TEXT_BRIGHT, PANEL_BG, BORDER } from "../shared/theme";
import { htmlRootSnippet } from "../shared/html";
import type { ChartDataRow } from "../types";
import type { AzureMapsChartConfig } from "./types";
import { runtimeAssetUrl } from "@/lib/ai/runtime-assets";

/** The country outline drawn under the points by default: world-atlas's 1:110m countries, which this site serves itself when it has its
 *  own copies (lib/net/ownCopies.ts). The chart frame is an opaque origin, so the address is absolute. */
export const WORLD_OUTLINE_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json";
function worldOutlineAddress(): string {
  const address = runtimeAssetUrl(WORLD_OUTLINE_URL);
  return address.startsWith("/") && typeof window !== "undefined" ? `${window.location.origin}${address}` : address;
}

// Power BI's Azure Map visual, reimplemented on Leaflet + OSM/CARTO tiles instead of an Azure
// Maps subscription (no key wiring possible from a client-only app) — a REAL pannable/zoomable
// tile basemap, unlike choropleth/symbol-map's static bundled-topology SVG (see DASHBOARD.md §16).
// Leaflet + leaflet.heat are loaded from CDN by ChartArea.buildD3Iframe only when this chart type
// is active (see needsLeaflet there) — every other chart type's iframe is unaffected.
export function buildAzureMapsCode(data: ChartDataRow[], cfg: AzureMapsChartConfig): string {
  const keyLon = cfg.measureKeys[0];
  if (!keyLon) return `// Azure Map needs at least one measure (Longitude)`;
  const keyLat = cfg.measureKeys[1] ?? null;
  const keySize = cfg.sizeKey ?? null;
  const keyColor = cfg.colorKey ?? null;
  const tooltipKeys = cfg.tooltipKeys ?? [];
  const layer = cfg.azureMapLayer === "heatmap" ? "heatmap" : "bubble";
  const op = (cfg.opacity ?? 90) / 100;
  const showTooltip = cfg.showTooltip ?? true;
  const showLegend = cfg.showLegend ?? true;
  // Only a dimension-valued Legend field makes sense to cross-filter by (matches scatter's
  // colorIsDimension convention) — a measure there would just skew marker color, not a category.
  const colorIsDimension = !!keyColor && data.some((d) => typeof d[keyColor] === "string");
  // CARTO's free, no-API-key "Positron"/"Dark Matter" basemaps — chosen over raw OpenStreetMap
  // tiles specifically so light/dark theme has a real matching basemap instead of a CSS filter
  // hack over OSM's fixed-light tiles.
  // Street tiles only when the person chose them (Marks > Background): every tile request tells CARTO which area is on screen. The
  // default is an outline of the world's countries from this site, which works offline and tells nobody anything.
  const streetTiles = cfg.mapTiles === "street";
  const tileUrl = cfg.isDark
    ? "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
    : "https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png";
  const outlineUrl = worldOutlineAddress();

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${rowLabelSnippet}
${htmlRootSnippet}

if (typeof L === "undefined") {
  root.style.display = "flex";
  root.style.alignItems = "center";
  root.style.justifyContent = "center";
  root.style.textAlign = "center";
  root.style.fontSize = "11px";
  root.style.padding = "16px";
  root.textContent = "Map library failed to load (offline, or a network/CSP block).";
} else {

const data = ${JSON.stringify(data)};
const keyLon = ${JSON.stringify(keyLon)};
const keyLat = ${JSON.stringify(keyLat)};
const keySize = ${JSON.stringify(keySize)};
const keyColor = ${JSON.stringify(keyColor)};
const tooltipKeys = ${JSON.stringify(tooltipKeys)};

const points = data.map(d => ({
  name: d.name,
  lon: +d[keyLon] || 0,
  lat: keyLat ? (+d[keyLat] || 0) : 0,
  size: keySize ? Math.max(0, +d[keySize] || 0) : null,
  color: keyColor ? d[keyColor] : null,
  raw: d,
})).filter(d => d.lat !== 0 || d.lon !== 0);

// A prior render() pass's map instance must be torn down before this pass builds a new one,
// render() re-runs this whole script on resize/data-change without reloading the iframe, and
// htmlRootSnippet already threw away the old #dlway-map DOM node, so the detached Leaflet
// instance would otherwise leak its tile-layer network requests and event listeners forever
// (same reasoning as scatter's window.__dlwayPlayTimer guard).
if (window.__dlwayLeafletMap) {
  const old = window.__dlwayLeafletMap;
  // A wheel zoom waits on a timer of its own before it zooms; it must not fire on the removed map (see the guards below).
  if (old.scrollWheelZoom && old.scrollWheelZoom._timer) clearTimeout(old.scrollWheelZoom._timer);
  old.remove();
  window.__dlwayLeafletMap = null;
}

root.style.padding = "0";
const mapEl = document.createElement("div");
mapEl.id = "dlway-map";
mapEl.style.width = "100%";
mapEl.style.height = "100%";
${streetTiles ? "" : `mapEl.style.background = ${JSON.stringify(cfg.isDark ? "#0b1220" : "#e8eef5")};
`}mapEl.setAttribute("role", "img");
mapEl.setAttribute("aria-label", \`Azure Map (\${${JSON.stringify(layer)}} layer) with \${points.length} points\`);
root.appendChild(mapEl);

const map = L.map(mapEl, {
  attributionControl: true,
  zoomControl: true,
  scrollWheelZoom: true,
  // Leaflet's default vector renderer draws each circleMarker as its own real SVG <circle> DOM
  // node with its own hit-testing, a few thousand points (a full page/sample of a real dataset)
  // was enough synchronous DOM/layout work per render() pass to visibly freeze the tab. Canvas
  // draws every marker onto one shared <canvas> element instead, Leaflet still does per-marker
  // hit-testing for hover/click, but there's no per-marker DOM node or layout cost, which is what
  // was actually expensive here.
  preferCanvas: true,
}).setView([20, 0], 2, { animate: false });
window.__dlwayLeafletMap = map;
// Leaflet finishes a zoom on timers that map.remove() does not cancel: the end of a zoom animation (250 ms) and a wheel zoom's wait
// before it zooms. render() removes the map and builds a new one whenever the frame is resized (the ResizeObserver below fires once
// straight away), so a redraw during a zoom left those timers to run against the removed map: "Cannot read properties of undefined
// (reading '_leaflet_pos')". Once the map is gone, they do nothing.
const finishZoom = map._onZoomTransitionEnd;
map._onZoomTransitionEnd = function () {
  if (!this._mapPane) return;
  return finishZoom.apply(this, arguments);
};
if (map.scrollWheelZoom) {
  const wheelZoom = map.scrollWheelZoom._performZoom;
  map.scrollWheelZoom._performZoom = function () {
    if (!map._mapPane) return;
    return wheelZoom.apply(this, arguments);
  };
}

${streetTiles ? `L.tileLayer(${JSON.stringify(tileUrl)}, {
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>',
  subdomains: "abcd",
  maxZoom: 19,
}).addTo(map);` : `map.attributionControl.addAttribution("Outline: Natural Earth");
fetch(${JSON.stringify(outlineUrl)})
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
  .then((world) => {
    if (window.__dlwayLeafletMap !== map || typeof topojson === "undefined") return;
    const outline = L.geoJSON(topojson.feature(world, world.objects.countries), {
      interactive: false,
      style: { color: ${JSON.stringify(cfg.isDark ? "#475569" : "#94a3b8")}, weight: 0.6, fillColor: ${JSON.stringify(cfg.isDark ? "#1e293b" : "#f1f5f9")}, fillOpacity: 1 },
    }).addTo(map);
    outline.bringToBack();
  })
  .catch(() => { /* the points still show without the outline */ });`}

if (points.length > 0) {
  const bounds = L.latLngBounds(points.map(p => [p.lat, p.lon]));
  // Not animated: the first view is set before anything is on screen, and an animation here would still be running at the first redraw.
  if (bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 11, animate: false });
}

let colorLegendValues = [];
let colorScale = () => COLORS[0];
if (keyColor) {
  colorLegendValues = Array.from(new Set(points.map(d => String(d.color ?? "")))).slice(0, 12);
  const ordinal = {};
  colorLegendValues.forEach((v, i) => { ordinal[v] = COLORS[i % COLORS.length]; });
  colorScale = v => ordinal[String(v ?? "")] ?? COLORS[0];
}

if (${JSON.stringify(layer)} === "heatmap" && typeof L.heatLayer === "function") {
  const heatPoints = points.map(p => [p.lat, p.lon, keySize ? Math.max(0.05, p.size) : 1]);
  L.heatLayer(heatPoints, { radius: 22, blur: 18, maxZoom: 12 }).addTo(map);
} else {
  const rMax = keySize ? (d3.max(points, d => d.size) || 1) : 1;
  const rScale = keySize ? d3.scaleSqrt().domain([0, rMax]).range([5, 22]) : () => 7;
  points.forEach(p => {
    const marker = L.circleMarker([p.lat, p.lon], {
      radius: rScale(p.size ?? 0),
      color: "${TEXT_BRIGHT}",
      weight: 1,
      fillColor: colorScale(p.color),
      fillOpacity: ${op},
    }).addTo(map);
    marker.on("mouseover", function() { this.setStyle({ weight: 2 }); });
    marker.on("mouseout", function() { this.setStyle({ weight: 1 }); });
    ${showTooltip ? `
    // Content is a FUNCTION, not a precomputed string. Leaflet only calls this the moment a
    // tooltip is actually shown (on hover), instead of every marker eagerly building and
    // discarding an HTML string it may never display. With thousands of points this was real,
    // avoidable synchronous work happening up front for no visible benefit.
    marker.bindTooltip(() => {
      const sizeLine = keySize ? \`<br/>\${keySize}: \${fmt(p.size)}\` : "";
      const colorLine = keyColor ? \`<br/>\${keyColor}: \${p.color}\` : "";
      const locLine = keyLat ? \`\${keyLon}: \${fmt(p.lon)}<br/>\${keyLat}: \${fmt(p.lat)}\` : \`\${keyLon}: \${fmt(p.lon)}\`;
      const extraLines = tooltipKeys.map(k => {
        const v = p.raw[k];
        return \`<br/>\${k}: \${typeof v === "number" ? fmt(v) : v}\`;
      }).join("");
      const nameLine = rowLabel(p.name) ? \`<div style="font-weight:600;margin-bottom:2px">\${rowLabel(p.name)}</div>\` : "";
      return \`\${nameLine}\${locLine}\${sizeLine}\${colorLine}\${extraLines}\`;
    }, { direction: "top", offset: [0, -6], opacity: 0.95 });
    ` : ""}
    marker.on("click", function() {
      ${colorIsDimension ? `__dlwayEmit("cross-filter", p.color);` : ""}
    });
  });
}

${showLegend ? `
if (colorLegendValues.length > 1) {
  const legend = L.control({ position: "bottomleft" });
  legend.onAdd = function() {
    const div = L.DomUtil.create("div");
    Object.assign(div.style, {
      background: "${PANEL_BG}", border: "1px solid ${BORDER}", borderRadius: "6px",
      padding: "6px 9px", fontSize: "10px", color: "${TEXT_DIM}", lineHeight: "1.7",
      maxWidth: "160px",
    });
    div.innerHTML = colorLegendValues.map((v, i) =>
      \`<div style="display:flex;align-items:center;gap:5px"><span style="width:8px;height:8px;border-radius:50%;flex-shrink:0;background:\${COLORS[i % COLORS.length]}"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">\${v}</span></div>\`
    ).join("");
    return div;
  };
  legend.addTo(map);
}` : ""}

${crossFilterEmitSnippet(colorIsDimension ? keyColor : null, cfg.widgetId, cfg.urlAction)}

}
`.trim();
}
