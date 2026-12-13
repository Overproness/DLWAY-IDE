// A step's own code that waits on something the page has (the sandbox that runs the person's Python, the browser's pictures, a language model) is the slowest thing a flow does, and it must not
// run twice for one table. That used to happen when the data engine's fold ran the step to see what it writes, found the result could not become a query (a text with a character a query cannot
// hold, a name the table already has, a result that is not the table's rows), and left the step to the page, which ran the same code on the same table again. Or the code failed, and the page
// ran it again only to fail the same way.
//
// So a fold that ran a step and refuses hands what it got to the step in memory: the result (or the error), kept under the step, its settings, the table it read and the state it was given.
// The step in memory asks for it before it runs the code (`fitOnce`, `transformOnce`), and takes it if the table it is about to read is cell for cell the one the fold ran on. It is taken once, and
// it is dropped after a minute, so nothing here is a cache: a second run of the same flow runs the code again. A table that is not the same (a step before it wrote something else, the page
// read other columns or other rows) finds nothing and the code runs, as it always did.
//
// A fold reads only the columns a step reads (a language model reads the text column, the pictures steps the column of pictures), and the step in memory is given the whole table. So a run on some of the
// columns is handed over with which columns they were and where the step puts what it writes (`Reads`, placement.ts), and the step in memory takes it when the columns it is given, those columns alone,
// are cell for cell the ones the fold ran on (D-66): a result is put into the table the step is given as the fold would have put it into the query (the same rule, `placeColumns`), and an error is
// the error. A result that cannot be placed that way (a column the step wrote has the name of one of the other columns) is not taken, and the code runs on the table the step is given, as it always did.
//
// Only runs of a step that is `fitAsync` / `transformAsync` come here. The fold of a step that is plain code does not hold anything, and neither does one that wrote its query.

import { placeColumns, type Placement } from "./placement";
import type { DataFrame, Transform, TransformResult } from "./types";

/** What one run of the step's own code came to: its result and what it learned, or the error it threw. */
export type Outcome = { ok: true; result: TransformResult; state: unknown } | { ok: false; error: unknown };

/** What a run was of: the step, its settings, the table it read, and (for a step applied to a state it had learned) that state. */
export interface RunKey {
  transformId: string;
  params: unknown;
  df: DataFrame;
  /** Set when the step was given a state to apply; absent when it fitted. */
  state?: unknown;
}

/** The columns a fold read when it read fewer than the table has, and where the step puts the columns it writes among the others (see `placeColumns`). */
export interface Reads {
  /** The names of the columns the run was on, which the table in memory must have, and which are all of the run's table. */
  names: string[];
  placement: Placement;
  /** The step may take columns it read out of the table. */
  mayDrop: boolean;
}

/** One run a fold made: what it was of (worked out before the code ran, so a step that changes the table it is given cannot change it) and what it came to. */
export interface Ran {
  id: string;
  outcome: Outcome;
  /** Set when the run was on some of the columns of the table the step is to run on. */
  reads?: Reads;
}

/** How long a run is held for the step in memory, and how many are held at once (a table read from the engine is up to two million values). */
export const HOLD_MS = 60_000;
export const MAX_HELD = 4;

interface Held {
  id: string;
  outcome: Outcome;
  reads?: Reads;
  timer: ReturnType<typeof setTimeout>;
}

const held: Held[] = [];

/** The settings and the state as one text, the same for the same value whatever the order its keys were written in. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (v === null || typeof v !== "object" || Array.isArray(v)) return v;
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) sorted[k] = (v as Record<string, unknown>)[k];
    return sorted;
  }) ?? "undefined";
}

/**
 * The table as a number pair: its columns (name, type), the rows and every cell, hashed twice with different constants (FNV-1a), so two tables that differ in any cell are the same by chance
 * about once in 10^19. A NaN, an infinity and a negative zero are told apart from each other and from a number.
 */
export function tableId(df: DataFrame): string {
  let a = 0x811c9dc5;
  let b = 0x9747b28c;
  const mix = (n: number) => {
    a = Math.imul(a ^ n, 0x01000193);
    b = Math.imul(b ^ n, 0x85ebca6b) ^ (b >>> 13);
  };
  const text = (s: string) => {
    for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i));
    mix(0x10000);
  };
  text(String(df.rowCount));
  text(stable(df.metadata ?? null));
  for (const c of df.columns) {
    text(c.name);
    text(c.type);
    const values = c.values;
    mix(values.length);
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v === null || v === undefined) mix(0x20001);
      else if (typeof v === "string") {
        mix(0x20002);
        text(v);
      } else if (typeof v === "number") {
        mix(0x20003);
        text(Object.is(v, -0) ? "-0" : String(v));
      } else if (typeof v === "boolean") mix(v ? 0x20004 : 0x20005);
      else {
        mix(0x20006);
        text(stable(v));
      }
    }
    mix(0x20007);
  }
  return `${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}`;
}

/** What a run was of but the table: fitted or applied, the step, its settings, the state it was given. */
function headOf(key: RunKey): string {
  return `${key.state === undefined ? "fit" : "apply"}|${key.transformId}|${stable(key.params)}|${key.state === undefined ? "" : stable(key.state)}`;
}

function idOf(key: RunKey): string {
  return `${headOf(key)}|${tableId(key.df)}`;
}

