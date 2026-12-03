// The background rows of an explanation: the few train rows that stand for all of them. A feature that is "hidden" takes its value from a background row, and the base value is the average
// answer over them, so they should look like the data. A plain random sample can miss a small group of customers entirely; here the rows are first grouped by clustering (k-means with
// k-means++ starting points on the rows as the model reads them, numbers on their own scale, categories matching or not), and each group is represented in proportion to its size (no more, no less, on average) by rows
// spread from its centre to its edge. Every row stands for the same share of the data, so nothing downstream needs weights.
//
// The same rows and seed always give the same background, so a row explained later on request is compared against the same rows as the sample was.

import type { EncodedCell } from "../classical/types";
import { makeRandom, sampleIndices } from "./random";

/** Clustering looks at most at this many train rows (a seeded sample of them); more adds cost and no accuracy. */
export const CLUSTER_SAMPLE = 4000;
const ITERATIONS = 10;
/** About this many background rows per cluster. */
const ROWS_PER_CLUSTER = 4;

type Rows = readonly (readonly EncodedCell[])[];

interface Space {
  /** One row of numbers per input row: z-scores for numeric columns, category codes for the others. */
  points: Float64Array[];
  isCategory: boolean[];
}

function toSpace(rows: Rows): Space {
  const M = rows[0]?.length ?? 0;
  const isCategory = Array.from({ length: M }, (_, j) => rows.some((r) => typeof r[j] === "string"));
  const mean = new Array<number>(M).fill(0);
  const sd = new Array<number>(M).fill(1);
  const codes: Map<string, number>[] = Array.from({ length: M }, () => new Map());
  for (let j = 0; j < M; j++) {
    if (isCategory[j]) continue;
    let n = 0;
    let sum = 0;
    for (const r of rows) {
      const v = r[j];
      if (typeof v === "number" && Number.isFinite(v)) {
        sum += v;
        n++;
      }
    }
    mean[j] = n > 0 ? sum / n : 0;
    let squares = 0;
    for (const r of rows) {
      const v = r[j];
      if (typeof v === "number" && Number.isFinite(v)) squares += (v - mean[j]) ** 2;
    }
    sd[j] = n > 1 && squares > 0 ? Math.sqrt(squares / n) : 1;
  }
  const points = rows.map((r) => {
    const p = new Float64Array(M);
    for (let j = 0; j < M; j++) {
      const v = r[j];
      if (isCategory[j]) {
        if (v === null || v === undefined) p[j] = -1;
        else {
          const key = String(v);
          let code = codes[j].get(key);
          if (code === undefined) codes[j].set(key, (code = codes[j].size));
          p[j] = code;
        }
      } else p[j] = typeof v === "number" && Number.isFinite(v) ? (v - mean[j]) / sd[j] : 0;
    }
    return p;
  });
  return { points, isCategory };
}

function distance(a: Float64Array, b: Float64Array, isCategory: readonly boolean[]): number {
  let d = 0;
  for (let j = 0; j < a.length; j++) {
    if (isCategory[j]) d += a[j] === b[j] ? 0 : 2;
    else {
      const diff = a[j] - b[j];
      d += diff * diff;
    }
  }
  return d;
}

/** Cluster centres: the mean of a cluster's numbers, the commonest category of its categories. */
function centreOf(members: readonly number[], space: Space): Float64Array {
  const M = space.isCategory.length;
  const centre = new Float64Array(M);
  for (let j = 0; j < M; j++) {
    if (space.isCategory[j]) {
      const counts = new Map<number, number>();
      for (const i of members) counts.set(space.points[i][j], (counts.get(space.points[i][j]) ?? 0) + 1);
      let best = -1;
      let bestCount = -1;
      for (const [code, count] of counts) if (count > bestCount || (count === bestCount && code < best)) [best, bestCount] = [code, count];
      centre[j] = best;
    } else {
      let sum = 0;
      for (const i of members) sum += space.points[i][j];
      centre[j] = members.length > 0 ? sum / members.length : 0;
    }
  }
  return centre;
}

