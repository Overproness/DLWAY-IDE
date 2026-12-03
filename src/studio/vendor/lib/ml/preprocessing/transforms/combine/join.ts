import { bounds, centroid, haversine, parseGeometry, pointInGeometry, type Geometry } from "../../../../geo/geometry";
import type { Transform, DataFrame, TransformResult, Column, CellValue } from "../../types";
import { registerTransform } from "../../registry";
import { joinManualRenames } from "../../recordParam";
import { levenshtein, jaroWinkler } from "../../stringDistance";

export interface KeyPair {
  left: string;
  right: string;
}

export type JoinType = "inner" | "left" | "right" | "outer" | "anti_left" | "anti_right";
export type ConflictStrategy = "suffix_both" | "prefer_left" | "prefer_right" | "manual";
export type FuzzyMethod = "levenshtein" | "jaro_winkler";
/** How rows find partners: equal keys (the usual join), a value inside a range of the other table (a promotion's dates, a price band, a record valid from-to), or the nearest value before / after / around (the rate in force on a date). */
export type MatchMode = "equal" | "range" | "asof" | "position" | "spatial";

export interface MatchConfig {
  mode: MatchMode;
  rangeValue: string;
  rangeLow: string;
  rangeHigh: string;
  rangeLowInclusive: boolean;
  rangeHighInclusive: boolean;
  rangeMultiple: "all" | "first" | "error";
  asofLeft: string;
  asofRight: string;
  asofDirection: "backward" | "forward" | "nearest";
  asofTolerance: number;
  asofAllowExact: boolean;
  /** Spatial: "within" pairs a point (the left table's latitude and longitude) with the polygon that contains it; "nearest" with the closest right place; "distance" with every right place within `spatialKm`. */
  spatialPredicate: "within" | "nearest" | "distance";
  spatialLat: string;
  spatialLon: string;
  /** The right column holding a polygon or point (WKT or GeoJSON text). Empty: the right places are points in `spatialRightLat` and `spatialRightLon`. */
  spatialGeometry: string;
  spatialRightLat: string;
  spatialRightLon: string;
  /** "distance": how far, in kilometres. "nearest": the furthest a match may be (0 = no limit). */
  spatialKm: number;
  /** A column to add with the distance in kilometres from the left point to the place it was paired with (empty = none). */
  spatialDistanceColumn: string;
}

interface Params extends Partial<Omit<MatchConfig, "mode">> {
  matchMode?: MatchMode;
  keyPairs: KeyPair[];
  joinType: JoinType;
  fuzzyMatch: boolean;
  /** levenshtein: max edit distance (integer, lower = stricter). jaro_winkler: min similarity
   *  0–1 (higher = stricter). The node form swaps the slider's range/label based on fuzzyMethod. */
  fuzzyThreshold: number;
  fuzzyMethod: FuzzyMethod;
  /** A column to add with how alike the two keys were, 0–1 (1 for an exact match); empty for none. Fuzzy joins only. */
  fuzzyScoreColumn?: string;
  /** Words rewritten on both sides before keys are compared, one per line as `from => to` ("St => Street", "Inc. => Incorporated"). Fuzzy joins only. */
  fuzzyTransformations?: string;
  columnConflictResolution: ConflictStrategy;
  /** Used when columnConflictResolution === "manual". Keyed by "{originalName}_{left|right}" —
   *  the same name the suffix_both strategy would have generated — so "manual" reads as
   *  "suffix_both, but you can override any of the generated names" rather than a separate
   *  free-form renaming scheme. */
  manualRenames: Record<string, string>;
}

interface RightIndex {
  rightColumns: Column[];
  rightRowCount: number;
  /** composite key -> right row indices (a right key may match multiple rows). */
  exactIndex: Map<string, number[]>;
}

interface State {
  match: MatchConfig;
  rightColumns: Column[];
  rightRowCount: number;
  exactIndexEntries: [string, number[]][];
  keyPairs: KeyPair[];
  joinType: JoinType;
  fuzzyMatch: boolean;
  fuzzyThreshold: number;
  fuzzyMethod: FuzzyMethod;
  fuzzyScoreColumn?: string;
  /** The rewrites applied to keys before they are compared, as [from, to] pairs. */
  fuzzyRewrites?: [string, string][];
  columnConflictResolution: ConflictStrategy;
  manualRenames: Record<string, string>;
  /** Unique right keys, capped — used to bound the fuzzy fallback scan (O(n*m) on this set only). */
  fuzzyKeyCandidates: string[];
}

/** Fuzzy match is O(n_left * min(unique_right_keys, cap)) — this cap keeps that bounded on large
 *  secondary datasets, at the cost of skipping fuzzy matching against the tail of a very
 *  high-cardinality key column. Documented limitation (PLAN 3.2). */
const FUZZY_CANDIDATE_CAP = 3000;