/** The table's own columns that these names are, in the table's order; null when the table does not have them all. */
function subsetOf(df: DataFrame, names: readonly string[]): DataFrame | null {
  const wanted = new Set(names);
  const columns = df.columns.filter((c) => wanted.has(c.name));
  return columns.length === wanted.size && names.length === wanted.size ? { ...df, columns } : null;
}

/** What a run on some of the columns came to, as the run on the whole table: the columns the step wrote put among the others (null when they cannot be, see `placeColumns`). An error is the error. */
function onWhole(outcome: Outcome, whole: DataFrame, read: DataFrame, reads: Reads): Outcome | null {
  if (!outcome.ok) return outcome;
  const made = outcome.result.df;
  if (made.rowCount !== whole.rowCount || made.columns.some((c) => c.values.length !== whole.rowCount) || new Set(made.columns.map((c) => c.name)).size !== made.columns.length) return null;
  const placed = placeColumns(made.columns, read.columns, whole.columns.map((c) => c.name), reads.placement, reads.mayDrop);
  if (!placed) return null;
  const written = new Map(made.columns.map((c) => [c.name, c]));
  const own = new Map(whole.columns.map((c) => [c.name, c]));
  const columns = placed.order.map((name) => written.get(name) ?? own.get(name)!);
  return { ok: true, result: { ...outcome.result, df: { ...made, columns } }, state: outcome.state };
}

function drop(h: Held): void {
  clearTimeout(h.timer);
  const at = held.indexOf(h);
  if (at >= 0) held.splice(at, 1);
}

/** Holds what a fold's run came to for the step in memory. */
export function hold(id: string, outcome: Outcome, reads?: Reads): void {
  const same = held.find((h) => h.id === id);
  if (same) drop(same);
  while (held.length >= MAX_HELD) drop(held[0]);
  const entry: Held = { id, outcome, ...(reads ? { reads } : {}), timer: setTimeout(() => drop(entry), HOLD_MS) };
  // a held run must not keep a process alive (a test run, a script)
  (entry.timer as { unref?: () => void }).unref?.();
  held.push(entry);
}

/**
 * What a fold's run of this step on this table came to, once; null when no fold ran it (or it was taken, or a minute went by). A run the fold made on some of the table's columns is this table's when
 * those columns, alone, are the ones it ran on (D-66): what it wrote is put among the others (`placeColumns`), and null when it cannot be.
 */
export function take(key: RunKey): Outcome | null {
  if (held.length === 0) return null;
  const id = idOf(key);
  const found = held.find((h) => h.id === id);
  if (found) {
    drop(found);
    return found.outcome;
  }
  const head = headOf(key);
  for (const h of held) {
    if (!h.reads || !h.id.startsWith(`${head}|`)) continue;
    const read = subsetOf(key.df, h.reads.names);
    if (!read || h.id !== `${head}|${tableId(read)}`) continue;
    drop(h);
    return onWhole(h.outcome, key.df, read, h.reads);
  }
  return null;
}

/** Holds every run a refusing fold made (`reads`: the columns it read, when it read fewer than the table has). */
export function holdAll(ran: Ran[], reads?: Reads): void {
  for (const r of ran) hold(r.id, r.outcome, r.reads ?? reads);
}

/** Whether a run is held that this table might be the input of (no hashing): lets the callers skip the work of asking when nothing was handed over. */
export function anyHeld(): boolean {
  return held.length > 0;
}

/** Drops everything held (a test, or the end of a run). */
export function dropHeld(): void {
  for (const h of [...held]) drop(h);
}

const settle = (outcome: Outcome): { result: TransformResult; state: unknown } => {
  if (!outcome.ok) throw outcome.error;
  return { result: outcome.result, state: outcome.state };
};

/** The step's `fitAsync` on this table: what a fold already got from it when it did, else the run itself. */
export async function fitOnce(t: Transform, df: DataFrame, params: unknown): Promise<{ result: TransformResult; state: unknown }> {
  const handed = take({ transformId: t.id, params, df });
  if (handed) return settle(handed);
  return t.fitAsync!(df, params as never);
}

/** The step's `transformAsync` on this table with this state: what a fold already got from it when it did, else the run itself. */
export async function transformOnce(t: Transform, df: DataFrame, params: unknown, state: unknown): Promise<TransformResult> {
  const handed = take({ transformId: t.id, params, df, state: state ?? null });
  if (handed) return settle(handed).result;
  return t.transformAsync!(df, params as never, state as never);
}

/** `fitAsync` as a fold runs it: the same run, with what it came to (a result or an error) put down in `ran` so that a fold that refuses can hand it over. */
export async function fitRecorded(t: Transform, df: DataFrame, params: unknown, ran: Ran[]): Promise<{ result: TransformResult; state: unknown }> {
  const id = idOf({ transformId: t.id, params, df });
  try {
    const made = await t.fitAsync!(df, params as never);
    ran.push({ id, outcome: { ok: true, result: made.result, state: made.state } });
    return made;
  } catch (error) {
    ran.push({ id, outcome: { ok: false, error } });
    throw error;
  }
}

/** `transformAsync` as a fold runs it (see `fitRecorded`). */
export async function transformRecorded(t: Transform, df: DataFrame, params: unknown, state: unknown, ran: Ran[]): Promise<TransformResult> {
  const id = idOf({ transformId: t.id, params, df, state: state ?? null });
  try {
    const result = await t.transformAsync!(df, params as never, state as never);
    ran.push({ id, outcome: { ok: true, result, state } });
    return result;
  } catch (error) {
    ran.push({ id, outcome: { ok: false, error } });
    throw error;
  }
}
