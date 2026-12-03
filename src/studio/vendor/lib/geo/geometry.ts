// Geographic geometry on the sphere: WKT and GeoJSON read into one shape, great-circle distance, bearing and destination, circular buffers, point in polygon, spherical area and perimeter, centroid, the geohash, Web Mercator and a
// hexagonal grid. Longitude comes first in a point ([lon, lat]), as in WKT and GeoJSON. The references are pyproj (geodesics on a sphere, EPSG:3857), shapely (point in polygon, centroid, WKT) and the published geohash examples.

/** Mean Earth radius in metres (IUGG): the sphere the distances and areas are worked on. */
export const EARTH_RADIUS_M = 6_371_008.8;
const RAD = Math.PI / 180;

export type Position = [number, number];

export type Geometry =
  | { type: "Point"; coordinates: Position }
  | { type: "MultiPoint"; coordinates: Position[] }
  | { type: "LineString"; coordinates: Position[] }
  | { type: "Polygon"; coordinates: Position[][] }
  | { type: "MultiPolygon"; coordinates: Position[][][] };

// ---- WKT and GeoJSON ----------------------------------------------------------------------------------------------------------------------

const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

function numbersIn(text: string): number[] {
  return (text.match(NUMBER) ?? []).map(Number);
}

function positions(text: string): Position[] {
  return text
    .split(",")
    .map((pair) => numbersIn(pair))
    .filter((n) => n.length >= 2)
    .map((n) => [n[0], n[1]] as Position);
}

/** The text between a pair of brackets that match, split at the commas that sit at the top level. */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") depth--;
    else if (text[i] === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

const strip = (text: string): string => {
  const t = text.trim();
  return t.startsWith("(") && t.endsWith(")") ? t.slice(1, -1) : t;
};

/** Reads a Well-Known Text geometry (POINT, MULTIPOINT, LINESTRING, POLYGON, MULTIPOLYGON; an SRID prefix and Z or M values are ignored). Null for text that is not one. */
export function parseWkt(input: string): Geometry | null {
  const text = input.replace(/^\s*SRID=\d+;/i, "").trim();
  const m = /^(POINT|MULTIPOINT|LINESTRING|POLYGON|MULTIPOLYGON)\s*(?:Z|M|ZM)?\s*(\([\s\S]*\))\s*$/i.exec(text);
  if (!m) return null;
  const kind = m[1].toUpperCase();
  const body = strip(m[2]);
  try {
    switch (kind) {
      case "POINT": {
        const n = numbersIn(body);
        return n.length >= 2 ? { type: "Point", coordinates: [n[0], n[1]] } : null;
      }
      case "MULTIPOINT":
        return { type: "MultiPoint", coordinates: splitTop(body).map((p) => positions(strip(p))[0]).filter(Boolean) };
      case "LINESTRING":
        return { type: "LineString", coordinates: positions(body) };
      case "POLYGON":
        return { type: "Polygon", coordinates: splitTop(body).map((ring) => positions(strip(ring))) };
      default:
        return { type: "MultiPolygon", coordinates: splitTop(body).map((poly) => splitTop(strip(poly)).map((ring) => positions(strip(ring)))) };
    }
  } catch {
    return null;
  }
}

const fmt = (n: number): string => String(Math.round(n * 1e9) / 1e9);
const pos = (p: Position): string => `${fmt(p[0])} ${fmt(p[1])}`;
const ring = (r: Position[]): string => `(${r.map(pos).join(", ")})`;

export function toWkt(g: Geometry): string {
  switch (g.type) {
    case "Point":
      return `POINT (${pos(g.coordinates)})`;
    case "MultiPoint":
      return `MULTIPOINT (${g.coordinates.map((p) => `(${pos(p)})`).join(", ")})`;
    case "LineString":
      return `LINESTRING ${ring(g.coordinates)}`;
    case "Polygon":
      return `POLYGON (${g.coordinates.map(ring).join(", ")})`;
    default:
      return `MULTIPOLYGON (${g.coordinates.map((poly) => `(${poly.map(ring).join(", ")})`).join(", ")})`;
  }
}

/** Reads a geometry from a cell: WKT text, a GeoJSON geometry (as text or an object) or a Feature holding one. */
export function parseGeometry(value: unknown): Geometry | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string") {
    const text = value.trim();
    if (text.startsWith("{")) {
      try {
        return parseGeometry(JSON.parse(text));
      } catch {
        return null;
      }
    }
    return parseWkt(text);
  }
  if (typeof value === "object") {
    const o = value as { type?: string; geometry?: unknown; coordinates?: unknown };
    if (o.type === "Feature") return parseGeometry(o.geometry);
    if (["Point", "MultiPoint", "LineString", "Polygon", "MultiPolygon"].includes(String(o.type)) && Array.isArray(o.coordinates)) return o as Geometry;
  }
  return null;
}

