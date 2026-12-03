// Logical and information functions: IF, SWITCH, AND, OR, ISBLANK, IFERROR, COALESCE…

import { DaxError, cellsEqual, text, toNumber } from "../value";
import type { Fn } from "../interp";

const absent = (args: { t: string }[], i: number): boolean => i >= args.length || args[i].t === "empty";

export const LOGICAL: Record<string, Fn> = {
  /** A value read as another type: INTEGER (rounded), DOUBLE, CURRENCY (four decimals), STRING, BOOLEAN or DATETIME (a date's day number). A value that cannot be read is an error. */
  CONVERT: (it, a, env) => {
    const kind = a[1]?.t === "ident" ? a[1].name.toUpperCase() : a[1]?.t === "col" ? a[1].name.toUpperCase() : "";
    const value = it.scalar(a[0], env);
    if (value === null) return null;
    if (kind === "STRING") return text(value);
    if (kind === "BOOLEAN") {
      if (typeof value === "boolean") return value;
      if (typeof value === "string") {
        const t = value.trim().toLowerCase();
        if (["true", "yes", "1"].includes(t)) return true;
        if (["false", "no", "0"].includes(t)) return false;
        throw new DaxError(`CONVERT cannot read "${value}" as true or false.`);
      }
      return value !== 0;
    }
    const n = toNumber(value);
    if (n === null) throw new DaxError(`CONVERT cannot read "${text(value)}" as a number.`);
    if (kind === "INTEGER") return Math.sign(n) * Math.round(Math.abs(n));
    if (kind === "CURRENCY") return Math.round(n * 1e4) / 1e4;
    if (kind === "DOUBLE" || kind === "DATETIME") return n;
    throw new DaxError(`CONVERT does not know the type ${kind || "given"}; use INTEGER, DOUBLE, CURRENCY, STRING, BOOLEAN or DATETIME.`);
  },
  /** The name of a column or measure as text, to use in a calculation group: [Sales] or Orders[qty]. */
  NAMEOF: (_it, a) => {
    const n = a[0];
    if (!n || n.t !== "col") throw new DaxError("NAMEOF needs a column or a measure.");
    return n.table ? `${n.table}[${n.name}]` : `[${n.name}]`;
  },
  TRUE: () => true,
  FALSE: () => false,
  BLANK: () => null,
  IF: (it, a, env) => {
    if (a.length < 2) throw new DaxError("IF needs a condition and a value for when it is true.");
    if (it.bool(a[0], env)) return it.eval(a[1], env);
    return absent(a, 2) ? null : it.eval(a[2], env);
  },
  "IF.EAGER": (it, a, env) => {
    const c = it.bool(a[0], env);
    const yes = it.eval(a[1], env);
    const no = absent(a, 2) ? null : it.eval(a[2], env);
    return c ? yes : no;
  },
  SWITCH: (it, a, env) => {
    if (a.length < 3) throw new DaxError("SWITCH needs a value, at least one pair of value and result, and optionally a default.");
    const subject = it.scalar(a[0], env);
    let i = 1;
    for (; i + 1 < a.length; i += 2) {
      const candidate = it.scalar(a[i], env);
      let hit = false;
      try {
        hit = cellsEqual(subject, candidate);
      } catch {
        hit = false;
      }
      if (hit) return it.eval(a[i + 1], env);
    }
    return i < a.length ? it.eval(a[i], env) : null;
  },
  AND: (it, a, env) => it.bool(a[0], env) && it.bool(a[1], env),
  OR: (it, a, env) => it.bool(a[0], env) || it.bool(a[1], env),
  NOT: (it, a, env) => !it.bool(a[0], env),
  ISBLANK: (it, a, env) => it.scalar(a[0], env) === null,
  COALESCE: (it, a, env) => {
    for (const node of a) {
      const v = it.scalar(node, env);
      if (v !== null) return v;
    }
    return null;
  },
  IFERROR: (it, a, env) => {
    try {
      return it.eval(a[0], env);
    } catch (e) {
      if (e instanceof DaxError) return it.eval(a[1], env);
      throw e;
    }
  },
  ISERROR: (it, a, env) => {
    try {
      it.eval(a[0], env);
      return false;
    } catch (e) {
      if (e instanceof DaxError) return true;
      throw e;
    }
  },
  ISNUMBER: (it, a, env) => typeof it.scalar(a[0], env) === "number",
  ISTEXT: (it, a, env) => typeof it.scalar(a[0], env) === "string",
  ISNONTEXT: (it, a, env) => typeof it.scalar(a[0], env) !== "string",
  ISLOGICAL: (it, a, env) => typeof it.scalar(a[0], env) === "boolean",
  ISEVEN: (it, a, env) => {
    const n = it.num(a[0], env);
    return n === null ? null : Math.trunc(n) % 2 === 0;
  },
  ISODD: (it, a, env) => {
    const n = it.num(a[0], env);
    return n === null ? null : Math.abs(Math.trunc(n) % 2) === 1;
  },
  ISEMPTY: (it, a, env) => it.tbl(a[0], env).n === 0,
  CONTAINSROW: (it, a, env) => {
    const t = it.tbl(a[0], env);
    const wanted = a.slice(1).map((n) => it.scalar(n, env));
    for (let r = 0; r < t.n; r++) {
      let all = true;
      for (let c = 0; c < wanted.length; c++) {
        try {
          if (!cellsEqual(wanted[c], t.get(r, c))) all = false;
        } catch {
          all = false;
        }
        if (!all) break;
      }
      if (all) return true;
    }
    return false;
  },
};
