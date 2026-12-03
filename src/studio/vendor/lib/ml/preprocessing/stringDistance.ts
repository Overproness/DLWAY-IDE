// Shared string-distance functions used by fuzzy matching across the preprocessing engine:
// join's fuzzyMatch, deduplicate-rows' fuzzy dedupe, and the column-dropdown's "these look
// similar" grouping (valueSimilarity.ts). Kept in one place so there's exactly one
// implementation of each algorithm, not one per call site.

/** Levenshtein (edit) distance via DP. O(m × n). Lower = more similar; 0 = identical. */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  const prev = Array.from({ length: n + 1 }, (_, i) => i);
  const curr = new Array<number>(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      curr[j] = a[i - 1] === b[j - 1]
        ? prev[j - 1]
        : 1 + Math.min(prev[j], curr[j - 1], prev[j - 1]);
    }
    curr.forEach((v, k) => prev[k] = v);
  }
  return prev[n];
}

/** Whether two strings are within `max` edits of each other, without working out the distance: only the band of cells within `max` of the diagonal is filled, and it stops as soon as no cell of a row is still within `max`. O(max × length), against O(length²) for levenshtein. */
export function withinDistance(a: string, b: string, max: number): boolean {
  if (a === b) return true;
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > max) return false;
  if (max <= 0) return false;
  const big = max + 1;
  let prev = new Array<number>(n + 1).fill(big);
  let curr = new Array<number>(n + 1).fill(big);
  for (let j = 0; j <= Math.min(n, max); j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    const from = Math.max(1, i - max);
    const to = Math.min(n, i + max);
    curr.fill(big);
    if (i <= max) curr[0] = i;
    let best = curr[0];
    for (let j = from; j <= to; j++) {
      const v = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? prev[j - 1] : 1 + Math.min(prev[j], curr[j - 1], prev[j - 1]);
      curr[j] = v > big ? big : v;
      if (curr[j] < best) best = curr[j];
    }
    if (best > max) return false;
    [prev, curr] = [curr, prev];
  }
  return prev[n] <= max;
}

/** Jaro similarity — 0 (no similarity) to 1 (identical). */
function jaro(a: string, b: string): number {
  if (a === b) return 1;
  const m = a.length, n = b.length;
  if (m === 0 || n === 0) return 0;

  const matchWindow = Math.max(Math.floor(Math.max(m, n) / 2) - 1, 0);
  const aMatched = new Array<boolean>(m).fill(false);
  const bMatched = new Array<boolean>(n).fill(false);
  let matches = 0;

  for (let i = 0; i < m; i++) {
    const start = Math.max(0, i - matchWindow);
    const end = Math.min(i + matchWindow + 1, n);
    for (let j = start; j < end; j++) {
      if (bMatched[j] || a[i] !== b[j]) continue;
      aMatched[i] = true;
      bMatched[j] = true;
      matches++;
      break;
    }
  }
  if (matches === 0) return 0;

  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < m; i++) {
    if (!aMatched[i]) continue;
    while (!bMatched[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }

  return (matches / m + matches / n + (matches - transpositions / 2) / matches) / 3;
}

/** Jaro-Winkler similarity — Jaro boosted for shared prefixes (common in real-world near-
 *  duplicate strings like "USA" / "U.S.A."). 0–1, higher = more similar (opposite direction of
 *  levenshtein — callers comparing against a 0–1 threshold should use this directly, not
 *  `1 - jaroWinkler`, matching how the join node's fuzzy-threshold slider is framed). */
export function jaroWinkler(a: string, b: string, prefixScale = 0.1): number {
  const jaroSim = jaro(a, b);
  let prefixLength = 0;
  const maxPrefix = Math.min(4, a.length, b.length);
  while (prefixLength < maxPrefix && a[prefixLength] === b[prefixLength]) prefixLength++;
  return jaroSim + prefixLength * prefixScale * (1 - jaroSim);
}