// ---- distance, bearing, destination ------------------------------------------------------------------------------------------------------

/** Great-circle distance in metres between two points (haversine), on the sphere of `EARTH_RADIUS_M`. */
export function haversine(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** The direction to go from the first point to the second along the great circle, in degrees clockwise from north (0 to 360). */
export function bearing(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const p1 = lat1 * RAD;
  const p2 = lat2 * RAD;
  const dl = (lon2 - lon1) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) / RAD) + 360) % 360;
}

/** The point reached by going `distance` metres from a point in a direction (degrees clockwise from north) along the great circle. */
export function destination(lon: number, lat: number, bearingDegrees: number, distance: number): Position {
  const d = distance / EARTH_RADIUS_M;
  const b = bearingDegrees * RAD;
  const p1 = lat * RAD;
  const l1 = lon * RAD;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [((((l2 / RAD) + 540) % 360) - 180), p2 / RAD];
}

/** A circle of `radius` metres around a point as a polygon of `steps` corners, the first corner repeated at the end. */
export function buffer(lon: number, lat: number, radius: number, steps = 64): Geometry {
  const ringPoints: Position[] = [];
  for (let i = 0; i < steps; i++) ringPoints.push(destination(lon, lat, (i * 360) / steps, radius));
  ringPoints.push(ringPoints[0]);
  return { type: "Polygon", coordinates: [ringPoints] };
}

// ---- point in polygon ---------------------------------------------------------------------------------------------------------------------

function inRing(point: Position, r: readonly Position[]): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i];
    const [xj, yj] = r[j];
    if (yi > point[1] !== yj > point[1] && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether a point is inside a polygon (a hole is outside), or inside any polygon of a multipolygon. Points exactly on an edge may fall either way. */
export function pointInGeometry(point: Position, g: Geometry): boolean {
  if (g.type === "Polygon") return inRing(point, g.coordinates[0] ?? []) && !g.coordinates.slice(1).some((hole) => inRing(point, hole));
  if (g.type === "MultiPolygon") return g.coordinates.some((poly) => pointInGeometry(point, { type: "Polygon", coordinates: poly }));
  return false;
}

export function bounds(g: Geometry): [number, number, number, number] | null {
  const all: Position[] = g.type === "Point" ? [g.coordinates] : g.type === "MultiPoint" || g.type === "LineString" ? g.coordinates : g.type === "Polygon" ? g.coordinates.flat() : g.coordinates.flat(2);
  if (all.length === 0) return null;
  return [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))];
}

// ---- area, perimeter, centroid -------------------------------------------------------------------------------------------------------------

/** Points along the great circle between two positions, no more than `stepMetres` apart (the first excluded, the last included), so a long edge follows the curve of the Earth instead of a straight line in longitude and latitude. */
function along(a: Position, b: Position, stepMetres: number): Position[] {
  const distance = haversine(a[0], a[1], b[0], b[1]);
  const pieces = Math.max(1, Math.min(500, Math.ceil(distance / stepMetres)));
  if (pieces === 1 || distance === 0) return [b];
  const p1 = a[1] * RAD;
  const l1 = a[0] * RAD;
  const p2 = b[1] * RAD;
  const l2 = b[0] * RAD;
  const delta = distance / EARTH_RADIUS_M;
  const out: Position[] = [];
  for (let k = 1; k <= pieces; k++) {
    const f = k / pieces;
    const A = Math.sin((1 - f) * delta) / Math.sin(delta);
    const B = Math.sin(f * delta) / Math.sin(delta);
    const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
    const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
    const z = A * Math.sin(p1) + B * Math.sin(p2);
    // A great-circle arc that crosses the antimeridian is kept continuous in longitude by continuing from the previous point.
    let lon = Math.atan2(y, x) / RAD;
    const previous = out.length ? out[out.length - 1][0] : a[0];
    while (lon - previous > 180) lon -= 360;
    while (lon - previous < -180) lon += 360;
    out.push([lon, Math.atan2(z, Math.hypot(x, y)) / RAD]);
  }
  out[out.length - 1] = [b[0], b[1]];
  return out;
}

