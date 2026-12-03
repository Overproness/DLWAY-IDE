// lib/governance/merge.ts
// Branching and merging for documents that are not text: a dashboard (pages, visuals, parameters, bookmarks) and a semantic model (tables, measures, relationships, roles). A three-way merge takes
// the version two branches started from (the base) and the two that came out of it: what only one side changed is taken, what both changed the same way is taken once, an item one side added is
// added, an item one side deleted and the other left alone is deleted, and what both changed differently — or one deleted and the other edited — is a conflict that a person resolves, with
// "ours" as the default. Items are matched by their identity (a visual by its id, a measure by its name), not by their place in a list, so moving things about does not make a conflict.
export interface MergeConflict {
  /** Where it is: `pages[p1].widgets[w3].marks.title`. */
  path: string;
  base: unknown;
  ours: unknown;
  theirs: unknown;
  kind: "both-changed" | "deleted-and-edited" | "both-added";
}

export type Resolution = "ours" | "theirs";

export interface MergeResult<T> {
  merged: T;
  /** What could not be decided by itself, with ours kept in the merged document until it is resolved. */
  conflicts: MergeConflict[];
  /** What was merged without asking, in words. */
  taken: string[];
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type KeyOf = (item: Record<string, unknown>) => string | undefined;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

interface Context {
  keys: Record<string, KeyOf>;
  conflicts: MergeConflict[];
  taken: string[];
  resolutions: Record<string, Resolution>;
}

function describe(path: string): string {
  return path.replace(/\[(.*?)\]/g, " $1 ").replace(/\./g, " › ").replace(/\s+/g, " ").trim();
}

function pick(path: string, base: unknown, ours: unknown, theirs: unknown, kind: MergeConflict["kind"], ctx: Context): unknown {
  const decided = ctx.resolutions[path];
  if (decided === undefined) ctx.conflicts.push({ path, base, ours, theirs, kind });
  else ctx.taken.push(`${describe(path)}: kept ${decided === "ours" ? "yours" : "theirs"}`);
  return decided === "theirs" ? theirs : ours;
}

const MISSING = Symbol("missing");

function mergeValue(base: unknown, ours: unknown, theirs: unknown, path: string, ctx: Context): unknown {
  if (same(ours, theirs)) return ours;
  if (same(base, ours)) {
    ctx.taken.push(`${describe(path)}: took theirs`);
    return theirs;
  }
  if (same(base, theirs)) return ours;
  // both changed, differently
  if (isObject(ours) && isObject(theirs)) return mergeObject(isObject(base) ? base : {}, ours, theirs, path, ctx);
  if (Array.isArray(ours) && Array.isArray(theirs)) {
    const keyOf = ctx.keys[path.replace(/\[[^\]]*\]/g, "[]").split(".").pop()!.replace(/\[\]$/, "")];
    if (keyOf && [...ours, ...theirs].every((x) => isObject(x) && keyOf(x) !== undefined)) return mergeKeyed(Array.isArray(base) ? base : [], ours, theirs, path, keyOf, ctx);
  }
  return pick(path, base, ours, theirs, "both-changed", ctx);
}

function mergeObject(base: Record<string, unknown>, ours: Record<string, unknown>, theirs: Record<string, unknown>, path: string, ctx: Context): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const keys = [...new Set([...Object.keys(ours), ...Object.keys(theirs), ...Object.keys(base)])];
  for (const k of keys) {
    const at = path ? `${path}.${k}` : k;
    const b = k in base ? base[k] : MISSING;
    const o = k in ours ? ours[k] : MISSING;
    const t = k in theirs ? theirs[k] : MISSING;
    const merged = mergeSlot(b, o, t, at, ctx);
    if (merged !== MISSING) out[k] = merged;
  }
  return out;
}

/** A value that may be missing on a side: added, deleted, or changed. */
function mergeSlot(b: unknown, o: unknown, t: unknown, path: string, ctx: Context): unknown {
  if (o === MISSING && t === MISSING) return MISSING;
  if (b === MISSING) {
    // added on one side or both
    if (o === MISSING) { ctx.taken.push(`${describe(path)}: added by them`); return t; }
    if (t === MISSING) return o;
    return same(o, t) ? o : isObject(o) && isObject(t) ? mergeObject({}, o, t, path, ctx) : pick(path, undefined, o, t, "both-added", ctx);
  }
  if (o === MISSING) {
    if (same(b, t)) { ctx.taken.push(`${describe(path)}: removed by you`); return MISSING; }
    const kept = pick(path, b, undefined, t, "deleted-and-edited", ctx);
    return kept === undefined ? MISSING : kept;
  }
  if (t === MISSING) {
    if (same(b, o)) { ctx.taken.push(`${describe(path)}: removed by them`); return MISSING; }
    const kept = pick(path, b, o, undefined, "deleted-and-edited", ctx);
    return kept === undefined ? MISSING : kept;
  }
  return mergeValue(b, o, t, path, ctx);
}

