// What a person needs to know before combining two tables, worked out from the two tables themselves: how many rows will find a partner in a join, which
// columns could be the key, and how two tables line up when one is stacked under the other. Pure, and read by the Join and Append forms; the match count
// follows the join transform's own rule (join.ts: keys are compared as text, exactly, with an empty cell standing for the empty text).

import type { DataFrame, Column, CellValue } from "../../types";
import type { JoinType } from "./join";

export interface KeyPair {
  left: string;
  right: string;
}

// Same separator as join.ts, so a multi-column key reads the same in both.
const KEY_PART_SEPARATOR = String.fromCharCode(1);

function keysOf(columns: readonly Column[], rowCount: number): string[] {
  const out = new Array<string>(rowCount);
  for (let i = 0; i < rowCount; i++) {
    let key = "";
    for (let c = 0; c < columns.length; c++) key += (c > 0 ? KEY_PART_SEPARATOR : "") + String((columns[c].values[i] as CellValue) ?? "");
    out[i] = key;
  }
  return out;
}

export interface JoinMatchStats {
  leftRows: number;
  /** Left rows with at least one partner. */
  matchedLeftRows: number;
  rightRows: number;
  /** Right rows that are a partner of at least one left row. */
  matchedRightRows: number;
  /** Keys that appear on more than one right row: each left row with such a key is repeated once per right row. */
  repeatedRightKeys: number;
  /** Rows an inner join would make: every pair. */
  pairs: number;
}

/** How the two tables meet on exact key matches; null while the keys are incomplete or name a column that is not there. */
export function joinMatchStats(left: DataFrame, right: DataFrame, keyPairs: readonly KeyPair[]): JoinMatchStats | null {
  const usable = keyPairs.filter((k) => k.left && k.right);
  if (usable.length === 0) return null;
  const leftColumns = usable.map((k) => left.columns.find((c) => c.name === k.left));
  const rightColumns = usable.map((k) => right.columns.find((c) => c.name === k.right));
  if (leftColumns.some((c) => !c) || rightColumns.some((c) => !c)) return null;

  const counts = new Map<string, number>();
  for (const key of keysOf(rightColumns as Column[], right.rowCount)) counts.set(key, (counts.get(key) ?? 0) + 1);
  let matchedLeftRows = 0;
  let pairs = 0;
  const matchedKeys = new Set<string>();
  for (const key of keysOf(leftColumns as Column[], left.rowCount)) {
    const n = counts.get(key);
    if (!n) continue;
    matchedLeftRows++;
    pairs += n;
    matchedKeys.add(key);
  }
  let matchedRightRows = 0;
  for (const key of matchedKeys) matchedRightRows += counts.get(key) ?? 0;
  let repeatedRightKeys = 0;
  for (const n of counts.values()) if (n > 1) repeatedRightKeys++;
  return { leftRows: left.rowCount, matchedLeftRows, rightRows: right.rowCount, matchedRightRows, repeatedRightKeys, pairs };
}

const n = (value: number) => value.toLocaleString();

/** What the match counts mean for the chosen way of joining, in a sentence. `where` names the rows counted ("In the preview"). */
export function matchSentence(stats: JoinMatchStats, kind: JoinType, where: string): string {
  const unmatchedLeft = stats.leftRows - stats.matchedLeftRows;
  const unmatchedRight = stats.rightRows - stats.matchedRightRows;
  const found = `${where}, ${n(stats.matchedLeftRows)} of ${n(stats.leftRows)} left rows find a partner`;
  switch (kind) {
    case "inner":
      return `${found}; the other ${n(unmatchedLeft)} are dropped.`;
    case "left":
      return `${found}; the other ${n(unmatchedLeft)} are kept with empty columns from the right.`;
    case "right":
      return `${where}, ${n(stats.matchedRightRows)} of ${n(stats.rightRows)} right rows find a partner; the other ${n(unmatchedRight)} are kept with empty columns from the left.`;
    case "outer":
      return `${found}. ${n(unmatchedLeft)} left and ${n(unmatchedRight)} right rows are kept with empty columns from the other side.`;
    case "anti_left":
      return `${where}, ${n(unmatchedLeft)} of ${n(stats.leftRows)} left rows have no partner: those are the ones kept.`;
    case "anti_right":
      return `${where}, ${n(unmatchedRight)} of ${n(stats.rightRows)} right rows have no partner: those are the ones kept.`;
  }
}

const ID_LIKE = /(^|[\s_.-])(id|key|code|no|number|uuid|guid)$|^id([\s_.-]|$)|[a-z]id$/i;

/** Columns the two tables share by name (ignoring case), the likeliest keys first: names that read like an identifier, then the rest in the left table's order. */
export function suggestKeyPairs(leftNames: readonly string[], rightNames: readonly string[]): KeyPair[] {
  const rightByLower = new Map<string, string>();
  for (const name of rightNames) if (!rightByLower.has(name.toLowerCase())) rightByLower.set(name.toLowerCase(), name);
  const shared = leftNames.filter((l) => rightByLower.has(l.toLowerCase())).map((l) => ({ left: l, right: rightByLower.get(l.toLowerCase())! }));
  return [...shared.filter((p) => ID_LIKE.test(p.left)), ...shared.filter((p) => !ID_LIKE.test(p.left))];
}

export interface UnionShape {
  /** Rows and columns of each table, in order. */
  tables: { rows: number; columns: number }[];
  /** Per table, the columns no other table has (by name). */
  onlyIn: string[][];
  /** Columns every table has. */
  shared: string[];
  /** Same name, different kinds of value: the result widens them (numbers become text next to text). */
  typeConflicts: { name: string; types: string[] }[];
  /** Whether every table has the same number of columns (what "by position" needs). */
  sameWidth: boolean;
}

/** How tables line up when stacked: by name, which columns are shared and which belong to one table only. */
export function unionShape(inputs: readonly DataFrame[]): UnionShape {
  const names = inputs.map((df) => new Set(df.columns.map((c) => c.name)));
  const onlyIn = inputs.map((df, i) => df.columns.map((c) => c.name).filter((n) => names.every((set, j) => j === i || !set.has(n))));
  const shared = inputs.length === 0 ? [] : inputs[0].columns.map((c) => c.name).filter((n) => names.every((set) => set.has(n)));
  const typesByName = new Map<string, Set<string>>();
  for (const df of inputs) for (const c of df.columns) (typesByName.get(c.name) ?? typesByName.set(c.name, new Set()).get(c.name)!).add(c.type);
  const typeConflicts = [...typesByName.entries()].filter(([, types]) => types.size > 1).map(([name, types]) => ({ name, types: [...types] }));
  return {
    tables: inputs.map((df) => ({ rows: df.rowCount, columns: df.columns.length })),
    onlyIn,
    shared,
    typeConflicts,
    sameWidth: inputs.every((df) => df.columns.length === (inputs[0]?.columns.length ?? 0)),
  };
}
