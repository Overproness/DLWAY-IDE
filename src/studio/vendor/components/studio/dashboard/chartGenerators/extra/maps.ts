// Maps drawn from coordinates and polygons the dashboard is given, with no tile service: a layered map (density, flows between places and symbols at places on one map) and a
// shape map (the polygons of a GeoJSON file, filled by value, over an optional background picture). The bundled world and US outlines can still be drawn behind the layers.
import { TEXT_DIM, TEXT_MED, BORDER } from "../shared/theme";
import { geoTopologySnippet } from "../shared/geo";
import type { ChartDataRow, VisualChartConfig } from "../types";
import { gridOf, type GridPoint } from "./grid";
import { exportSnippet, needs, plainFrame } from "./common";

export type MapLayer = "symbols" | "density" | "flows";
export const MAP_LAYERS: { id: MapLayer; label: string }[] = [
  { id: "symbols", label: "Symbols at places" },
  { id: "flows", label: "Flows between places" },
  { id: "density", label: "Density of points" },
];

export interface MapBackground {
  /** A picture to lay under the map: a data: URL of an image, or an https address. */
  url: string;
  /** The longitude and latitude its corners stand for: [west, south, east, north]. */
  bounds: [number, number, number, number];
  opacity?: number;
}

// ── GeoJSON ──────────────────────────────────────────────────────────────────────────

export interface ShapeFeature {
  name: string;
  /** Polygons, each a list of rings (the outer ring first, then holes), each a list of [longitude, latitude]. */
  polygons: [number, number][][][];
}

export interface ParsedShapes {
  features: ShapeFeature[];
  bounds: [number, number, number, number];
  /** Points dropped to keep the picture light, 0 when none were. */
  simplified: number;
}

const NAME_PROPERTIES = ["name", "NAME", "Name", "id", "ID", "Id", "code", "CODE", "iso_a3", "ISO_A3", "admin", "ADMIN"];
const MAX_POINTS = 40_000;

/** Reads GeoJSON text (a FeatureCollection, a Feature or a bare Polygon / MultiPolygon) into named polygons. Throws a message a person can act on when it cannot. */
export function parseGeoJson(text: string, nameKey?: string): ParsedShapes {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error("The polygons are not valid JSON. Paste or load a GeoJSON file.");
  }
  const items: { props: Record<string, unknown>; geometry: { type?: string; coordinates?: unknown } | null }[] = [];
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const n = node as { type?: string; features?: unknown[]; geometry?: unknown; properties?: Record<string, unknown>; coordinates?: unknown; geometries?: unknown[] };
    if (n.type === "FeatureCollection") (n.features ?? []).forEach(visit);
    else if (n.type === "Feature") items.push({ props: n.properties ?? {}, geometry: (n.geometry ?? null) as { type?: string; coordinates?: unknown } | null });
    else if (n.type === "Polygon" || n.type === "MultiPolygon") items.push({ props: {}, geometry: n });
    else if (n.type === "GeometryCollection") (n.geometries ?? []).forEach(visit);
  };
  visit(doc);
  const features: ShapeFeature[] = [];
  let total = 0;
  const ringsOf = (g: { type?: string; coordinates?: unknown } | null): [number, number][][][] => {
    if (!g) return [];
    if (g.type === "Polygon") return [g.coordinates as [number, number][][]];
    if (g.type === "MultiPolygon") return g.coordinates as [number, number][][][];
    return [];
  };
  items.forEach((item, i) => {
    const polygons = ringsOf(item.geometry).map((poly) =>
      poly.map((ring) => ring.filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])).map((p) => [Number(p[0]), Number(p[1])] as [number, number])).filter((ring) => ring.length >= 3),
    ).filter((poly) => poly.length > 0);
    if (polygons.length === 0) return;
    const named = nameKey && item.props[nameKey] !== undefined ? nameKey : NAME_PROPERTIES.find((k) => item.props[k] !== undefined && item.props[k] !== null);
    features.push({ name: named ? String(item.props[named]) : `Shape ${i + 1}`, polygons });
    total += polygons.reduce((s, poly) => s + poly.reduce((t, ring) => t + ring.length, 0), 0);
  });
  if (features.length === 0) throw new Error("There are no polygons in the file: it needs Polygon or MultiPolygon shapes.");
  // keep the picture light: take every k-th point of a ring when there are a great many, never leaving a ring with fewer than four
  let simplified = 0;
  if (total > MAX_POINTS) {
    const stride = Math.ceil(total / MAX_POINTS);
    for (const f of features) {
      f.polygons = f.polygons.map((poly) => poly.map((ring) => {
        if (ring.length <= 12) return ring;
        const kept = ring.filter((_, i) => i % stride === 0 || i === ring.length - 1);
        simplified += ring.length - kept.length;
        return kept.length >= 4 ? kept : ring;
      }));
    }
  }
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const f of features) for (const poly of f.polygons) for (const ring of poly) for (const [lon, lat] of ring) {
    west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, lat); north = Math.max(north, lat);
  }
  return { features, bounds: [west, south, east, north], simplified };
}

