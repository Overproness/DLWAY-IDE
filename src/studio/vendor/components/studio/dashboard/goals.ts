// dashboard/goals.ts
// Metrics, scorecards and goals. A goal is a number with a target, a direction (more is better, or less), a start and a due date; its value comes from check-ins people make (a number and a note, on a date) or from the
// data (a sum or average of a column of a dataset, with filters); its status — not started, on track, at risk, behind, achieved, overdue — comes from rules the author sets on the progress made, or from a default
// that compares the progress with how much of the time has gone. Goals can sit under a goal and roll up into it. Pure; the scorecard object and the store call it.
import { aggregateCells } from "./aggFns";
import { applyRowFilters } from "./filterEngine";
import type { AggFn, FilterCondition } from "./types";

export type GoalStatus = "notStarted" | "onTrack" | "atRisk" | "behind" | "achieved" | "overdue";
export const STATUS_LABEL: Record<GoalStatus, string> = { notStarted: "Not started", onTrack: "On track", atRisk: "At risk", behind: "Behind", achieved: "Achieved", overdue: "Overdue" };

export interface CheckIn {
  id: string;
  at: number;
  by: string;
  /** The value of the goal on that day, when the check-in gives one. */
  value?: number;
  note?: string;
  /** A status the person set by hand; it holds until the next check-in. */
  status?: GoalStatus;
}

/** "Behind when the progress is under 50%": the first rule that holds sets the status. */
export interface StatusRule {
  status: Exclude<GoalStatus, "notStarted" | "overdue">;
  op: "gte" | "lt";
  percent: number;
}

export interface GoalMeasure {
  datasetId: string;
  field: string;
  agg: AggFn;
  where?: FilterCondition[];
}

export interface Goal {
  id: string;
  name: string;
  owner?: string;
  unit?: string;
  /** More is better ("higher", the default) or less is ("lower": a cost, a delay). */
  direction?: "higher" | "lower";
  start?: number;
  target: number;
  /** The first day (a date, as milliseconds) and the due day. */
  startsAt?: number;
  dueAt?: number;
  /** The value comes from the data when the goal is connected to a column. */
  measure?: GoalMeasure;
  rules?: StatusRule[];
  /** The goal this one is part of. A goal with parts takes its progress from them. */
  parentId?: string;
  weight?: number;
  checkIns: CheckIn[];
}

const DAY = 86_400_000;

/** The rules a goal has when its author gave none: achieved at the target, on track from 80%, at risk from 50%, behind under it. */
export const DEFAULT_RULES: StatusRule[] = [
  { status: "achieved", op: "gte", percent: 100 },
  { status: "onTrack", op: "gte", percent: 80 },
  { status: "atRisk", op: "gte", percent: 50 },
  { status: "behind", op: "lt", percent: 50 },
];

export const checkInsOf = (goal: Goal): CheckIn[] => [...goal.checkIns].sort((a, b) => a.at - b.at);

/** The value of a goal from the data: the aggregate of the column over the rows the filters let through. */
export function measuredValue(measure: GoalMeasure, records: readonly Record<string, unknown>[]): number | null {
  const rows = measure.where?.length ? applyRowFilters(records as Record<string, unknown>[], measure.where) : records;
  if (rows.length === 0 && measure.agg !== "count") return null;
  const value = aggregateCells(rows.map((r) => r[measure.field]), measure.agg);
  return Number.isFinite(value) ? value : null;
}

/** The value now: the latest check-in that gave one, else the data's, else nothing yet. */
export function currentValue(goal: Goal, measured?: number | null): number | null {
  const given = checkInsOf(goal).filter((c) => typeof c.value === "number" && Number.isFinite(c.value));
  if (goal.measure && measured !== undefined && measured !== null) return measured;
  return given.length > 0 ? given[given.length - 1].value! : null;
}

/** How far from the start to the target the value has come, as a fraction (1 is the target, over 1 is past it, under 0 is the wrong way). */
export function progressOf(goal: Goal, value: number | null): number | null {
  if (value === null) return null;
  const start = goal.start ?? 0;
  if (goal.target === start) return value === goal.target ? 1 : value > start ? 1 : 0; // nothing to travel: at it or not
  return (value - start) / (goal.target - start);
}