// A control character is vanishingly unlikely to appear in real key values — used to separate
// composite-key parts so multi-column keys can't collide across field boundaries, e.g.
// ["ab","c"] vs ["a","bc"] would otherwise both stringify to the same plain-concatenated key.
const KEY_PART_SEPARATOR = String.fromCharCode(1);

/** The key of a row, or null when any of its key cells is empty (nothing, or an empty text): a blank key never matches another, as NULL = NULL is not true in the
 *  database that runs this join on a large table, and a join that paired every empty cell with every other would only multiply rows. */
function compositeKey(row: Record<string, CellValue>, keys: string[]): string | null {
  if (keys.some((k) => row[k] === null || row[k] === undefined || row[k] === "")) return null;
  return keys.map((k) => String(row[k])).join(KEY_PART_SEPARATOR);
}

function columnsToRecords(columns: Column[], rowCount: number): Record<string, CellValue>[] {
  const rows: Record<string, CellValue>[] = Array.from({ length: rowCount }, () => ({}));
  for (const col of columns) {
    for (let i = 0; i < rowCount; i++) rows[i][col.name] = col.values[i];
  }
  return rows;
}

/** A transformation table: the lines `from => to` of a box of text, as pairs. A line without an arrow is ignored. */
export function parseRewrites(text: string | undefined): [string, string][] {
  return (text ?? "")
    .split(/\r?\n/)
    .map((line) => line.split("=>"))
    .filter((parts) => parts.length === 2 && parts[0].trim() !== "")
    .map(([from, to]) => [from.trim(), to.trim()] as [string, string]);
}

/** A key with the words of the transformation table swapped (whole words, any case), so "Acme Inc." and "Acme Incorporated" are the same before they are compared. */
export function rewriteKey(key: string, rewrites: readonly [string, string][] | undefined): string {
  if (!rewrites || rewrites.length === 0) return key;
  let out = key;
  for (const [from, to] of rewrites) {
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, "giu"), (_m, lead: string) => `${lead}${to}`);
  }
  return out;
}

function buildRightIndex(rightDf: DataFrame, rightKeys: string[], rewrites?: [string, string][]): RightIndex {
  const rightRows = columnsToRecords(rightDf.columns, rightDf.rowCount);
  const exactIndex = new Map<string, number[]>();
  rightRows.forEach((row, i) => {
    const raw = compositeKey(row, rightKeys);
    const key = raw === null ? null : rewriteKey(raw, rewrites);
    if (key === null) return;
    const bucket = exactIndex.get(key);
    if (bucket) bucket.push(i);
    else exactIndex.set(key, [i]);
  });
  return { rightColumns: rightDf.columns, rightRowCount: rightDf.rowCount, exactIndex };
}

function resolveColumnName(
  name: string,
  side: "left" | "right",
  leftNames: Set<string>,
  rightNames: Set<string>,
  strategy: ConflictStrategy,
  manualRenames: Record<string, string>,
): string | null {
  const collides = leftNames.has(name) && rightNames.has(name);
  if (!collides) return name;
  if (strategy === "prefer_left") return side === "left" ? name : null;
  if (strategy === "prefer_right") return side === "right" ? name : null;
  const suffixed = `${name}_${side}`;
  if (strategy === "manual") return manualRenames[suffixed] || suffixed;
  return suffixed; // suffix_both
}

/** True when `a`/`b` are close enough under the configured fuzzy method. Levenshtein and
 *  Jaro-Winkler point in opposite directions (distance vs. similarity), so the threshold
 *  comparison flips accordingly. */
function fuzzyIsMatch(a: string, b: string, method: FuzzyMethod, threshold: number): boolean {
  return method === "jaro_winkler" ? jaroWinkler(a, b) >= threshold : levenshtein(a, b) <= threshold;
}

/** Higher is better regardless of method — lets findMatches pick the single best candidate with
 *  one comparison operator instead of branching on method at every comparison. */
function fuzzyScore(a: string, b: string, method: FuzzyMethod): number {
  return method === "jaro_winkler" ? jaroWinkler(a, b) : -levenshtein(a, b);
}

/** How alike two keys are as a share, 0–1: 1 is identical. Edit distance counts as the part of the longer key that did not have to change. */
export function fuzzySimilarity(a: string, b: string, method: FuzzyMethod): number {
  if (a === b) return 1;
  if (method === "jaro_winkler") return jaroWinkler(a, b);
  const longest = Math.max(a.length, b.length);
  return longest === 0 ? 1 : Math.max(0, 1 - levenshtein(a, b) / longest);
}