/** A background picture the frame will accept: an image as a data: URL, or an https address. */
export function safeBackground(bg: MapBackground | undefined): MapBackground | undefined {
  if (!bg?.url || !Array.isArray(bg.bounds) || bg.bounds.length !== 4 || !bg.bounds.every(Number.isFinite)) return undefined;
  if (!/^(data:image\/(png|jpeg|gif|webp|svg\+xml)[;,]|https:\/\/)/i.test(bg.url)) return undefined;
  const [w, s, e, n] = bg.bounds;
  return e > w && n > s ? bg : undefined;
}

const backgroundCode = (bg: MapBackground | undefined): string =>
  bg
    ? `const background = ${JSON.stringify(bg)};
g.append("image").attr("class", "map-background").attr("href", background.url).attr("preserveAspectRatio", "none")
  .attr("x", px(background.bounds[0])).attr("y", py(background.bounds[3]))
  .attr("width", px(background.bounds[2]) - px(background.bounds[0])).attr("height", py(background.bounds[1]) - py(background.bounds[3]))
  .attr("opacity", background.opacity ?? 0.6);`
    : "";

// ── shape map ───────────────────────────────────────────────────────────────────────────

export function buildShapeMapCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const key = cfg.measureKeys[0];
  if (!key) return needs("A shape map needs a region name on Columns and a measure.");
  if (!cfg.customGeoJson?.trim()) return needs("A shape map needs polygons: load a GeoJSON file in the Marks panel under Map.");
  let shapes: ParsedShapes;
  try {
    shapes = parseGeoJson(cfg.customGeoJson, cfg.shapeNameKey);
  } catch (e) {
    return needs((e as Error).message);
  }
  const background = safeBackground(cfg.mapBackground);
  const op = (cfg.opacity ?? 90) / 100;
  return `
${plainFrame(cfg, { minWidth: 280, minHeight: 220 })}
const data = ${JSON.stringify(data)};
const key = ${JSON.stringify(key)};
const shapes = ${JSON.stringify(shapes.features)};
const bounds = ${JSON.stringify(shapes.bounds)};
const normalize = s => String(s ?? "").trim().toLowerCase();
const valueByName = new Map(data.map(d => [normalize(d.name), +d[key] || 0]));
const plotW = svgWidth - 16, plotH = svgHeight - titleH - 16;
// equirectangular, with a degree of longitude as wide as it is at the middle latitude, fitted into the plot
const midLat = (bounds[1] + bounds[3]) / 2, aspect = Math.max(0.2, Math.cos(midLat * Math.PI / 180));
const spanX = Math.max(1e-9, (bounds[2] - bounds[0]) * aspect), spanY = Math.max(1e-9, bounds[3] - bounds[1]);
const k = Math.min(plotW / spanX, plotH / spanY);
const ox = 8 + (plotW - spanX * k) / 2, oy = titleH + 8 + (plotH - spanY * k) / 2;
const px = lon => ox + (lon - bounds[0]) * aspect * k;
const py = lat => oy + (bounds[3] - lat) * k;
const g = svg_.append("g").attr("class", "shape-map");
${backgroundCode(background)}
const ringPath = ring => "M" + ring.map(p => px(p[0]).toFixed(2) + "," + py(p[1]).toFixed(2)).join("L") + "Z";
const pathOf = f => f.polygons.map(poly => poly.map(ringPath).join("")).join("");
const extent = d3.extent(Array.from(valueByName.values()));
const gradient = d3.interpolateRgbBasis(COLORS);
const colorFor = v => gradient(extent[1] > extent[0] ? (v - extent[0]) / (extent[1] - extent[0]) : 0.5);
const regions = g.selectAll(".shape").data(shapes).join("path").attr("class", f => valueByName.has(normalize(f.name)) ? "shape shape-matched interactive-mark" : "shape shape-unmatched")
  .attr("d", pathOf).attr("fill-rule", "evenodd")
  .attr("fill", f => valueByName.has(normalize(f.name)) ? colorFor(valueByName.get(normalize(f.name))) : "${TEXT_DIM}")
  .attr("fill-opacity", f => valueByName.has(normalize(f.name)) ? ${op} : 0.12)
  .attr("stroke", "#0f1117").attr("stroke-width", 0.6);
const matched = regions.filter(f => valueByName.has(normalize(f.name)));
hover(matched, f => tipHtml(f.name, [[key, fmt(valueByName.get(normalize(f.name)))]]));
select(matched, f => f.name);
${shapes.simplified ? `svg_.append("text").attr("class", "map-note").attr("x", 10).attr("y", svgHeight - 4).style("font-size", "9px").style("fill", "${TEXT_DIM}").text(${JSON.stringify(`${shapes.simplified} points left out to keep the map light`)});` : ""}
${exportSnippet("shape-map.svg", `"name", key`, "data.map(d => [d.name, d[key]])")}
svg_.attr("role", "img").attr("aria-label", "Shape map of " + measureName(key) + " over " + shapes.length + " shapes");
`.trim();
}