/** The status of a goal on a day. A status set by hand on the latest check-in holds; then achieved and overdue, then the author's rules (or the default ones) on the progress. `rolled` is the progress its parts add up to, when it has parts. */
export function statusOf(goal: Goal, now: number, measured?: number | null, rolled?: number | null): GoalStatus {
  const latest = checkInsOf(goal).slice(-1)[0];
  if (latest?.status) return latest.status;
  const progress = rolled !== undefined && rolled !== null ? rolled : progressOf(goal, currentValue(goal, measured));
  if (progress === null) return goal.dueAt && now > goal.dueAt ? "overdue" : "notStarted";
  const percent = progress * 100;
  if (percent >= 100) return "achieved";
  if (goal.dueAt && now > goal.dueAt) return "overdue";
  const rules = goal.rules && goal.rules.length > 0 ? goal.rules : undefined;
  if (rules) {
    for (const rule of rules) if (rule.op === "gte" ? percent >= rule.percent : percent < rule.percent) return rule.status;
    return "behind";
  }
  // no rules of its own: with a start and a due day, the progress is compared with the share of the time that has gone
  if (goal.startsAt && goal.dueAt && goal.dueAt > goal.startsAt) {
    const elapsed = Math.min(1, Math.max(0, (now - goal.startsAt) / (goal.dueAt - goal.startsAt)));
    if (elapsed > 0) {
      const ratio = progress / elapsed;
      return ratio >= 0.9 ? "onTrack" : ratio >= 0.6 ? "atRisk" : "behind";
    }
  }
  for (const rule of DEFAULT_RULES) if (rule.op === "gte" ? percent >= rule.percent : percent < rule.percent) return rule.status;
  return "behind";
}

export interface ScorecardRow {
  goal: Goal;
  depth: number;
  value: number | null;
  progress: number | null;
  status: GoalStatus;
  /** The change since the check-in before the latest, when two gave a value. */
  trend: number | null;
  lastCheckIn: CheckIn | null;
  /** No check-in for this many days or more (the goal's value comes from check-ins and nobody has made one lately). */
  stale: boolean;
}

export interface ScorecardOptions {
  now: number;
  /** The rows of each dataset, to work out the goals that are connected to data. */
  records?: (datasetId: string) => readonly Record<string, unknown>[] | undefined;
  /** A goal with no check-in for this many days is stale. */
  staleAfterDays?: number;
}

/** The scorecard: every goal with its value, progress and status, the parts listed under their goal. */
export function scorecard(goals: readonly Goal[], options: ScorecardOptions): ScorecardRow[] {
  const ids = new Set(goals.map((g) => g.id));
  const childrenOf = new Map<string, Goal[]>();
  const roots: Goal[] = [];
  for (const g of goals) {
    if (g.parentId && g.parentId !== g.id && ids.has(g.parentId)) childrenOf.set(g.parentId, [...(childrenOf.get(g.parentId) ?? []), g]);
    else roots.push(g);
  }
  const staleAfter = (options.staleAfterDays ?? 30) * DAY;
  const weightOf = (g: Goal): number => (g.weight && g.weight > 0 ? g.weight : 1);
  const visited = new Set<string>();
  const build = (goal: Goal, depth: number): ScorecardRow[] => {
    visited.add(goal.id);
    const kids = (childrenOf.get(goal.id) ?? []).filter((k) => !visited.has(k.id));
    const lists = kids.map((k) => build(k, depth + 1));
    const kidRows = lists.map((l) => l[0]).filter((r) => r.progress !== null);
    const weight = kidRows.reduce((n, r) => n + weightOf(r.goal), 0);
    const rolled = weight > 0 ? kidRows.reduce((n, r) => n + (r.progress ?? 0) * weightOf(r.goal), 0) / weight : null;
    const measured = goal.measure ? measuredValue(goal.measure, options.records?.(goal.measure.datasetId) ?? []) : undefined;
    const value = currentValue(goal, measured);
    const withValues = checkInsOf(goal).filter((c) => typeof c.value === "number");
    const last = checkInsOf(goal).slice(-1)[0] ?? null;
    const status = statusOf(goal, options.now, measured, rolled);
    const row: ScorecardRow = {
      goal, depth, value, progress: rolled !== null ? rolled : progressOf(goal, value), status,
      trend: withValues.length >= 2 ? withValues[withValues.length - 1].value! - withValues[withValues.length - 2].value! : null,
      lastCheckIn: last,
      stale: !goal.measure && kids.length === 0 && status !== "achieved" && (last ? options.now - last.at >= staleAfter : !!goal.startsAt && options.now - goal.startsAt >= staleAfter),
    };
    return [row, ...lists.flat()];
  };
  const out = roots.flatMap((r) => build(r, 0));
  // goals that are parts of one another in a circle have no root: each is listed on its own
  for (const g of goals) if (!visited.has(g.id)) out.push(...build(g, 0));
  return out;
}

