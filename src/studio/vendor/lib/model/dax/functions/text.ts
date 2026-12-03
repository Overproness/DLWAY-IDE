// Text functions: CONCATENATE, LEFT, SEARCH, SUBSTITUTE, FORMAT…

import { formatValue } from "../../format";
import { DaxError, text, toNumber } from "../value";
import { parseDate } from "../dates";
import type { Fn } from "../interp";
import type { Node } from "../ast";

const absent = (args: Node[], i: number): boolean => i >= args.length || args[i].t === "empty";
const chars = (s: string): string[] => Array.from(s);

export const TEXT_FUNCTIONS: Record<string, Fn> = {
  CONCATENATE: (it, a, env) => it.str(a[0], env) + it.str(a[1], env),
  LEFT: (it, a, env) => chars(it.str(a[0], env)).slice(0, Math.max(0, absent(a, 1) ? 1 : (it.num(a[1], env) ?? 1))).join(""),
  RIGHT: (it, a, env) => {
    const s = chars(it.str(a[0], env));
    const n = Math.max(0, absent(a, 1) ? 1 : (it.num(a[1], env) ?? 1));
    return n === 0 ? "" : s.slice(-n).join("");
  },
  MID: (it, a, env) => {
    const s = chars(it.str(a[0], env));
    const start = (it.num(a[1], env) ?? 1) - 1;
    const n = it.num(a[2], env) ?? 0;
    if (start < 0 || n < 0) throw new DaxError("MID needs a start of at least 1 and a length of at least 0.");
    return s.slice(start, start + n).join("");
  },
  LEN: (it, a, env) => {
    const v = it.scalar(a[0], env);
    return v === null ? 0 : chars(text(v)).length;
  },
  UPPER: (it, a, env) => it.str(a[0], env).toUpperCase(),
  LOWER: (it, a, env) => it.str(a[0], env).toLowerCase(),
  TRIM: (it, a, env) => it.str(a[0], env).trim().replace(/ {2,}/g, " "),
  REPT: (it, a, env) => it.str(a[0], env).repeat(Math.min(10_000, Math.max(0, it.num(a[1], env) ?? 0))),
  EXACT: (it, a, env) => it.str(a[0], env) === it.str(a[1], env),
  SUBSTITUTE: (it, a, env) => {
    const s = it.str(a[0], env);
    const old = it.str(a[1], env);
    const next = it.str(a[2], env);
    if (old === "") return s;
    if (absent(a, 3)) return s.split(old).join(next);
    const which = it.num(a[3], env) ?? 1;
    let seen = 0;
    let at = s.indexOf(old);
    while (at >= 0) {
      seen++;
      if (seen === which) return s.slice(0, at) + next + s.slice(at + old.length);
      at = s.indexOf(old, at + old.length);
    }
    return s;
  },
  REPLACE: (it, a, env) => {
    const s = chars(it.str(a[0], env));
    const start = (it.num(a[1], env) ?? 1) - 1;
    const n = it.num(a[2], env) ?? 0;
    return s.slice(0, start).join("") + it.str(a[3], env) + s.slice(start + n).join("");
  },
  SEARCH: (it, a, env) => {
    const needle = it.str(a[0], env).toLowerCase();
    const hay = it.str(a[1], env).toLowerCase();
    const start = absent(a, 2) ? 1 : (it.num(a[2], env) ?? 1);
    const at = hay.indexOf(needle, start - 1);
    if (at >= 0) return at + 1;
    return absent(a, 3) ? (() => { throw new DaxError(`The text "${needle}" was not found.`); })() : it.scalar(a[3], env);
  },
  FIND: (it, a, env) => {
    const needle = it.str(a[0], env);
    const hay = it.str(a[1], env);
    const start = absent(a, 2) ? 1 : (it.num(a[2], env) ?? 1);
    const at = hay.indexOf(needle, start - 1);
    if (at >= 0) return at + 1;
    return absent(a, 3) ? (() => { throw new DaxError(`The text "${needle}" was not found.`); })() : it.scalar(a[3], env);
  },
  CONTAINSSTRING: (it, a, env) => it.str(a[0], env).toLowerCase().includes(it.str(a[1], env).toLowerCase()),
  CONTAINSSTRINGEXACT: (it, a, env) => it.str(a[0], env).includes(it.str(a[1], env)),
  UNICHAR: (it, a, env) => String.fromCodePoint(it.num(a[0], env) ?? 32),
  UNICODE: (it, a, env) => it.str(a[0], env).codePointAt(0) ?? null,
  FIXED: (it, a, env) => {
    const x = it.num(a[0], env);
    if (x === null) return null;
    const d = absent(a, 1) ? 2 : (it.num(a[1], env) ?? 2);
    const noCommas = !absent(a, 2) && it.bool(a[2], env);
    return formatValue(x, `${noCommas ? "" : "#,"}0${d > 0 ? `.${"0".repeat(d)}` : ""}`);
  },
  COMBINEVALUES: (it, a, env) => {
    const sep = it.str(a[0], env);
    return a.slice(1).map((n) => it.str(n, env)).join(sep);
  },
  FORMAT: (it, a, env) => {
    const v = it.scalar(a[0], env);
    const fmt = absent(a, 1) ? "" : it.str(a[1], env);
    const isDate = a[0].t === "col" && it.isDateColumn(a[0]);
    return formatValue(v, fmt, isDate);
  },
  VALUE: (it, a, env) => {
    const v = it.scalar(a[0], env);
    if (v === null) return null;
    if (typeof v === "number") return v;
    if (typeof v === "boolean") return v ? 1 : 0;
    const raw = v.trim();
    const cleaned = raw.replace(/[,$€£]/g, "");
    const percent = cleaned.endsWith("%");
    const n = toNumber(percent ? cleaned.slice(0, -1) : cleaned);
    if (n !== null) return percent ? n / 100 : n;
    const d = parseDate(raw);
    if (d !== null) return d;
    throw new DaxError(`The text "${raw}" cannot be converted to a number.`);
  },
};