/** k-means++: each new centre is a row drawn with probability proportional to its squared distance from the nearest centre chosen so far. */
function seedCentres(space: Space, k: number, random: () => number): Float64Array[] {
  const n = space.points.length;
  const centres = [space.points[Math.floor(random() * n)]];
  const nearest = space.points.map((p) => distance(p, centres[0], space.isCategory));
  while (centres.length < k) {
    const total = nearest.reduce((a, b) => a + b, 0);
    let pick = n - 1;
    if (total > 0) {
      let r = random() * total;
      for (let i = 0; i < n; i++) {
        r -= nearest[i];
        if (r <= 0) {
          pick = i;
          break;
        }
      }
    } else pick = Math.floor(random() * n);
    const centre = space.points[pick];
    centres.push(centre);
    for (let i = 0; i < n; i++) nearest[i] = Math.min(nearest[i], distance(space.points[i], centre, space.isCategory));
  }
  return centres.map((c) => Float64Array.from(c));
}

export interface BackgroundChoice {
  /** Positions in the rows given, ascending. */
  indices: number[];
  /** The groups the rows were drawn from (0 when every row was taken, or the rows were too few to group). */
  clusters: number;
}

/** `count` rows that stand for all of `rows`. All of them when there are no more than `count`. */
export function chooseBackground(rows: Rows, count: number, seed: number): BackgroundChoice {
  const n = rows.length;
  if (n <= count) return { indices: Array.from({ length: n }, (_, i) => i), clusters: 0 };
  const random = makeRandom(seed);
  // Clustering looks at a seeded sample when there are many rows; its positions map back to the rows given.
  const sampleAt = n > CLUSTER_SAMPLE ? sampleIndices(n, CLUSTER_SAMPLE, random).sort((a, b) => a - b) : Array.from({ length: n }, (_, i) => i);
  const space = toSpace(sampleAt.map((i) => rows[i]));
  const size = sampleAt.length;
  const k = Math.max(1, Math.min(Math.ceil(count / ROWS_PER_CLUSTER), size));

  let centres = seedCentres(space, k, random);
  const assign = new Int32Array(size).fill(-1);
  for (let iteration = 0; iteration < ITERATIONS; iteration++) {
    let moved = false;
    const members: number[][] = Array.from({ length: k }, () => []);
    for (let i = 0; i < size; i++) {
      let best = 0;
      let bestDistance = Infinity;
      for (let c = 0; c < k; c++) {
        const d = distance(space.points[i], centres[c], space.isCategory);
        if (d < bestDistance) [best, bestDistance] = [c, d];
      }
      if (assign[i] !== best) moved = true;
      assign[i] = best;
      members[best].push(i);
    }
    if (!moved && iteration > 0) break;
    centres = centres.map((c, idx) => (members[idx].length > 0 ? centreOf(members[idx], space) : c));
  }

  const members: number[][] = Array.from({ length: k }, () => []);
  assign.forEach((c, i) => members[c].push(i));
  const live = members.map((m, c) => ({ c, m })).filter((x) => x.m.length > 0);

  // How many rows each cluster gets: its share of `count`, rounded so the shares add up to `count` and each is right on average (systematic rounding from a seeded offset). A cluster with a
  // hundredth of the data gets a hundredth of the rows, not more: the base value is an average over these rows, and over-representing a rare group would shift it.
  const offset = random();
  let cumulative = 0;
  let before = 0;
  const share = live.map(({ m }) => {
    cumulative += (count * m.length) / size;
    const upTo = Math.floor(cumulative + offset);
    const take = Math.min(m.length, upTo - before);
    before = upTo;
    return take;
  });
  // A cluster too small for its share passes the rest on to the clusters with the most room.
  let missing = count - share.reduce((a, b) => a + b, 0);
  while (missing > 0) {
    let at = -1;
    for (let i = 0; i < share.length; i++) if (share[i] < live[i].m.length && (at === -1 || live[i].m.length / (share[i] + 1) > live[at].m.length / (share[at] + 1))) at = i;
    if (at === -1) break;
    share[at]++;
    missing--;
  }

  // Within a cluster the rows are spread from the centre outwards, so its edge is represented as well as its middle.
  const chosen: number[] = [];
  live.forEach(({ c, m }, i) => {
    const byDistance = m.map((p) => ({ p, d: distance(space.points[p], centres[c], space.isCategory) })).sort((a, b) => a.d - b.d || a.p - b.p);
    for (let r = 0; r < share[i]; r++) chosen.push(sampleAt[byDistance[Math.floor((r * byDistance.length) / share[i])].p]);
  });
  return { indices: [...new Set(chosen)].sort((a, b) => a - b), clusters: live.length };
}
