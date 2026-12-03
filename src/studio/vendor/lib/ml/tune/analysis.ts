// What a finished (or running) search says: which settings the score depends on, where each trial sits on each setting for the parallel-coordinates
// plot, and how the best score improved trial by trial.

import type { Direction, ParamSpec, Params, SearchSpace, Trial } from "./types";
import { isFinished } from "./types";

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);

/** Groups trials by a setting: each choice of a category, or four equal-count bins of a number (each value on its own when there are four or fewer). */
function groupsOf(spec: ParamSpec, trials: readonly Trial[]): Trial[][] {
  const withValue = trials.filter((t) => t.params[spec.name] !== undefined);
  if (spec.kind === "categorical") {
    const groups = new Map<string, Trial[]>();
    for (const t of withValue) groups.set(String(t.params[spec.name]), [...(groups.get(String(t.params[spec.name])) ?? []), t]);
    return [...groups.values()];
  }
  const sorted = [...withValue].sort((a, b) => (a.params[spec.name] as number) - (b.params[spec.name] as number));
  const distinct = new Set(sorted.map((t) => t.params[spec.name]));
  if (distinct.size <= 4) {
    const groups = new Map<number, Trial[]>();
    for (const t of sorted) groups.set(t.params[spec.name] as number, [...(groups.get(t.params[spec.name] as number) ?? []), t]);
    return [...groups.values()];
  }
  const bins: Trial[][] = [[], [], [], []];
  sorted.forEach((t, i) => bins[Math.min(3, Math.floor((i / sorted.length) * 4))].push(t));
  return bins.filter((b) => b.length > 0);
}

/** How much of the spread in scores each setting explains, as shares that add up to 1. For each setting the trials are grouped by its value and the
 *  share is how much of the variance in score lies BETWEEN the groups, corrected for chance (omega squared): a setting split into many tiny groups
 *  would otherwise always look important. A setting that was never varied, or that the score does not depend on, gets 0. It is a guide, not a proof:
 *  settings that move together share the credit. */
export function settingImportance(trials: readonly Trial[], space: SearchSpace): { param: string; label: string; importance: number }[] {
  const done = trials.filter((t) => t.state === "complete" && t.value !== null);
  const raw = space.params.map((spec) => {
    const used = done.filter((t) => t.params[spec.name] !== undefined);
    if (used.length < 3) return { spec, share: 0 };
    const values = used.map((t) => t.value as number);
    const overall = mean(values);
    const total = values.reduce((s, v) => s + (v - overall) ** 2, 0);
    const groups = groupsOf(spec, used);
    const n = used.length;
    const k = groups.length;
    if (total === 0 || k < 2 || n - k <= 0) return { spec, share: 0 };
    const between = groups.reduce((s, g) => s + g.length * (mean(g.map((t) => t.value as number)) - overall) ** 2, 0);
    const meanWithin = (total - between) / (n - k);
    const share = (between - (k - 1) * meanWithin) / (total + meanWithin);
    return { spec, share: Math.max(0, Math.min(1, share)) };
  });
  const sum = raw.reduce((s, r) => s + r.share, 0);
  return raw
    .map((r) => ({ param: r.spec.name, label: r.spec.label ?? r.spec.name, importance: sum > 0 ? r.share / sum : 0 }))
    .sort((a, b) => b.importance - a.importance);
}

export interface Axis {
  param: string;
  label: string;
  /** What the ends of the axis are, for the labels. */
  from: string;
  to: string;
  categories?: string[];
}

export interface ParallelData {
  axes: Axis[];
  /** One line per finished trial: a position 0 to 1 on each axis (null where the trial has no such setting), and one last position for the score. */
  lines: { number: number; state: Trial["state"]; positions: (number | null)[]; score: number; best: boolean }[];
}

const short = (n: number): string => (Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(3))));

function position(spec: ParamSpec, value: Params[string] | undefined): number | null {
  if (value === undefined) return null;
  if (spec.kind === "categorical") return spec.choices.length <= 1 ? 0.5 : spec.choices.indexOf(value) / (spec.choices.length - 1);
  const v = Number(value);
  if (spec.max === spec.min) return 0.5;
  if (spec.log && spec.min > 0) return (Math.log(v) - Math.log(spec.min)) / (Math.log(spec.max) - Math.log(spec.min));
  return (v - spec.min) / (spec.max - spec.min);
}

/** The lines of a parallel-coordinates plot: each trial is a line across one axis per setting and a last axis for its score. `best` marks the trial with
 *  the best score. */
export function parallelCoordinates(trials: readonly Trial[], space: SearchSpace, direction: Direction): ParallelData {
  const done = trials.filter(isFinished);
  const scores = done.map((t) => t.value as number);
  const lo = Math.min(...scores);
  const hi = Math.max(...scores);
  const best = done.filter((t) => t.state === "complete").reduce<Trial | null>((b, t) => (!b || (direction === "maximize" ? (t.value as number) > (b.value as number) : (t.value as number) < (b.value as number)) ? t : b), null);
  return {
    axes: space.params.map((spec) => ({
      param: spec.name,
      label: spec.label ?? spec.name,
      from: spec.kind === "categorical" ? String(spec.choices[0]) : short(spec.min),
      to: spec.kind === "categorical" ? String(spec.choices[spec.choices.length - 1]) : short(spec.max),
      ...(spec.kind === "categorical" ? { categories: spec.choices.map(String) } : {}),
    })),
    lines: done.map((t) => ({
      number: t.number,
      state: t.state,
      positions: space.params.map((spec) => position(spec, t.params[spec.name])),
      score: hi === lo ? 0.5 : ((t.value as number) - lo) / (hi - lo),
      best: t.number === best?.number,
    })),
  };
}

/** The best score after each trial, for the progress plot: one point per finished trial in trial order. */
export function bestSoFar(trials: readonly Trial[], direction: Direction): { number: number; value: number; best: number }[] {
  const out: { number: number; value: number; best: number }[] = [];
  let best: number | null = null;
  for (const t of [...trials].sort((a, b) => a.number - b.number)) {
    if (t.state !== "complete" || t.value === null) continue;
    if (best === null || (direction === "maximize" ? t.value > best : t.value < best)) best = t.value;
    out.push({ number: t.number, value: t.value, best });
  }
  return out;
}