/** A check-in added to a goal, after the checks: a value is a number, the date is not in the future, and there is something to record. */
export function addCheckIn(goal: Goal, input: { id: string; at: number; by: string; value?: unknown; note?: string; status?: GoalStatus }, now: number): { ok: true; goal: Goal } | { ok: false; message: string } {
  let value: number | undefined;
  if (input.value !== undefined && input.value !== null && String(input.value).trim() !== "") {
    value = typeof input.value === "number" ? input.value : Number(String(input.value).trim().replace(/,/g, ""));
    if (!Number.isFinite(value)) return { ok: false, message: `“${String(input.value)}” is not a number.` };
  }
  const note = input.note?.trim();
  if (value === undefined && !note && !input.status) return { ok: false, message: "A check-in needs a value, a note or a status." };
  if (input.at > now + DAY) return { ok: false, message: "A check-in can't be dated in the future." };
  if (goal.measure && value !== undefined) return { ok: false, message: "This goal's value comes from the data, so a check-in can only carry a note or a status." };
  const checkIn: CheckIn = { id: input.id, at: input.at, by: input.by, ...(value !== undefined ? { value } : {}), ...(note ? { note } : {}), ...(input.status ? { status: input.status } : {}) };
  return { ok: true, goal: { ...goal, checkIns: [...goal.checkIns, checkIn] } };
}

/** The history of every goal as a CSV table: one line for each check-in. */
export function checkInsCsv(goals: readonly Goal[]): string {
  const cell = (v: string | number | undefined): string => {
    const s = v === undefined ? "" : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [["goal", "when", "who", "value", "status", "note"].join(",")];
  for (const g of goals) for (const c of checkInsOf(g)) lines.push([g.name, new Date(c.at).toISOString().slice(0, 10), c.by, c.value, c.status ? STATUS_LABEL[c.status] : "", c.note].map(cell).join(","));
  return lines.join("\n");
}

/** A problem with a goal as it is set up, or null. */
export function goalProblem(goal: Partial<Goal>, all: readonly Goal[] = []): string | null {
  if (!goal.name?.trim()) return "Give the goal a name.";
  if (typeof goal.target !== "number" || !Number.isFinite(goal.target)) return "The target must be a number.";
  if (goal.start !== undefined && !Number.isFinite(goal.start)) return "The start must be a number.";
  if (goal.startsAt && goal.dueAt && goal.dueAt < goal.startsAt) return "The due day is before the first day.";
  if (goal.parentId) {
    if (goal.parentId === goal.id) return "A goal can't be part of itself.";
    let at: Goal | undefined = all.find((g) => g.id === goal.parentId);
    for (let hops = 0; at && hops < all.length + 1; hops++) {
      if (at.id === goal.id) return "That would make the goal part of one of its own parts.";
      at = at.parentId ? all.find((g) => g.id === at!.parentId) : undefined;
    }
  }
  for (const rule of goal.rules ?? []) if (!Number.isFinite(rule.percent)) return "A status rule needs a percentage.";
  return null;
}
