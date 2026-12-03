// Working with a search space: which settings are active for a partly chosen trial, the values a grid search tries for each, and how a value is kept
// inside its range and on its step.

import type { ParamSpec, ParamValue, Params, SearchSpace } from "./types";

export function isActive(spec: ParamSpec, chosen: Params): boolean {
  if (!spec.when) return true;
  const value = chosen[spec.when.param];
  return value !== undefined && spec.when.in.includes(value);
}

/** Puts a number inside the range of a setting, on its step, and rounded when it is a whole number. */
export function fit(spec: ParamSpec, value: number): number {
  if (spec.kind === "categorical") return value;
  const clamped = Math.min(spec.max, Math.max(spec.min, value));
  if (spec.kind === "float") return clamped;
  const step = spec.step ?? 1;
  const snapped = spec.min + Math.round((clamped - spec.min) / step) * step;
  return Math.min(spec.max, Math.max(spec.min, Math.round(snapped)));
}

/** How many different values a setting can take: infinite for a float. */
export function cardinality(spec: ParamSpec): number {
  if (spec.kind === "categorical") return spec.choices.length;
  if (spec.kind === "float") return Number.POSITIVE_INFINITY;
  return Math.floor((spec.max - spec.min) / (spec.step ?? 1)) + 1;
}

/** The values a grid search tries for a setting: all of a category's, and for a number `points` of them spread evenly (by ratio for a logarithmic one). */
export function gridValues(spec: ParamSpec, points = 5): ParamValue[] {
  if (spec.kind === "categorical") return [...spec.choices];
  const count = Math.max(2, points);
  const raw = Array.from({ length: count }, (_, i) => {
    const t = i / (count - 1);
    return spec.log ? Math.exp(Math.log(spec.min) + t * (Math.log(spec.max) - Math.log(spec.min))) : spec.min + t * (spec.max - spec.min);
  });
  const values = raw.map((v) => fit(spec, v));
  // A whole-number setting with few values (a depth from 2 to 5) would repeat itself; keep each once.
  const unique = [...new Set(values.map((v) => Number(v.toPrecision(12))))];
  return spec.kind === "float" ? unique.map((v) => Number(v.toPrecision(6))) : unique;
}

/** Every combination of the active settings, in a fixed order. A setting that is inactive for a combination (its condition is not met) is left out of it. */
export function gridCombinations(space: SearchSpace, points = 5, limit = 100_000): Params[] {
  const out: Params[] = [];
  const walk = (index: number, chosen: Params): void => {
    if (out.length >= limit) return;
    if (index === space.params.length) {
      out.push({ ...chosen });
      return;
    }
    const spec = space.params[index];
    if (!isActive(spec, chosen)) return walk(index + 1, chosen);
    for (const value of gridValues(spec, points)) {
      chosen[spec.name] = value;
      walk(index + 1, chosen);
    }
    delete chosen[spec.name];
  };
  walk(0, {});
  return out;
}

/** The settings of the space, in the order they are chosen, that are active given what has been chosen before them. */
export function activeSpecs(space: SearchSpace, chosen: Params): ParamSpec[] {
  return space.params.filter((spec) => isActive(spec, chosen));
}

/** A readable form of a value: whole numbers as they are, decimals to four significant digits. */
export function formatParam(value: ParamValue): string {
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(4)));
  return String(value);
}
