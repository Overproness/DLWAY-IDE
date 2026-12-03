import { levenshtein } from "./stringDistance";

export interface SimilarityGroup {
  /** Index into the input `values` array of each member, in input order. */
  memberIndices: number[];
}

const DEFAULT_THRESHOLD = 2;
/** Bounds the O(n²) pairwise comparison — beyond this many candidate values, skip grouping
 *  rather than block the UI (same guardrail pattern as join's fuzzy-match candidate cap). */
const MAX_VALUES_TO_GROUP = 500;

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

/** Deterministic "these look similar" grouping for the column-header Standardize dropdown
 *  (PLAN 3.11's "clustering assist — NOT AI"): normalized-lowercase-trim exact matches, plus
 *  Levenshtein distance below `threshold`. Purely algorithmic — reuses the same distance
 *  function as the fuzzy-cluster transform and join's fuzzy key matching rather than a second
 *  implementation. Returns only groups with 2+ members (singletons aren't worth surfacing). */
export function groupSimilarValues(values: string[], threshold = DEFAULT_THRESHOLD): SimilarityGroup[] {
  if (values.length > MAX_VALUES_TO_GROUP) return [];

  const byNormalized = new Map<string, number[]>();
  values.forEach((v, i) => {
    const key = normalize(v);
    const bucket = byNormalized.get(key);
    if (bucket) bucket.push(i);
    else byNormalized.set(key, [i]);
  });

  const normalizedKeys = [...byNormalized.keys()];
  const parent = normalizedKeys.map((_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  const union = (a: number, b: number) => { parent[find(a)] = find(b); };

  for (let i = 0; i < normalizedKeys.length; i++) {
    for (let j = i + 1; j < normalizedKeys.length; j++) {
      if (levenshtein(normalizedKeys[i], normalizedKeys[j]) <= threshold) union(i, j);
    }
  }

  const clusters = new Map<number, number[]>();
  normalizedKeys.forEach((key, i) => {
    const root = find(i);
    const memberIndices = byNormalized.get(key)!;
    const bucket = clusters.get(root);
    if (bucket) bucket.push(...memberIndices);
    else clusters.set(root, [...memberIndices]);
  });

  return [...clusters.values()]
    .filter((memberIndices) => memberIndices.length >= 2)
    .map((memberIndices) => ({ memberIndices: memberIndices.sort((a, b) => a - b) }));
}
