// The filter line of the run table (M5, §4.4): words and a few keys. `tag:baseline design:"Simple CNN" data:v3 kind:research status:completed starred accuracy>0.9 loss<=0.2 resnet`.
// A word on its own matches the name. Every term must match.

import type { RunRow } from "./index";

export interface Term {
  key: string;
  op: ":" | ">" | "<" | ">=" | "<=" | "=";
  value: string;
}

/** The terms of a query, quotes respected. */
export function parseQuery(query: string): Term[] {
  const terms: Term[] = [];
  const pattern = /(?:[^\s"]+|"[^"]*")+/g;
  for (const raw of query.match(pattern) ?? []) {
    if (raw.toLowerCase() === "starred") {
      terms.push({ key: "starred", op: ":", value: "true" });
      continue;
    }
    const compare = /^([A-Za-z_][\w.]*)(>=|<=|>|<|=)(-?\d+(?:\.\d+)?)$/.exec(raw);
    if (compare) {
      terms.push({ key: compare[1], op: compare[2] as Term["op"], value: compare[3] });
      continue;
    }
    const keyed = /^([A-Za-z_][\w.]*):(.*)$/.exec(raw);
    if (keyed) terms.push({ key: keyed[1].toLowerCase(), op: ":", value: keyed[2].replace(/^"|"$/g, "") });
    else terms.push({ key: "name", op: ":", value: raw.replace(/^"|"$/g, "") });
  }
  return terms;
}

const has = (text: string | null | undefined, needle: string) => (text ?? "").toLowerCase().includes(needle.toLowerCase());

function matches(row: RunRow, term: Term): boolean {
  const value = term.value;
  if (term.op !== ":") {
    const actual = row.metrics[term.key] ?? (typeof row.params[term.key] === "number" ? (row.params[term.key] as number) : undefined);
    if (actual === undefined) return false;
    const target = Number(value);
    return term.op === ">" ? actual > target : term.op === "<" ? actual < target : term.op === ">=" ? actual >= target : term.op === "<=" ? actual <= target : actual === target;
  }
  switch (term.key) {
    case "tag": return row.tags.some((tag) => tag === value.toLowerCase());
    case "design": return has(row.design.name, value);
    case "data": return value.toLowerCase().startsWith("v") && /^v\d+$/i.test(value) ? row.data.versionNumber === Number(value.slice(1)) : has(row.data.name, value);
    case "kind": return row.kind === value;
    case "status": return row.status === value;
    case "group": return row.group === value;
    case "seed": return row.seed === Number(value);
    case "name": return has(row.name, value) || has(row.note, value);
    case "starred": return row.starred === (value !== "false");
    default: return false;
  }
}

/** The rows that match every term. `starred` on its own means starred rows. */
export function applyQuery(rows: readonly RunRow[], query: string): RunRow[] {
  const terms = parseQuery(query);
  return terms.length === 0 ? [...rows] : rows.filter((row) => terms.every((term) => matches(row, term)));
}

/** The settings that differ between the rows, most-varying first: the columns worth showing. */
export function varyingParams(rows: readonly RunRow[]): string[] {
  const values = new Map<string, Set<string>>();
  for (const row of rows) for (const [key, value] of Object.entries(row.params)) {
    const set = values.get(key) ?? new Set();
    set.add(String(value));
    values.set(key, set);
  }
  return [...values].filter(([, set]) => set.size > 1).sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0])).map(([key]) => key);
}