/** Area of a ring on the sphere in square metres, its edges being great-circle arcs (the sum of trapezoids under each short piece, as the Chamberlain–Duquette method), always positive. */
function ringArea(r: readonly Position[]): number {
  if (r.length < 4) return 0;
  let total = 0;
  for (let i = 0; i < r.length - 1; i++) {
    let from = r[i];
    for (const to of along(r[i], r[i + 1], 50_000)) {
      total += ((to[0] - from[0]) * RAD) * (2 + Math.sin(from[1] * RAD) + Math.sin(to[1] * RAD));
      from = to;
    }
  }
  return Math.abs((total * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

function ringPerimeter(r: readonly Position[]): number {
  let total = 0;
  for (let i = 0; i < r.length - 1; i++) total += haversine(r[i][0], r[i][1], r[i + 1][0], r[i + 1][1]);
  return total;
}

/** How a shape is measured. "sphere" (the default) works the area on the Earth's curved surface with great-circle edges; "flat" lays each ring on a plane around its own middle (longitude scaled by the cosine of the
 *  mean latitude), as a map of a small place does, which is close for a town and drifts for a country. "all" (the default) counts every ring of a polygon in its perimeter, holes included; "outer" counts only the outline. */
export interface MeasureOptions {
  surface?: "sphere" | "flat";
  rings?: "all" | "outer";
}

/** Area of a ring on a plane laid around the ring's own middle, in square metres. */
function flatRingArea(r: readonly Position[]): number {
  if (r.length < 4) return 0;
  const lat0 = r.reduce((s, p) => s + p[1], 0) / r.length;
  const lon0 = r[0][0];
  const scale = Math.cos(lat0 * RAD);
  let twice = 0;
  for (let i = 0; i < r.length - 1; i++) {
    const [x1, y1] = [(r[i][0] - lon0) * scale, r[i][1] - lat0];
    const [x2, y2] = [(r[i + 1][0] - lon0) * scale, r[i + 1][1] - lat0];
    twice += x1 * y2 - x2 * y1;
  }
  return Math.abs(twice / 2) * (RAD * EARTH_RADIUS_M) ** 2;
}

/** Area in square metres (on the sphere unless asked for "flat"): holes are taken off. 0 for a point or a line. */
export function area(g: Geometry, options: MeasureOptions = {}): number {
  const ringOf = options.surface === "flat" ? flatRingArea : ringArea;
  if (g.type === "Polygon") return Math.max(0, ringOf(g.coordinates[0] ?? []) - g.coordinates.slice(1).reduce((s, h) => s + ringOf(h), 0));
  if (g.type === "MultiPolygon") return g.coordinates.reduce((s, poly) => s + area({ type: "Polygon", coordinates: poly }, options), 0);
  return 0;
}

/** Length in metres: the outline of a polygon (every ring, holes included, unless asked for "outer"), the length of a line. */
export function perimeter(g: Geometry, options: MeasureOptions = {}): number {
  const rings = (polygon: Position[][]): Position[][] => (options.rings === "outer" ? polygon.slice(0, 1) : polygon);
  if (g.type === "LineString") return ringPerimeter(g.coordinates);
  if (g.type === "Polygon") return rings(g.coordinates).reduce((s, r) => s + ringPerimeter(r), 0);
  if (g.type === "MultiPolygon") return g.coordinates.reduce((s, poly) => s + rings(poly).reduce((t, r) => t + ringPerimeter(r), 0), 0);
  return 0;
}

/** The centre of a geometry: a polygon's centre of area (worked in longitude and latitude as if flat, as shapely does), the mean of a set of points, the midpoint along a line. */
export function centroid(g: Geometry): Position | null {
  if (g.type === "Point") return g.coordinates;
  if (g.type === "MultiPoint") return g.coordinates.length ? [g.coordinates.reduce((s, p) => s + p[0], 0) / g.coordinates.length, g.coordinates.reduce((s, p) => s + p[1], 0) / g.coordinates.length] : null;
  if (g.type === "LineString") {
    let length = 0;
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < g.coordinates.length - 1; i++) {
      const [x1, y1] = g.coordinates[i];
      const [x2, y2] = g.coordinates[i + 1];
      const l = Math.hypot(x2 - x1, y2 - y1);
      length += l;
      cx += ((x1 + x2) / 2) * l;
      cy += ((y1 + y2) / 2) * l;
    }
    return length === 0 ? g.coordinates[0] ?? null : [cx / length, cy / length];
  }
  const polygons = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (const poly of polygons) {
    poly.forEach((r, k) => {
      const sign = k === 0 ? 1 : -1;
      let ra = 0;
      let rx = 0;
      let ry = 0;
      for (let i = 0; i < r.length - 1; i++) {
        const cross = r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
        ra += cross;
        rx += (r[i][0] + r[i + 1][0]) * cross;
        ry += (r[i][1] + r[i + 1][1]) * cross;
      }
      const orient = Math.sign(ra) || 1;
      a += sign * Math.abs(ra) / 2;
      cx += (sign * orient * rx) / 6;
      cy += (sign * orient * ry) / 6;
    });
  }
  return a === 0 ? null : [cx / a, cy / a];
}

// ---- geohash --------------------------------------------------------------------------------------------------------------------------------

const BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz";

/** The geohash of a point at a length of 1 to 12 characters: each character narrows the box the point is in. */
export function geohash(lon: number, lat: number, length = 9): string {
  let latLo = -90;
  let latHi = 90;
  let lonLo = -180;
  let lonHi = 180;
  let hash = "";
  let bit = 0;
  let ch = 0;
  let even = true;
  while (hash.length < length) {
    if (even) {
      const mid = (lonLo + lonHi) / 2;
      if (lon >= mid) {
        ch = (ch << 1) | 1;
        lonLo = mid;
      } else {
        ch <<= 1;
        lonHi = mid;
      }
    } else {
      const mid = (latLo + latHi) / 2;
      if (lat >= mid) {
        ch = (ch << 1) | 1;
        latLo = mid;
      } else {
        ch <<= 1;
        latHi = mid;
      }
    }
    even = !even;
    if (++bit === 5) {
      hash += BASE32[ch];
      bit = 0;
      ch = 0;
    }
  }
  return hash;
}

/** The centre and size of the box a geohash names. */
export function geohashBox(hash: string): { lon: number; lat: number; lonError: number; latError: number } {
  let latLo = -90;
  let latHi = 90;
  let lonLo = -180;
  let lonHi = 180;
  let even = true;
  for (const c of hash.toLowerCase()) {
    const v = BASE32.indexOf(c);
    if (v < 0) throw new Error(`"${c}" is not a geohash character.`);
    for (let b = 4; b >= 0; b--) {
      const set = (v >> b) & 1;
      if (even) {
        const mid = (lonLo + lonHi) / 2;
        if (set) lonLo = mid;
        else lonHi = mid;
      } else {
        const mid = (latLo + latHi) / 2;
        if (set) latLo = mid;
        else latHi = mid;
      }
      even = !even;
    }
  }
  return { lon: (lonLo + lonHi) / 2, lat: (latLo + latHi) / 2, lonError: (lonHi - lonLo) / 2, latError: (latHi - latLo) / 2 };
}

// ---- Web Mercator ---------------------------------------------------------------------------------------------------------------------------

const MERCATOR_RADIUS = 6_378_137;

/** EPSG:4326 (longitude, latitude in degrees) to EPSG:3857 (metres). Latitudes beyond ±85.0511° are clamped. */
export function toWebMercator(lon: number, lat: number): Position {
  const clamped = Math.max(-85.0511287798066, Math.min(85.0511287798066, lat));
  return [MERCATOR_RADIUS * lon * RAD, MERCATOR_RADIUS * Math.log(Math.tan(Math.PI / 4 + (clamped * RAD) / 2))];
}

export function fromWebMercator(x: number, y: number): Position {
  return [(x / MERCATOR_RADIUS) / RAD, (2 * Math.atan(Math.exp(y / MERCATOR_RADIUS)) - Math.PI / 2) / RAD];
}

// ---- hexagonal bins -------------------------------------------------------------------------------------------------------------------------

/** The hexagon (pointy top, in Web Mercator metres) a point falls in, for hexagons of `size` metres from centre to corner: its axial coordinates and the longitude and latitude of its centre. */
export function hexBin(lon: number, lat: number, size: number): { q: number; r: number; lon: number; lat: number } {
  const [x, y] = toWebMercator(lon, lat);
  const qf = ((Math.sqrt(3) / 3) * x - (1 / 3) * y) / size;
  const rf = ((2 / 3) * y) / size;
  // Round the fractional axial coordinates to the nearest hexagon (through cube coordinates).
  let cx = qf;
  let cz = rf;
  let cy = -cx - cz;
  let rx = Math.round(cx);
  let ry = Math.round(cy);
  let rz = Math.round(cz);
  const dx = Math.abs(rx - cx);
  const dy = Math.abs(ry - cy);
  const dz = Math.abs(rz - cz);
  if (dx > dy && dx > dz) rx = -ry - rz;
  else if (dy > dz) ry = -rx - rz;
  else rz = -rx - ry;
  cx = rx;
  cz = rz;
  cy = ry;
  const centreX = size * Math.sqrt(3) * (cx + cz / 2);
  const centreY = size * 1.5 * cz;
  const [clon, clat] = fromWebMercator(centreX, centreY);
  return { q: cx, r: cz, lon: clon, lat: clat };
}

// ---- spatial statistics ---------------------------------------------------------------------------------------------------------------------

/** Moran's I of a value over points, with weights 1 for pairs closer than `bandMetres` (a row is not its own neighbour), and the z-score under the assumption of randomness. Near +1: like values sit together; near −1/(n−1): no pattern. */
export function moransI(points: readonly Position[], values: readonly number[], bandMetres: number): { i: number; expected: number; z: number | null; neighbours: number } {
  const n = points.length;
  const mean = values.reduce((s, v) => s + v, 0) / n;
  const dev = values.map((v) => v - mean);
  let s0 = 0;
  let num = 0;
  const degree = new Array<number>(n).fill(0);
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) {
      if (a === b) continue;
      if (haversine(points[a][0], points[a][1], points[b][0], points[b][1]) <= bandMetres) {
        s0++;
        degree[a]++;
        num += dev[a] * dev[b];
      }
    }
  }
  const denom = dev.reduce((s, d) => s + d * d, 0);
  const i = s0 === 0 || denom === 0 ? Number.NaN : (n / s0) * (num / denom);
  const expected = -1 / (n - 1);
  // Variance under randomisation, for a symmetric 0/1 weights matrix: S1 = 2·S0 (each pair counted twice), S2 = Σ (2·degree)².
  const s1 = 2 * s0;
  const s2 = degree.reduce((s, d) => s + (2 * d) ** 2, 0);
  const m2 = denom / n;
  const m4 = dev.reduce((s, d) => s + d ** 4, 0) / n;
  const b2 = m4 / (m2 * m2);
  const varianceNumerator = n * ((n * n - 3 * n + 3) * s1 - n * s2 + 3 * s0 * s0) - b2 * ((n * n - n) * s1 - 2 * n * s2 + 6 * s0 * s0);
  const variance = varianceNumerator / ((n - 1) * (n - 2) * (n - 3) * s0 * s0) - expected * expected;
  return { i, expected, z: Number.isFinite(i) && variance > 0 ? (i - expected) / Math.sqrt(variance) : null, neighbours: s0 };
}
