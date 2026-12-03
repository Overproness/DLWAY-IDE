// Dissolve: the union of polygons as one shape (counties into a state, sales areas into a region). Works on the plane of the coordinates, which is right for shapes smaller than a continent. The method is the
// usual overlay one: cut every edge where it meets another polygon's edge, drop the pieces that lie inside another polygon, cancel the pieces two polygons share from opposite sides (the border between them),
// and join what is left into rings. Rings that turn the other way are holes. A shared border is found whether the two polygons use the same corner points or not.
import type { Geometry, Position } from "./geometry";

type Ring = Position[];
type Poly = Ring[];

const QUANT = 1e9;
const q = (v: number): number => Math.round(v * QUANT) / QUANT;
const key = (p: Position): string => `${q(p[0])},${q(p[1])}`;

/** Twice the signed area of a ring (positive when it runs counter-clockwise). */
function signedArea(ring: readonly Position[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    s += x1 * y2 - x2 * y1;
  }
  return s;
}

function openRing(ring: readonly Position[]): Ring {
  const out = ring.map((p): Position => [q(p[0]), q(p[1])]);
  if (out.length > 1 && key(out[0]) === key(out[out.length - 1])) out.pop();
  // Repeated corner points do nothing.
  return out.filter((p, i) => i === 0 || key(p) !== key(out[i - 1]));
}

/** Every polygon of the shapes, outer ring counter-clockwise and holes clockwise, without the repeated last point. */
function polygonsOf(shapes: readonly Geometry[]): Poly[] {
  const out: Poly[] = [];
  const add = (rings: Position[][]): void => {
    const cleaned = rings.map(openRing).filter((r) => r.length >= 3);
    if (cleaned.length === 0) return;
    out.push(cleaned.map((r, i) => ((signedArea(r) > 0) === (i === 0) ? r : [...r].reverse())));
  };
  for (const g of shapes) {
    if (g.type === "Polygon") add(g.coordinates);
    else if (g.type === "MultiPolygon") g.coordinates.forEach(add);
  }
  return out.filter((p) => Math.abs(signedArea(p[0])) > 0);
}

interface Edge {
  a: Position;
  b: Position;
  polygon: number;
}

const bboxOfEdge = (e: Edge): [number, number, number, number] => [Math.min(e.a[0], e.b[0]), Math.min(e.a[1], e.b[1]), Math.max(e.a[0], e.b[0]), Math.max(e.a[1], e.b[1])];

/** Where along segment p→r the segment s→t meets it (as fractions of each), or null. Collinear overlaps are reported as the fractions of s and t on p→r. */
function meets(p: Position, r: Position, s: Position, t: Position): { on1: number[]; on2: number[] } | null {
  const d1 = [r[0] - p[0], r[1] - p[1]];
  const d2 = [t[0] - s[0], t[1] - s[1]];
  const denom = d1[0] * d2[1] - d1[1] * d2[0];
  const sp = [s[0] - p[0], s[1] - p[1]];
  const scale = Math.hypot(d1[0], d1[1]) * Math.hypot(d2[0], d2[1]);
  if (Math.abs(denom) <= 1e-12 * scale) {
    // Parallel: only collinear segments touch.
    const cross = sp[0] * d1[1] - sp[1] * d1[0];
    if (Math.abs(cross) > 1e-9 * Math.hypot(d1[0], d1[1]) * Math.max(1, Math.hypot(sp[0], sp[1]))) return null;
    const len2 = d1[0] * d1[0] + d1[1] * d1[1];
    const along = (pt: Position): number => ((pt[0] - p[0]) * d1[0] + (pt[1] - p[1]) * d1[1]) / len2;
    const ts = along(s);
    const tt = along(t);
    const on1 = [ts, tt].filter((v) => v > 1e-12 && v < 1 - 1e-12);
    const len2b = d2[0] * d2[0] + d2[1] * d2[1];
    const alongB = (pt: Position): number => ((pt[0] - s[0]) * d2[0] + (pt[1] - s[1]) * d2[1]) / len2b;
    const on2 = [alongB(p), alongB(r)].filter((v) => v > 1e-12 && v < 1 - 1e-12);
    return on1.length || on2.length ? { on1, on2 } : null;
  }
  const u = (sp[0] * d1[1] - sp[1] * d1[0]) / denom;
  const tpar = (sp[0] * d2[1] - sp[1] * d2[0]) / denom;
  const eps = 1e-12;
  if (tpar < -eps || tpar > 1 + eps || u < -eps || u > 1 + eps) return null;
  const on1 = tpar > eps && tpar < 1 - eps ? [tpar] : [];
  const on2 = u > eps && u < 1 - eps ? [u] : [];
  return on1.length || on2.length ? { on1, on2 } : null;
}

