// Spatial functions, as Tableau writes them: MAKEPOINT(latitude, longitude), MAKELINE(point, point), DISTANCE(point, point, unit), BUFFER(point, distance, unit), INTERSECTS(a, b), and
// AREA / PERIMETER of a shape. A point is written as text, WKT ("POINT (-122.33 47.6)"), the form a geometry column holds; distances are along the surface of the Earth, in metres unless a
// unit is given ("m", "km", "mi", "ft"). The geometry work is lib/geo/geometry.ts.
import { area as geoArea, buffer, haversine, parseGeometry, perimeter, pointInGeometry, toWkt, type Geometry, type Position } from "../../geo/geometry";
import { isBlank, toNumber } from "../values";
import { Fn, finite, text } from "./shared";

const UNIT_METRES: Record<string, number> = { m: 1, meters: 1, metres: 1, km: 1000, kilometers: 1000, kilometres: 1000, mi: 1609.344, miles: 1609.344, ft: 0.3048, feet: 0.3048 };
const unit = (v: unknown): number | null => (v === undefined || isBlank(v) ? 1 : (UNIT_METRES[text(v).trim().toLowerCase()] ?? null));
const geometryOf = (v: unknown): Geometry | null => (isBlank(v) ? null : parseGeometry(v));
const pointOf = (v: unknown): Position | null => {
  const g = geometryOf(v);
  return g?.type === "Point" ? g.coordinates : null;
};

const segments = (g: Geometry): [Position, Position][] => {
  const ring = (points: Position[]): [Position, Position][] => points.slice(1).map((p, i) => [points[i], p]);
  switch (g.type) {
    case "LineString":
      return ring(g.coordinates);
    case "Polygon":
      return g.coordinates.flatMap(ring);
    case "MultiPolygon":
      return g.coordinates.flatMap((poly) => poly.flatMap(ring));
    default:
      return [];
  }
};
const vertices = (g: Geometry): Position[] => (g.type === "Point" ? [g.coordinates] : g.type === "MultiPoint" || g.type === "LineString" ? g.coordinates : g.type === "Polygon" ? g.coordinates.flat() : g.coordinates.flat(2));

/** Whether two line segments cross or touch (planar, on the longitude and latitude as coordinates, which holds for shapes that do not span half the Earth). */
function segmentsMeet(a: [Position, Position], b: [Position, Position]): boolean {
  const orient = (p: Position, q: Position, r: Position): number => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  const onSegment = (p: Position, q: Position, r: Position): boolean => Math.min(p[0], r[0]) <= q[0] && q[0] <= Math.max(p[0], r[0]) && Math.min(p[1], r[1]) <= q[1] && q[1] <= Math.max(p[1], r[1]);
  const o1 = orient(a[0], a[1], b[0]);
  const o2 = orient(a[0], a[1], b[1]);
  const o3 = orient(b[0], b[1], a[0]);
  const o4 = orient(b[0], b[1], a[1]);
  if (o1 !== o2 && o3 !== o4) return true;
  return (o1 === 0 && onSegment(a[0], b[0], a[1])) || (o2 === 0 && onSegment(a[0], b[1], a[1])) || (o3 === 0 && onSegment(b[0], a[0], b[1])) || (o4 === 0 && onSegment(b[0], a[1], b[1]));
}

/** Whether two geometries share any point: a point in a shape, two points that are the same, crossing lines or edges, or one shape wholly inside another. */
export function geometriesIntersect(a: Geometry, b: Geometry): boolean {
  const areaLike = (g: Geometry) => g.type === "Polygon" || g.type === "MultiPolygon";
  for (const [x, y] of [[a, b], [b, a]] as const) {
    if (areaLike(y) && vertices(x).some((p) => pointInGeometry(p, y))) return true;
  }
  const pa = vertices(a);
  const pb = vertices(b);
  if ((a.type === "Point" || a.type === "MultiPoint") && (b.type === "Point" || b.type === "MultiPoint")) return pa.some((p) => pb.some((q) => p[0] === q[0] && p[1] === q[1]));
  const sa = segments(a);
  const sb = segments(b);
  return sa.some((s) => sb.some((t) => segmentsMeet(s, t)));
}

export const SPATIAL_FUNCTIONS: Record<string, Fn> = {
  MAKEPOINT: (a) => {
    const lat = toNumber(a[0]);
    const lon = toNumber(a[1]);
    return lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180 ? null : toWkt({ type: "Point", coordinates: [lon, lat] });
  },
  MAKELINE: (a) => {
    const p = pointOf(a[0]);
    const q = pointOf(a[1]);
    return p && q ? toWkt({ type: "LineString", coordinates: [p, q] }) : null;
  },
  DISTANCE: (a) => {
    const p = pointOf(a[0]);
    const q = pointOf(a[1]);
    const u = unit(a[2]);
    return p && q && u !== null ? finite(haversine(p[0], p[1], q[0], q[1]) / u) : null;
  },
  BUFFER: (a) => {
    const p = pointOf(a[0]);
    const d = toNumber(a[1]);
    const u = unit(a[2]);
    return p && d !== null && d > 0 && u !== null ? toWkt(buffer(p[0], p[1], d * u)) : null;
  },
  INTERSECTS: (a) => {
    const g = geometryOf(a[0]);
    const h = geometryOf(a[1]);
    return g && h ? geometriesIntersect(g, h) : null;
  },
  AREA: (a) => {
    const g = geometryOf(a[0]);
    const u = unit(a[1]);
    const how = isBlank(a[2]) ? "sphere" : text(a[2]).trim().toLowerCase();
    if (how !== "sphere" && how !== "flat") return null;
    return g && u !== null && (g.type === "Polygon" || g.type === "MultiPolygon") ? finite(geoArea(g, { surface: how }) / (u * u)) : null;
  },
  PERIMETER: (a) => {
    const g = geometryOf(a[0]);
    const u = unit(a[1]);
    const rings = isBlank(a[2]) ? "all" : text(a[2]).trim().toLowerCase();
    if (rings !== "all" && rings !== "outer") return null;
    return g && u !== null && (g.type === "Polygon" || g.type === "MultiPolygon") ? finite(perimeter(g, { rings }) / u) : null;
  },
};