// ── layered map ───────────────────────────────────────────────────────────────────────────

/** The layers a map draws: the ones chosen, else the ones its type starts with. Flows need the four coordinates of a route. */
export function layersOf(cfg: VisualChartConfig, preset: MapLayer[]): MapLayer[] {
  const chosen = (cfg.mapLayers && cfg.mapLayers.length > 0 ? cfg.mapLayers : preset).filter((l, i, all) => all.indexOf(l) === i);
  return cfg.measureKeys.length >= 4 ? chosen : chosen.filter((l) => l !== "flows");
}

export function buildLayeredMapCode(data: ChartDataRow[], cfg: VisualChartConfig, preset: MapLayer[]): string {
  const keys = cfg.measureKeys;
  if (keys.length < 2) return needs("A map needs a longitude and a latitude measure; a flow map needs the origin and the destination of each route (four).");
  const layers = layersOf(cfg, preset);
  if (layers.length === 0) return needs("Choose at least one layer in the Marks panel under Map.");
  const [kLon, kLat, kLon2, kLat2] = keys;
  const sizeKey = cfg.sizeKey && !keys.includes(cfg.sizeKey) ? cfg.sizeKey : null;
  const colorKey = cfg.colorKey && data.some((d) => typeof d[cfg.colorKey as string] === "string") ? (cfg.colorKey as string) : null;
  const rows = data
    .map((d) => ({
      name: String(d.name),
      lon: Number(d[kLon]), lat: Number(d[kLat]),
      lon2: kLon2 ? Number(d[kLon2]) : null, lat2: kLat2 ? Number(d[kLat2]) : null,
      weight: sizeKey ? Math.max(0, Number(d[sizeKey]) || 0) : 1,
      group: colorKey ? String(d[colorKey]) : null,
    }))
    .filter((r) => Number.isFinite(r.lon) && Number.isFinite(r.lat));
  if (rows.length === 0) return needs("None of the rows has a longitude and a latitude.");
  const points: GridPoint[] = rows.map((r) => ({ x: r.lon, y: r.lat, w: r.weight || 0 }));
  const density = layers.includes("density") ? gridOf(points, 36) : null;
  const geoScope = cfg.geoScope ?? null;
  const background = safeBackground(cfg.mapBackground);
  const op = (cfg.opacity ?? 90) / 100;
  const hasFlows = layers.includes("flows");
  return `
${plainFrame(cfg, { minWidth: 300, minHeight: 220 })}
${geoScope ? geoTopologySnippet(geoScope) : ""}
const rows = ${JSON.stringify(rows)};
const layers = ${JSON.stringify(layers)};
const density = ${JSON.stringify(density ? { n: density.n, values: density.values, min: density.min, max: density.max } : null)};
const weighted = ${sizeKey !== null};
const groups = Array.from(new Set(rows.map(r => r.group).filter(g => g !== null)));
const colorOf = r => r.group === null ? COLORS[0] : COLORS[groups.indexOf(r.group) % COLORS.length];
const marginLeft = 40, marginBottom = 28, marginTop = titleH + 8, marginRight = 12;
const w = svgWidth - marginLeft - marginRight, h = svgHeight - marginTop - marginBottom;
const lons = rows.flatMap(r => r.lon2 === null ? [r.lon] : [r.lon, r.lon2]), lats = rows.flatMap(r => r.lat2 === null ? [r.lat] : [r.lat, r.lat2]);
const lonExtent = d3.extent(lons), latExtent = d3.extent(lats);
const lonPad = (lonExtent[1] - lonExtent[0]) * 0.1 || 1, latPad = (latExtent[1] - latExtent[0]) * 0.1 || 1;
const x = d3.scaleLinear().domain([lonExtent[0] - lonPad, lonExtent[1] + lonPad]).range([0, w]);
const y = d3.scaleLinear().domain([latExtent[0] - latPad, latExtent[1] + latPad]).range([h, 0]);
const px = lon => x(lon), py = lat => y(lat);
const g = svg_.append("g").attr("class", "layered-map").attr("transform", "translate(" + marginLeft + "," + marginTop + ")");
g.append("rect").attr("width", w).attr("height", h).attr("fill", "none").attr("stroke", "${BORDER}");
${background ? backgroundCode(background) : ""}
${geoScope ? `
// the bundled outline is drawn through the same linear scales as the layers, so it lines up with wherever the data sits
const basemap = d3.geoPath(d3.geoTransform({ point(lon, lat) { this.stream.point(x(lon), y(lat)); } }));
g.append("g").attr("class", "layer layer-basemap").selectAll("path").data(geoFeatures).join("path").attr("d", basemap)
  .attr("fill", "rgba(148,163,184,0.06)").attr("stroke", "rgba(148,163,184,0.3)").attr("stroke-width", 0.6);` : ""}
g.append("g").attr("class", "axis axis-x").attr("transform", "translate(0," + h + ")").call(d3.axisBottom(x).ticks(5).tickFormat(fmt))
  .call(a => { a.select(".domain").remove(); a.selectAll("text").style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}"); });
g.append("g").attr("class", "axis axis-y").call(d3.axisLeft(y).ticks(5).tickFormat(fmt))
  .call(a => { a.select(".domain").remove(); a.selectAll("text").style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}"); });

// ── layer: density ─────────────────────────────────────────────────────────────────
if (density) {
  const cells = [];
  for (let r = 0; r < density.n - 1; r++) for (let c = 0; c < density.n - 1; c++) cells.push({ r, c, v: (density.values[r][c] + density.values[r][c + 1] + density.values[r + 1][c] + density.values[r + 1][c + 1]) / 4 });
  const heat = d3.interpolateRgbBasis(["#3b82f6", "#22d3ee", "#fde047", "#ef4444"]);
  const span = Math.max(1e-12, density.max - density.min);
  const gx = c => lonExtent[0] + (c / (density.n - 1)) * (lonExtent[1] - lonExtent[0]), gy = r => latExtent[0] + (r / (density.n - 1)) * (latExtent[1] - latExtent[0]);
  const cellW = Math.abs(px(gx(1)) - px(gx(0))) + 0.5, cellH = Math.abs(py(gy(0)) - py(gy(1))) + 0.5;
  g.append("g").attr("class", "layer layer-density").selectAll("rect").data(cells).join("rect").attr("class", "density-cell")
    .attr("x", d => px(gx(d.c))).attr("y", d => py(gy(d.r + 1))).attr("width", cellW).attr("height", cellH)
    .attr("fill", d => heat(Math.max(0, Math.min(1, (d.v - density.min) / span)))).attr("fill-opacity", d => 0.55 * Math.pow(Math.max(0, Math.min(1, (d.v - density.min) / span)), 0.8) * ${op});
}

// ── layer: flows ───────────────────────────────────────────────────────────────────
const flows = layers.includes("flows") ? rows.filter(r => r.lon2 !== null && Number.isFinite(r.lon2) && Number.isFinite(r.lat2)) : [];
if (flows.length) {
  const maxW = d3.max(flows, r => r.weight) || 1;
  const widthOf = d3.scaleSqrt().domain([0, maxW]).range([1, 7]);
  const curve = r => {
    const x1 = px(r.lon), y1 = py(r.lat), x2 = px(r.lon2), y2 = py(r.lat2);
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, dx = x2 - x1, dy = y2 - y1;
    // bend each route sideways by a fifth of its length, so routes that share an end are told apart
    return "M" + x1 + "," + y1 + " Q" + (mx - dy * 0.2) + "," + (my + dx * 0.2) + " " + x2 + "," + y2;
  };
  const flowPaths = g.append("g").attr("class", "layer layer-flows").selectAll("path").data(flows).join("path").attr("class", "flow interactive-mark")
    .attr("d", curve).attr("fill", "none").attr("stroke", colorOf).attr("stroke-width", r => widthOf(r.weight)).attr("stroke-linecap", "round").attr("opacity", 0.55 * ${op});
  hover(flowPaths, r => tipHtml(r.name, [["From", r.lon.toFixed(2) + ", " + r.lat.toFixed(2)], ["To", r.lon2.toFixed(2) + ", " + r.lat2.toFixed(2)]].concat(weighted ? [["Flow", fmt(r.weight)]] : [])));
  select(flowPaths, r => r.name, true);
}

// ── layer: symbols ─────────────────────────────────────────────────────────────────
if (layers.includes("symbols")) {
  // a place on a flow map is where routes start or end; on a point map each row is a place
  const spots = [];
  if (flows.length) {
    const byPlace = new Map();
    const add = (lon, lat, weight, name) => { const k = lon + "," + lat; const e = byPlace.get(k) || { lon, lat, weight: 0, name, group: null }; e.weight += weight; byPlace.set(k, e); };
    flows.forEach(r => { add(r.lon, r.lat, r.weight, r.name); add(r.lon2, r.lat2, r.weight, r.name); });
    byPlace.forEach(v => spots.push(v));
  } else rows.forEach(r => spots.push(r));
  const maxS = d3.max(spots, s => s.weight) || 1;
  const radius = weighted || flows.length ? d3.scaleSqrt().domain([0, maxS]).range([3, Math.min(w, h) * 0.06 + 4]) : () => 4.5;
  const dots = g.append("g").attr("class", "layer layer-symbols").selectAll("circle").data(spots).join("circle").attr("class", "symbol interactive-mark")
    .attr("cx", s => px(s.lon)).attr("cy", s => py(s.lat)).attr("r", s => radius(s.weight))
    .attr("fill", s => colorOf(s)).attr("fill-opacity", 0.8 * ${op}).attr("stroke", "#0f1117").attr("stroke-width", 1);
  hover(dots, s => tipHtml(s.name, [["Longitude", s.lon.toFixed(3)], ["Latitude", s.lat.toFixed(3)]].concat(weighted || flows.length ? [["Weight", fmt(s.weight)]] : [])));
  select(dots, s => s.name);
}
const legendNote = layers.map(l => ({ symbols: "symbols", flows: "flows", density: "density" })[l]).join(" · ");
svg_.append("text").attr("class", "map-layers").attr("x", marginLeft).attr("y", svgHeight - 4).style("font-size", "9px").style("fill", "${TEXT_MED}").text(legendNote);
${exportSnippet(hasFlows ? "flow-map.svg" : "map.svg", `"name", "longitude", "latitude", "to longitude", "to latitude", "weight"`, "rows.map(r => [r.name, r.lon, r.lat, r.lon2, r.lat2, r.weight])")}
svg_.attr("role", "img").attr("aria-label", "Map of " + rows.length + " rows with " + legendNote);
`.trim();
}