/** What a cell is as a point on a line: a number as it is, a date (ISO text, a date, or milliseconds in a date column) in days, numeric text as a number. null when it is neither. */
export function comparable(v: CellValue, type: string): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "boolean") return null;
  if (typeof v === "number") return Number.isFinite(v) ? (type === "datetime" ? v / 86_400_000 : v) : null;
  const text = String(v).trim();
  if (/^-?\d+(\.\d+)?$/.test(text) && text.length !== 8) return Number(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(text);
  if (iso) return Date.UTC(+iso[1], +iso[2] - 1, +iso[3], +(iso[4] ?? 0), +(iso[5] ?? 0), +(iso[6] ?? 0)) / 86_400_000;
  const n = Number(text.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

const DEFAULT_MATCH: MatchConfig = { mode: "equal", rangeValue: "", rangeLow: "", rangeHigh: "", rangeLowInclusive: true, rangeHighInclusive: true, rangeMultiple: "all", asofLeft: "", asofRight: "", asofDirection: "backward", asofTolerance: 0, asofAllowExact: true, spatialPredicate: "within", spatialLat: "", spatialLon: "", spatialGeometry: "", spatialRightLat: "", spatialRightLon: "", spatialKm: 0, spatialDistanceColumn: "" };

function matchConfigOf(p: Params): MatchConfig {
  return {
    mode: p.matchMode ?? "equal",
    rangeValue: p.rangeValue ?? "",
    rangeLow: p.rangeLow ?? "",
    rangeHigh: p.rangeHigh ?? "",
    rangeLowInclusive: p.rangeLowInclusive !== false,
    rangeHighInclusive: p.rangeHighInclusive !== false,
    rangeMultiple: p.rangeMultiple ?? "all",
    asofLeft: p.asofLeft ?? "",
    asofRight: p.asofRight ?? "",
    asofDirection: p.asofDirection ?? "backward",
    asofTolerance: Number(p.asofTolerance ?? 0) || 0,
    asofAllowExact: p.asofAllowExact !== false,
    spatialPredicate: p.spatialPredicate ?? "within",
    spatialLat: p.spatialLat ?? "",
    spatialLon: p.spatialLon ?? "",
    spatialGeometry: p.spatialGeometry ?? "",
    spatialRightLat: p.spatialRightLat ?? "",
    spatialRightLon: p.spatialRightLon ?? "",
    spatialKm: Number(p.spatialKm ?? 0) || 0,
    spatialDistanceColumn: p.spatialDistanceColumn ?? "",
  };
}

const finite = (v: CellValue): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
};

/** The right places as shapes, once: a polygon or point from a geometry column, or a point from two number columns. */
function rightPlaces(m: MatchConfig, rightRows: Record<string, CellValue>[]): ({ geometry: Geometry; box: [number, number, number, number] | null } | null)[] {
  return rightRows.map((row) => {
    let geometry: Geometry | null = null;
    if (m.spatialGeometry) geometry = parseGeometry(row[m.spatialGeometry]);
    else {
      const lat = finite(row[m.spatialRightLat]);
      const lon = finite(row[m.spatialRightLon]);
      if (lat !== null && lon !== null) geometry = { type: "Point", coordinates: [lon, lat] };
    }
    return geometry ? { geometry, box: bounds(geometry) } : null;
  });
}

/** The distance in metres from a point to a place: to a point or to the nearest corner or edge of a shape (corners only: shapes in a join are regions the point is in or near). */
function distanceTo(lon: number, lat: number, place: Geometry): number {
  if (place.type === "Point") return haversine(lon, lat, place.coordinates[0], place.coordinates[1]);
  const c = centroid(place);
  if (pointInGeometry([lon, lat], place)) return 0;
  const corners: [number, number][] = place.type === "MultiPoint" || place.type === "LineString" ? place.coordinates : place.type === "Polygon" ? place.coordinates.flat() : place.coordinates.flat(2);
  const best = corners.reduce((d, p) => Math.min(d, haversine(lon, lat, p[0], p[1])), Infinity);
  return Number.isFinite(best) ? best : c ? haversine(lon, lat, c[0], c[1]) : Infinity;
}

/** A matcher for the right table's rows under a range or as-of rule: the right rows a left row pairs with. */
function buildPositionalMatcher(m: MatchConfig, left: DataFrame, right: Column[], rightRows: Record<string, CellValue>[], leftKeys: string[], rightKeys: string[]): (leftRow: Record<string, CellValue>, index: number) => number[] {
  // By position: the first row with the first, the second with the second (a column append).
  if (m.mode === "position") return (_row, index) => (index < rightRows.length ? [index] : []);
  if (m.mode === "spatial") {
    const places = rightPlaces(m, rightRows);
    return (row, index) => {
      const lat = finite(row[m.spatialLat]);
      const lon = finite(row[m.spatialLon]);
      if (lat === null || lon === null) return [];
      if (m.spatialPredicate === "within") {
        const hits: number[] = [];
        places.forEach((place, i) => {
          if (!place || (place.box && (lon < place.box[0] || lon > place.box[2] || lat < place.box[1] || lat > place.box[3]))) return;
          if (pointInGeometry([lon, lat], place.geometry)) hits.push(i);
        });
        return hits;
      }
      const limit = m.spatialKm > 0 ? m.spatialKm * 1000 : Infinity;
      const ranked: { i: number; d: number }[] = [];
      places.forEach((place, i) => {
        if (!place) return;
        const d = distanceTo(lon, lat, place.geometry);
        if (d <= limit) ranked.push({ i, d });
      });
      ranked.sort((a, b) => a.d - b.d || a.i - b.i);
      if (m.spatialPredicate === "nearest") return ranked.length ? [ranked[0].i] : [];
      return ranked.map((r) => r.i);
    };
  }
  const leftType = (name: string): string => left.columns.find((c) => c.name === name)?.type ?? "float64";
  const rightType = (name: string): string => right.find((c) => c.name === name)?.type ?? "float64";
  // The right rows, by equal keys first (all of them in one bucket when there are none).
  const buckets = new Map<string, number[]>();
  rightRows.forEach((row, i) => {
    const key = rightKeys.length ? compositeKey(row, rightKeys) : "";
    if (key === null) return;
    const b = buckets.get(key);
    if (b) b.push(i);
    else buckets.set(key, [i]);
  });
  const keyOf = (row: Record<string, CellValue>): string | null => (leftKeys.length ? compositeKey(row, leftKeys) : "");

  if (m.mode === "range") {
    const lowType = rightType(m.rangeLow);
    const highType = rightType(m.rangeHigh);
    const valueType = leftType(m.rangeValue);
    const entries = new Map<string, { low: number; high: number; i: number }[]>();
    for (const [key, ids] of buckets) {
      const list = ids.map((i) => ({ low: m.rangeLow ? (comparable(rightRows[i][m.rangeLow], lowType) ?? -Infinity) : -Infinity, high: m.rangeHigh ? (comparable(rightRows[i][m.rangeHigh], highType) ?? Infinity) : Infinity, i }));
      list.sort((a, b) => a.low - b.low || a.i - b.i);
      entries.set(key, list);
    }
    return (row) => {
      const key = keyOf(row);
      const v = comparable(row[m.rangeValue], valueType);
      if (key === null || v === null) return [];
      const out: number[] = [];
      for (const e of entries.get(key) ?? []) {
        if (e.low > v) break;
        const lowOk = m.rangeLowInclusive ? e.low <= v : e.low < v;
        const highOk = m.rangeHighInclusive ? v <= e.high : v < e.high;
        if (lowOk && highOk) out.push(e.i);
      }
      if (out.length > 1 && m.rangeMultiple === "first") return [out[0]];
      if (out.length > 1 && m.rangeMultiple === "error") throw new Error(`A value matches more than one range (${out.length} rows of the other table): the ranges overlap.`);
      return out;
    };
  }

  const rType = rightType(m.asofRight);
  const lType = leftType(m.asofLeft);
  const sorted = new Map<string, { at: number; i: number }[]>();
  for (const [key, ids] of buckets) {
    const list = ids.map((i) => ({ at: comparable(rightRows[i][m.asofRight], rType), i })).filter((e): e is { at: number; i: number } => e.at !== null);
    list.sort((a, b) => a.at - b.at || a.i - b.i);
    sorted.set(key, list);
  }
  return (row) => {
    const key = keyOf(row);
    const v = comparable(row[m.asofLeft], lType);
    const list = key === null ? undefined : sorted.get(key);
    if (v === null || !list || list.length === 0) return [];
    // Position of the first entry greater than (or, when exact matches are not wanted, not less than) v.
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].at <= v) lo = mid + 1;
      else hi = mid;
    }
    const exact = list.filter((e) => e.at === v);
    // `backward` is the last entry at or before v; `forward` the first at or after.
    let back = lo - 1;
    if (!m.asofAllowExact) while (back >= 0 && list[back].at === v) back--;
    let fwd = lo;
    if (m.asofAllowExact && exact.length > 0) fwd = lo - exact.length;
    const b = back >= 0 ? list[back] : null;
    const f = fwd < list.length ? list[fwd] : null;
    let pick: { at: number; i: number } | null;
    if (m.asofDirection === "backward") pick = b;
    else if (m.asofDirection === "forward") pick = f;
    else if (b && f) pick = v - b.at <= f.at - v ? b : f;
    else pick = b ?? f;
    if (!pick) return [];
    if (m.asofTolerance > 0 && Math.abs(v - pick.at) > m.asofTolerance) return [];
    return [pick.i];
  };
}