function mergeKeyed(base: unknown[], ours: unknown[], theirs: unknown[], path: string, keyOf: KeyOf, ctx: Context): unknown[] {
  const index = (list: unknown[]) => new Map(list.map((x) => [keyOf(x as Record<string, unknown>)!, x]));
  const b = index(base);
  const o = index(ours);
  const t = index(theirs);
  const order = [...ours.map((x) => keyOf(x as Record<string, unknown>)!), ...theirs.map((x) => keyOf(x as Record<string, unknown>)!).filter((k) => !o.has(k))];
  // an item deleted by one side leaves the list even when it was in ours' order
  const out: unknown[] = [];
  for (const k of [...new Set(order)]) {
    const merged = mergeSlot(b.has(k) ? b.get(k) : MISSING, o.has(k) ? o.get(k) : MISSING, t.has(k) ? t.get(k) : MISSING, `${path}[${k}]`, ctx);
    if (merged !== MISSING) out.push(merged);
  }
  // an item deleted by ours and unchanged by theirs is in `theirs` only: handled by mergeSlot above (o MISSING)
  return out;
}

export interface MergeOptions {
  /** How the items of each list are told apart, by the name of the list. */
  keys: Record<string, KeyOf>;
  resolutions?: Record<string, Resolution>;
}

/** Merges two documents that grew from one. */
export function threeWayMerge<T>(base: T, ours: T, theirs: T, options: MergeOptions): MergeResult<T> {
  const ctx: Context = { keys: options.keys, conflicts: [], taken: [], resolutions: options.resolutions ?? {} };
  const merged = mergeValue(base as Json, ours as Json, theirs as Json, "", ctx);
  return { merged: merged as T, conflicts: ctx.conflicts, taken: ctx.taken };
}

const byId: KeyOf = (x) => (typeof x.id === "string" ? x.id : undefined);
const byName: KeyOf = (x) => (typeof x.name === "string" ? x.name : undefined);

/** How the lists of a dashboard are matched: pages, visuals, filters, parameters, bookmarks and stories by id; fields by id. */
export const DASHBOARD_KEYS: Record<string, KeyOf> = {
  pages: byId, widgets: byId, filterConditions: byId, globalFilters: byId, parameters: byId, bookmarks: byId, stories: byId, calculatedFields: byId,
  columns: byId, rows: byId, color: byId, size: byId, shape: byId, detail: byId, tooltip: byId, playAxis: byId, annotations: byId, cellRules: byId, referenceMarks: byId,
};

/** How the lists of a semantic model are matched: tables, measures, hierarchies, roles by name, relationships by id, calculated columns by table and name. */
export const MODEL_KEYS: Record<string, KeyOf> = {
  tables: byName, measures: byName, hierarchies: (x) => (typeof x.name === "string" ? `${x.table ?? ""}.${x.name}` : undefined), roles: byName, perspectives: byName, relationships: byId,
  calculatedColumns: (x) => (typeof x.name === "string" ? `${x.table ?? ""}.${x.name}` : undefined), groups: (x) => (typeof x.name === "string" ? `${x.table ?? ""}.${x.name}` : undefined), bins: (x) => (typeof x.name === "string" ? `${x.table ?? ""}.${x.name}` : undefined), calculatedTables: byName, explores: byName, calculationGroups: byName, fieldParameters: byName, columns: byName,
};

export const mergeDashboards = <T extends object>(base: T, ours: T, theirs: T, resolutions?: Record<string, Resolution>): MergeResult<T> => threeWayMerge(base, ours, theirs, { keys: DASHBOARD_KEYS, resolutions });
export const mergeModels = <T extends object>(base: T, ours: T, theirs: T, resolutions?: Record<string, Resolution>): MergeResult<T> => threeWayMerge(base, ours, theirs, { keys: MODEL_KEYS, resolutions });

/** What is different between two documents, as the same kind of list a merge reports: used to compare two stages of a content pipeline. */
export interface Difference {
  path: string;
  kind: "added" | "removed" | "changed";
  from?: unknown;
  to?: unknown;
}

export function compareDocuments(from: unknown, to: unknown, keys: Record<string, KeyOf>, path = ""): Difference[] {
  if (same(from, to)) return [];
  if (isObject(from) && isObject(to)) {
    const out: Difference[] = [];
    for (const k of new Set([...Object.keys(from), ...Object.keys(to)])) {
      const at = path ? `${path}.${k}` : k;
      if (!(k in from)) out.push({ path: at, kind: "added", to: to[k] });
      else if (!(k in to)) out.push({ path: at, kind: "removed", from: from[k] });
      else out.push(...compareDocuments(from[k], to[k], keys, at));
    }
    return out;
  }
  if (Array.isArray(from) && Array.isArray(to)) {
    const keyOf = keys[path.replace(/\[[^\]]*\]/g, "[]").split(".").pop()!.replace(/\[\]$/, "")];
    if (keyOf && [...from, ...to].every((x) => isObject(x) && keyOf(x) !== undefined)) {
      const a = new Map(from.map((x) => [keyOf(x as Record<string, unknown>)!, x]));
      const b = new Map(to.map((x) => [keyOf(x as Record<string, unknown>)!, x]));
      const out: Difference[] = [];
      for (const k of new Set([...a.keys(), ...b.keys()])) {
        const at = `${path}[${k}]`;
        if (!a.has(k)) out.push({ path: at, kind: "added", to: b.get(k) });
        else if (!b.has(k)) out.push({ path: at, kind: "removed", from: a.get(k) });
        else out.push(...compareDocuments(a.get(k), b.get(k), keys, at));
      }
      return out;
    }
  }
  return [{ path: path || "(document)", kind: "changed", from, to }];
}