/** Whether a point is strictly inside a polygon (on its boundary is not inside). */
function strictlyInside(pt: Position, poly: Poly): boolean {
  let inside = false;
  for (const ring of poly) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      // On the boundary: not strictly inside.
      const cross = (b[0] - a[0]) * (pt[1] - a[1]) - (b[1] - a[1]) * (pt[0] - a[0]);
      if (Math.abs(cross) < 1e-12 * Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1])) && pt[0] >= Math.min(a[0], b[0]) - 1e-12 && pt[0] <= Math.max(a[0], b[0]) + 1e-12 && pt[1] >= Math.min(a[1], b[1]) - 1e-12 && pt[1] <= Math.max(a[1], b[1]) + 1e-12) return false;
      if (a[1] > pt[1] !== b[1] > pt[1] && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
  }
  return inside;
}

const inRing = (pt: Position, ring: readonly Position[]): boolean => strictlyInside(pt, [[...ring]]);

/** The union of the polygons in `shapes` as one shape: a Polygon, a MultiPolygon, or null when there is no polygon. */
export function dissolve(shapes: readonly Geometry[]): Geometry | null {
  const polys = polygonsOf(shapes);
  if (polys.length === 0) return null;
  if (polys.length === 1) return { type: "Polygon", coordinates: polys[0].map((r) => [...r, r[0]]) };

  // Every edge of every ring, with the polygon it belongs to.
  const edges: Edge[] = [];
  polys.forEach((poly, polygon) => poly.forEach((ring) => ring.forEach((a, i) => edges.push({ a, b: ring[(i + 1) % ring.length], polygon }))));
  const boxes = edges.map(bboxOfEdge);
  const cuts: number[][] = edges.map(() => []);

  // A grid over the edges, so that only edges in the same cells are tested against each other.
  const all = boxes.reduce((acc, b) => [Math.min(acc[0], b[0]), Math.min(acc[1], b[1]), Math.max(acc[2], b[2]), Math.max(acc[3], b[3])], [Infinity, Infinity, -Infinity, -Infinity]);
  const side = Math.max(1, Math.ceil(Math.sqrt(edges.length)));
  const cellW = (all[2] - all[0]) / side || 1;
  const cellH = (all[3] - all[1]) / side || 1;
  const cells = new Map<number, number[]>();
  const cellsOf = (b: number[]): number[] => {
    const x0 = Math.max(0, Math.min(side - 1, Math.floor((b[0] - all[0]) / cellW)));
    const x1 = Math.max(0, Math.min(side - 1, Math.floor((b[2] - all[0]) / cellW)));
    const y0 = Math.max(0, Math.min(side - 1, Math.floor((b[1] - all[1]) / cellH)));
    const y1 = Math.max(0, Math.min(side - 1, Math.floor((b[3] - all[1]) / cellH)));
    const out: number[] = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(y * side + x);
    return out;
  };
  edges.forEach((_, i) => {
    for (const c of cellsOf(boxes[i])) {
      const list = cells.get(c);
      if (list) list.push(i);
      else cells.set(c, [i]);
    }
  });
  const tested = new Set<number>();
  edges.forEach((e, i) => {
    for (const c of cellsOf(boxes[i])) {
      for (const j of cells.get(c) ?? []) {
        if (j <= i || edges[j].polygon === e.polygon) continue;
        const pair = i * edges.length + j;
        if (tested.has(pair)) continue;
        tested.add(pair);
        const bi = boxes[i];
        const bj = boxes[j];
        if (bi[2] < bj[0] - 1e-12 || bj[2] < bi[0] - 1e-12 || bi[3] < bj[1] - 1e-12 || bj[3] < bi[1] - 1e-12) continue;
        const hit = meets(e.a, e.b, edges[j].a, edges[j].b);
        if (hit) {
          cuts[i].push(...hit.on1);
          cuts[j].push(...hit.on2);
        }
      }
    }
  });

  // The pieces: each edge cut at its meeting points.
  interface Piece {
    a: Position;
    b: Position;
    polygon: number;
  }
  const pieces: Piece[] = [];
  edges.forEach((e, i) => {
    const ts = [0, ...[...new Set(cuts[i].map((t) => Math.round(t * 1e12) / 1e12))].sort((x, y) => x - y), 1];
    const point = (t: number): Position => (t === 0 ? e.a : t === 1 ? e.b : [q(e.a[0] + (e.b[0] - e.a[0]) * t), q(e.a[1] + (e.b[1] - e.a[1]) * t)]);
    for (let k = 0; k + 1 < ts.length; k++) {
      const a = point(ts[k]);
      const b = point(ts[k + 1]);
      if (key(a) !== key(b)) pieces.push({ a, b, polygon: e.polygon });
    }
  });

  // Keep a piece when it is not inside another polygon; of pieces that coincide, keep one; pieces that two polygons share from opposite sides cancel.
  const directed = new Map<string, Piece>();
  for (const piece of pieces) {
    const mid: Position = [(piece.a[0] + piece.b[0]) / 2, (piece.a[1] + piece.b[1]) / 2];
    if (polys.some((poly, index) => index !== piece.polygon && strictlyInside(mid, poly))) continue;
    const k = `${key(piece.a)}>${key(piece.b)}`;
    if (!directed.has(k)) directed.set(k, piece);
  }
  const kept = [...directed.entries()].filter(([k, piece]) => !directed.has(`${key(piece.b)}>${key(piece.a)}`)).map(([, piece]) => piece);

  // Join the pieces into rings, turning as far left as possible at a corner so that polygons that only touch at a corner stay separate rings.
  const outgoing = new Map<string, Piece[]>();
  for (const piece of kept) {
    const list = outgoing.get(key(piece.a));
    if (list) list.push(piece);
    else outgoing.set(key(piece.a), [piece]);
  }
  const used = new Set<Piece>();
  const rings: Ring[] = [];
  for (const start of kept) {
    if (used.has(start)) continue;
    const ring: Ring = [];
    let at: Piece | undefined = start;
    let guard = 0;
    while (at && !used.has(at) && guard++ <= kept.length) {
      used.add(at);
      ring.push(at.a);
      const options: Piece[] = (outgoing.get(key(at.b)) ?? []).filter((p) => !used.has(p) || p === start);
      if (options.length <= 1) at = options[0];
      else {
        const [dx, dy] = [at.b[0] - at.a[0], at.b[1] - at.a[1]];
        at = options.reduce((best, p) => {
          const turn = (piece: Piece): number => Math.atan2(dx * (piece.b[1] - piece.a[1]) - dy * (piece.b[0] - piece.a[0]), dx * (piece.b[0] - piece.a[0]) + dy * (piece.b[1] - piece.a[1]));
          return turn(p) > turn(best) ? p : best;
        });
      }
      if (at === start) break;
    }
    if (ring.length >= 3) rings.push(ring);
  }

  const outers = rings.filter((r) => signedArea(r) > 0);
  const holes = rings.filter((r) => signedArea(r) < 0);
  if (outers.length === 0) return null;
  const closed = (r: Ring): Ring => [...r, r[0]];
  const members: Poly[] = outers.map((r) => [closed(r)]);
  for (const hole of holes) {
    // A hole belongs to the smallest outer ring that contains it.
    const inside = outers.map((r, i) => ({ i, area: Math.abs(signedArea(r)), has: inRing(hole[0], r) || hole.some((p) => inRing(p, r)) })).filter((c) => c.has).sort((a, b) => a.area - b.area)[0];
    if (inside) members[inside.i].push(closed([...hole]));
  }
  return members.length === 1 ? { type: "Polygon", coordinates: members[0] } : { type: "MultiPolygon", coordinates: members };
}