const join: Transform<Params, State> = {
  id: "join",
  name: "Join",
  category: "combine",
  priority: 9,
  description: "Combine two connected nodes on matching key column(s).",
  workerRequired: false,
  trainingOnly: false,
  multiInput: true,
  paramsSchema: {
    properties: {
      matchMode: {
        type: "select", label: "Match rows by", default: "equal", enum: ["equal", "range", "asof"],
        options: [
          { value: "equal", label: "Equal keys", hint: "The usual join" },
          { value: "range", label: "A value inside a range", hint: "An order date between a promotion's start and end, a price inside a band" },
          { value: "asof", label: "The nearest value", hint: "The rate in force on the day: the last one before, the first one after, or the closest" },
          { value: "position", label: "Row position", hint: "The first row with the first, the second with the second: two tables side by side" },
        ],
      },
      keyPairs: { type: "keyPairs", label: "Join keys", required: true },
      joinType: {
        type: "select", label: "Join type", default: "inner",
        enum: ["inner", "left", "right", "outer", "anti_left", "anti_right"],
        options: [
          { value: "inner", label: "Only rows that match" },
          { value: "left", label: "All rows of the first table" },
          { value: "right", label: "All rows of the second table" },
          { value: "outer", label: "All rows of both tables" },
          { value: "anti_left", label: "Rows of the first table with no match" },
          { value: "anti_right", label: "Rows of the second table with no match" },
        ],
      },
      rangeValue: { type: "string", label: "Left column that has the value", default: "", visibleWhen: { field: "matchMode", in: ["range"] } },
      rangeLow: { type: "string", label: "Right column that starts the range (empty: no lower end)", default: "", visibleWhen: { field: "matchMode", in: ["range"] } },
      rangeHigh: { type: "string", label: "Right column that ends the range (empty: no upper end)", default: "", visibleWhen: { field: "matchMode", in: ["range"] } },
      rangeLowInclusive: { type: "boolean", label: "The start is inside the range", default: true, visibleWhen: { field: "matchMode", in: ["range"] } },
      rangeHighInclusive: { type: "boolean", label: "The end is inside the range", default: true, visibleWhen: { field: "matchMode", in: ["range"] } },
      rangeMultiple: { type: "select", label: "A value in several ranges", default: "all", enum: ["all", "first", "error"], options: [{ value: "all", label: "Pairs with each" }, { value: "first", label: "Pairs with the first" }, { value: "error", label: "Is an error" }], visibleWhen: { field: "matchMode", in: ["range"] } },
      asofLeft: { type: "string", label: "Left column (the value to look up)", default: "", visibleWhen: { field: "matchMode", in: ["asof"] } },
      asofRight: { type: "string", label: "Right column (the values to find it among)", default: "", visibleWhen: { field: "matchMode", in: ["asof"] } },
      asofDirection: { type: "select", label: "Take the value that is", default: "backward", enum: ["backward", "forward", "nearest"], options: [{ value: "backward", label: "On or before" }, { value: "forward", label: "On or after" }, { value: "nearest", label: "Nearest" }], visibleWhen: { field: "matchMode", in: ["asof"] } },
      asofTolerance: { type: "number", label: "No further away than (0 = no limit; days for dates)", default: 0, minimum: 0, visibleWhen: { field: "matchMode", in: ["asof"] } },
      asofAllowExact: { type: "boolean", label: "An equal value counts", default: true, visibleWhen: { field: "matchMode", in: ["asof"] } },
      spatialPredicate: { type: "select", label: "Pair a point with", default: "within", enum: ["within", "nearest", "distance"], options: [{ value: "within", label: "The area it is inside" }, { value: "nearest", label: "The nearest place" }, { value: "distance", label: "Every place within a distance" }], visibleWhen: { field: "matchMode", in: ["spatial"] } },
      spatialLat: { type: "string", label: "Left column with the latitude", default: "", visibleWhen: { field: "matchMode", in: ["spatial"] } },
      spatialLon: { type: "string", label: "Left column with the longitude", default: "", visibleWhen: { field: "matchMode", in: ["spatial"] } },
      spatialGeometry: { type: "string", label: "Right column with the area or place (WKT, or a map shape; empty: use the latitude and longitude below)", default: "", visibleWhen: { field: "matchMode", in: ["spatial"] } },
      spatialRightLat: { type: "string", label: "Right column with the latitude", default: "", visibleWhen: { field: "matchMode", in: ["spatial"] } },
      spatialRightLon: { type: "string", label: "Right column with the longitude", default: "", visibleWhen: { field: "matchMode", in: ["spatial"] } },
      spatialKm: { type: "number", label: "Within (km; for nearest, the furthest allowed, 0 = any)", default: 0, minimum: 0, visibleWhen: { field: "matchMode", in: ["spatial"] } },
      spatialDistanceColumn: { type: "string", label: "Add the distance in km as a column named (empty = none)", default: "", allowNewColumn: true, visibleWhen: { field: "matchMode", in: ["spatial"] } },
      fuzzyMatch: { type: "boolean", label: "Fuzzy match keys", default: false, visibleWhen: { field: "matchMode", in: ["equal"] } },
      fuzzyMethod: { type: "select", label: "Fuzzy method", default: "levenshtein", enum: ["levenshtein", "jaro_winkler"], options: [{ value: "levenshtein", label: "Edit distance (Levenshtein)", hint: "Counts the characters that differ" }, { value: "jaro_winkler", label: "Similar start (Jaro-Winkler)", hint: "Favours names that begin the same way" }] },
      fuzzyThreshold: { type: "number", label: "Fuzzy threshold", minimum: 0, maximum: 10, default: 2 },
      fuzzyScoreColumn: { type: "string", label: "Add how alike the keys were as a column named (empty = none)", default: "", allowNewColumn: true, visibleWhen: { field: "fuzzyMatch", in: [true] }, description: "1 for an exact match, less for a near one." },
      fuzzyTransformations: { type: "string", label: "Rewrite words before comparing (one per line: Inc. => Incorporated)", default: "", advanced: true, visibleWhen: { field: "fuzzyMatch", in: [true] }, description: "A transformation table: whole words are swapped on both sides, in any case, so abbreviations do not count as differences." },
      columnConflictResolution: {
        type: "select", label: "On column name conflict", default: "suffix_both",
        enum: ["suffix_both", "prefer_left", "prefer_right", "manual"],
        options: [
          { value: "suffix_both", label: "Rename both: add left and right" },
          { value: "prefer_left", label: "Keep the first table's column" },
          { value: "prefer_right", label: "Keep the second table's column" },
          { value: "manual", label: "I will rename them" },
        ],
      },
      // Edited via the bespoke Join node panel's manual-rename table (a {originalName_side:
      // newName} record keyed by collision, not a list — doesn't map onto any existing generic
      // field type), so this is just a schema placeholder for validation/defaults purposes.
      manualRenames: { type: "string", label: "Manual renames (JSON)", default: "{}" },
    },
    required: [],
  },

  validateParams(params: Params): string | null {
    const mode = params.matchMode ?? "equal";
    if (mode === "range" && (!params.rangeValue || (!params.rangeLow && !params.rangeHigh))) return "Pick the column with the value and at least one end of the range.";
    if (mode === "asof" && (!params.asofLeft || !params.asofRight)) return "Pick the column to look up and the column to find it among.";
    if (mode === "spatial") {
      if (!params.spatialLat || !params.spatialLon) return "Pick the columns with the latitude and longitude of the points.";
      if (!params.spatialGeometry && !(params.spatialRightLat && params.spatialRightLon)) return "Pick the column with the areas, or the columns with the latitude and longitude of the places.";
      if (params.spatialPredicate === "distance" && !(Number(params.spatialKm) > 0)) return "Say how far, in kilometres.";
    }
    if (mode === "equal" && !params.keyPairs?.length) return "Add at least one key pair.";
    if (mode === "position" || mode === "spatial") return null;
    if ((params.keyPairs ?? []).some((kp) => !kp.left || !kp.right)) return "Every key pair needs both a left and right column.";
    try { joinManualRenames(params.manualRenames); } catch (error) { return (error as Error).message; }
    return null;
  },

  // Not invoked at runtime — multiInput: true routes execution through fitMulti/transformMulti
  // below, via the graph runner (lib/ml/preprocessing/graph/graphRunner.ts). Present only to
  // satisfy the Transform interface's required members.
  fit(): State {
    return {
      match: DEFAULT_MATCH,
      rightColumns: [], rightRowCount: 0, exactIndexEntries: [], keyPairs: [], joinType: "inner",
      fuzzyMatch: false, fuzzyThreshold: 2, fuzzyMethod: "levenshtein", columnConflictResolution: "suffix_both",
      manualRenames: {}, fuzzyKeyCandidates: [],
    };
  },
  transform(df: DataFrame): TransformResult {
    return { df, diagnostics: ["skipped, multiInput transform, use fitMulti/transformMulti"] };
  },
  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  fitMulti(inputs: DataFrame[], params: Params): State {
    const [, rightDf] = inputs;
    const rightKeys = (params.keyPairs ?? []).map((kp) => kp.right);
    const fuzzyRewrites = params.fuzzyMatch ? parseRewrites(params.fuzzyTransformations) : [];
    const idx = rightDf ? buildRightIndex(rightDf, rightKeys, fuzzyRewrites) : { rightColumns: [], rightRowCount: 0, exactIndex: new Map<string, number[]>() };
    const fuzzyKeyCandidates = params.fuzzyMatch ? [...idx.exactIndex.keys()].slice(0, FUZZY_CANDIDATE_CAP) : [];
    return {
      match: matchConfigOf(params),
      rightColumns: idx.rightColumns,
      rightRowCount: idx.rightRowCount,
      exactIndexEntries: [...idx.exactIndex.entries()],
      keyPairs: params.keyPairs ?? [],
      joinType: params.joinType,
      fuzzyMatch: params.fuzzyMatch,
      fuzzyThreshold: params.fuzzyThreshold ?? 2,
      fuzzyMethod: params.fuzzyMethod ?? "levenshtein",
      fuzzyScoreColumn: (params.fuzzyScoreColumn ?? "").trim(),
      fuzzyRewrites,
      columnConflictResolution: params.columnConflictResolution ?? "suffix_both",
      manualRenames: joinManualRenames(params.manualRenames),
      fuzzyKeyCandidates,
    };
  },

  transformMulti(inputs: DataFrame[], _params: Params, state: State): TransformResult {
    const [df] = inputs;
    const exactIndex = new Map(state.exactIndexEntries);
    const rightRows = columnsToRecords(state.rightColumns, state.rightRowCount);
    const leftKeys = state.keyPairs.map((kp) => kp.left);
    const leftRows = columnsToRecords(df.columns, df.rowCount);

    const leftNames = new Set(df.columns.map((c) => c.name));
    const rightNames = new Set(state.rightColumns.map((c) => c.name));
    const leftOutputNames = df.columns.map((c) => resolveColumnName(c.name, "left", leftNames, rightNames, state.columnConflictResolution, state.manualRenames));
    const rightOutputNames = state.rightColumns.map((c) => resolveColumnName(c.name, "right", leftNames, rightNames, state.columnConflictResolution, state.manualRenames));

    const positional = state.match.mode === "equal" ? null : buildPositionalMatcher(state.match, df, state.rightColumns, rightRows, leftKeys, state.keyPairs.map((kp) => kp.right));

    // How alike the keys of the last row looked up were (1 for an exact match), for the score column.
    let lastSimilarity: number | null = null;
    function findMatches(leftRow: Record<string, CellValue>, index = 0): number[] {
      lastSimilarity = null;
      if (positional) return positional(leftRow, index);
      const raw = compositeKey(leftRow, leftKeys);
      if (raw === null) return [];
      const key = state.fuzzyMatch ? rewriteKey(raw, state.fuzzyRewrites) : raw;
      const exact = exactIndex.get(key);
      if (exact || !state.fuzzyMatch) {
        lastSimilarity = exact ? 1 : null;
        return exact ?? [];
      }
      let bestKey: string | null = null;
      let bestScore = -Infinity;
      for (const candidate of state.fuzzyKeyCandidates) {
        if (!fuzzyIsMatch(key, candidate, state.fuzzyMethod, state.fuzzyThreshold)) continue;
        const score = fuzzyScore(key, candidate, state.fuzzyMethod);
        if (score > bestScore) { bestScore = score; bestKey = candidate; }
      }
      lastSimilarity = bestKey ? fuzzySimilarity(key, bestKey, state.fuzzyMethod) : null;
      return bestKey ? exactIndex.get(bestKey) ?? [] : [];
    }

    const outColumns: Column[] = [
      ...df.columns.map((c, i) => ({ name: leftOutputNames[i], type: c.type, values: [] as CellValue[] })),
      ...state.rightColumns.map((c, i) => ({ name: rightOutputNames[i], type: c.type, values: [] as CellValue[] })),
    ].filter((c): c is Column => c.name != null);

    // A spatial join can also say how far each pair is.
    const wantDistance = state.match.mode === "spatial" && state.match.spatialDistanceColumn !== "";
    const distances: (number | null)[] = [];
    const similarities: (number | null)[] = [];
    const wantScore = state.fuzzyMatch && !!state.fuzzyScoreColumn;
    const places = wantDistance ? rightPlaces(state.match, rightRows) : [];
    const kmBetween = (leftRow: Record<string, CellValue>, ri: number): number | null => {
      const lat = finite(leftRow[state.match.spatialLat]);
      const lon = finite(leftRow[state.match.spatialLon]);
      const place = places[ri];
      return lat === null || lon === null || !place ? null : Math.round(distanceTo(lon, lat, place.geometry)) / 1000;
    };
    const pushRow = (leftRow: Record<string, CellValue> | null, rightRow: Record<string, CellValue> | null, rightIndex: number | null = null, similarity: number | null = null) => {
      if (wantScore) similarities.push(leftRow && rightRow ? similarity : null);
      if (wantDistance) distances.push(leftRow && rightIndex !== null ? kmBetween(leftRow, rightIndex) : null);
      let ci = 0;
      for (let i = 0; i < df.columns.length; i++) {
        if (leftOutputNames[i] == null) continue;
        outColumns[ci++].values.push(leftRow ? leftRow[df.columns[i].name] : null);
      }
      for (let i = 0; i < state.rightColumns.length; i++) {
        if (rightOutputNames[i] == null) continue;
        outColumns[ci++].values.push(rightRow ? rightRow[state.rightColumns[i].name] : null);
      }
    };

    const matchedRightIndices = new Set<number>();
    let matchedLeftCount = 0;
    const emitMatchedPairs = state.joinType !== "anti_left" && state.joinType !== "anti_right";
    const emitUnmatchedLeft = state.joinType === "left" || state.joinType === "outer" || state.joinType === "anti_left";
    const emitUnmatchedRight = state.joinType === "right" || state.joinType === "outer" || state.joinType === "anti_right";

    for (const [index, leftRow] of leftRows.entries()) {
      const matches = findMatches(leftRow, index);
      const similarity = lastSimilarity;
      matches.forEach((i) => matchedRightIndices.add(i));
      if (matches.length > 0) {
        matchedLeftCount++;
        if (emitMatchedPairs) for (const ri of matches) pushRow(leftRow, rightRows[ri], ri, similarity);
      } else if (emitUnmatchedLeft) {
        pushRow(leftRow, null);
      }
    }

    if (emitUnmatchedRight) {
      for (let ri = 0; ri < rightRows.length; ri++) {
        if (matchedRightIndices.has(ri)) continue; // already emitted via the left-row loop above
        pushRow(null, rightRows[ri]);
      }
    }

    if (wantDistance) outColumns.push({ name: state.match.spatialDistanceColumn, type: "float64", values: distances });
    if (wantScore) outColumns.push({ name: state.fuzzyScoreColumn!, type: "float64", values: similarities.map((s) => (s === null ? null : Math.round(s * 10000) / 10000)) });
    const rowCount = outColumns[0]?.values.length ?? 0;
    const leftDelta = df.rowCount === 0 ? 0 : Math.round(((rowCount - df.rowCount) / df.rowCount) * 1000) / 10;
    const rightDelta = state.rightRowCount === 0 ? 0 : Math.round(((rowCount - state.rightRowCount) / state.rightRowCount) * 1000) / 10;
    const unmatchedLeft = df.rowCount - matchedLeftCount;
    const unmatchedRight = state.rightRowCount - matchedRightIndices.size;
    const diagnostics = [
      `Joined ${df.rowCount} × ${state.rightRowCount} rows → ${rowCount} rows (${matchedLeftCount} left rows matched)`,
      `${matchedLeftCount} left rows matched, ${unmatchedLeft} left rows had no match, ${unmatchedRight} right rows were never used`,
      `row_count_delta_pct: ${leftDelta}% vs left, ${rightDelta}% vs right`,
    ];
    // A join multiplies rows only when a key appears more than once on the OTHER side, so that is what is worth a warning: a left row that matched several right rows
    // (the right table has duplicate keys). Many left rows sharing one right row is an ordinary many-to-one lookup and says nothing.
    if (positional && state.match.mode === "range") {
      const several = leftRows.filter((r, i) => findMatches(r, i).length > 1).length;
      if (several > 0) diagnostics.push(`${several} left row${several === 1 ? "" : "s"} fall${several === 1 ? "s" : ""} in more than one range, so the result has more rows than the left table. Make the ranges not overlap, or pair with the first.`);
    }
    if (emitMatchedPairs && !positional) {
      const repeated = [...exactIndex.entries()].filter(([, rows]) => rows.length > 1);
      if (repeated.length > 0) {
        const used = repeated.filter(([, rows]) => rows.some((i) => matchedRightIndices.has(i)));
        if (used.length > 0) {
          const shown = used.slice(0, 3).map(([key, rows]) => `${key.split(KEY_PART_SEPARATOR).join(" / ")} (${rows.length}×)`).join(", ");
          diagnostics.push(`Duplicate keys on the right: ${used.length} key${used.length === 1 ? " appears" : "s appear"} more than once (${shown}${used.length > 3 ? ", …" : ""}), so matching rows were repeated and the result has more rows than the left table (fan-out). Remove the duplicates first if each left row should match once.`);
        }
      }
    }

    return { df: { columns: outColumns, rowCount }, diagnostics };
  },

  fitTransformMulti(inputs: DataFrame[], params: Params) {
    const state = this.fitMulti!(inputs, params);
    return { result: this.transformMulti!(inputs, params, state), state };
  },

  describeFit(state: State) {
    if (state.match.mode === "range") return `${state.joinType} join where ${state.match.rangeValue} is within ${state.match.rangeLow || "−∞"}…${state.match.rangeHigh || "∞"} of ${state.rightRowCount} right rows`;
    if (state.match.mode === "position") return `${state.joinType} join by row position against ${state.rightRowCount} right rows`;
    if (state.match.mode === "spatial") return `${state.joinType} join of points to ${state.match.spatialPredicate === "within" ? "the area they are inside" : state.match.spatialPredicate === "nearest" ? "the nearest place" : `places within ${state.match.spatialKm} km`} among ${state.rightRowCount} right rows`;
    if (state.match.mode === "asof") return `${state.joinType} join to the ${state.match.asofDirection === "backward" ? "last value at or before" : state.match.asofDirection === "forward" ? "first value at or after" : "nearest value to"} ${state.match.asofLeft} among ${state.rightRowCount} right rows`;
    return `${state.joinType} join on ${state.keyPairs.map((kp) => `${kp.left}=${kp.right}`).join(", ")} against ${state.rightRowCount} right rows`;
  },
};

registerTransform(join);
export { join };
