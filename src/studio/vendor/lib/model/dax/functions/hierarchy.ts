// Parent-child hierarchies: PATH, PATHITEM, PATHITEMREVERSE, PATHLENGTH, PATHCONTAINS.

import type { Cell } from "../../types";
import { DaxError, norm, text } from "../value";
import type { Fn } from "../interp";

const pathIndex = new WeakMap<Cell[], Map<Cell, number>>();

export const HIERARCHY_FUNCTIONS: Record<string, Fn> = {
  // PATH(ID column, parent column): the ids from the top of the tree down to this row, joined with "|".
  PATH: (it, a, env) => {
    const idCol = it.columnOf(a[0]);
    const parentCol = it.columnOf(a[1]);
    if (idCol.table !== parentCol.table) throw new DaxError("PATH needs the id column and the parent column of one table.");
    let frame = null as null | { id: number };
    for (let f = env.frames.length - 1; f >= 0; f--) {
      const b = env.frames[f].tbl.base;
      if (b && b.table === idCol.table.name) {
        frame = { id: b.ids[env.frames[f].i] as number };
        break;
      }
    }
    if (!frame) throw new DaxError("PATH needs a row of the table: use it in a calculated column.");
    const ids = it.model.valuesOf(idCol);
    const parents = it.model.valuesOf(parentCol);
    let index = pathIndex.get(ids);
    if (!index) {
      index = new Map();
      ids.forEach((v, i) => {
        if (v !== null && !index!.has(norm(v))) index!.set(norm(v), i);
      });
      pathIndex.set(ids, index);
    }
    const out: string[] = [];
    let row = frame.id;
    const seen = new Set<number>();
    for (;;) {
      if (seen.has(row)) throw new DaxError("PATH found a loop: a row is its own ancestor.");
      seen.add(row);
      out.unshift(text(ids[row]));
      const parent = parents[row];
      if (parent === null || parent === "") break;
      const next = index.get(norm(parent));
      if (next === undefined) break;
      row = next;
    }
    return out.join("|");
  },
  PATHLENGTH: (it, a, env) => {
    const p = it.scalar(a[0], env);
    return p === null || p === "" ? null : text(p).split("|").length;
  },
  PATHITEM: (it, a, env) => {
    const p = it.scalar(a[0], env);
    if (p === null) return null;
    const pos = it.num(a[1], env) ?? 1;
    const item = text(p).split("|")[pos - 1];
    if (item === undefined) return null;
    const type = a[2] && a[2].t === "ident" ? a[2].name.toUpperCase() : "TEXT";
    return type === "INTEGER" ? (Number.isNaN(Number(item)) ? null : Number(item)) : item;
  },
  PATHITEMREVERSE: (it, a, env) => {
    const p = it.scalar(a[0], env);
    if (p === null) return null;
    const pos = it.num(a[1], env) ?? 1;
    const parts = text(p).split("|");
    const item = parts[parts.length - pos];
    if (item === undefined) return null;
    const type = a[2] && a[2].t === "ident" ? a[2].name.toUpperCase() : "TEXT";
    return type === "INTEGER" ? (Number.isNaN(Number(item)) ? null : Number(item)) : item;
  },
  PATHCONTAINS: (it, a, env) => {
    const p = it.scalar(a[0], env);
    if (p === null) return false;
    const wanted = text(it.scalar(a[1], env));
    return text(p).split("|").includes(wanted);
  },
};
