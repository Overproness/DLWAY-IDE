// The findings of the split checks (S1, S3 to S6), made from counts and a few row ids, so the check over rows in memory (split.ts) and the check in SQL over a large table (../sqlScan.ts)
// say the same thing in the same words.

import { plural, share } from "../stats";
import type { IntegrityFinding, Part, Severity } from "../types";

export type Found = Omit<IntegrityFinding, "points">;

export interface Copies {
  where: string;
  evalCount: number;
  affected: number;
  sameLabel: number;
  hasTarget: boolean;
  part: Part;
  /** Some of the held-out rows that are copies, and pairs of (training row, held-out row). */
  rows: number[];
  pairs: [number, number][];
  /** Every held-out row that is a copy, when known, for the removal fix. */
  allRows?: number[];
  limit: number;
}

export function s1Finding(c: Copies): Found {
  const fraction = share(c.affected, c.evalCount);
  const severity: Severity = c.affected >= 10 || fraction >= 0.01 ? "blocking" : "warning";
  return {
    id: "S1:features",
    check: "S1",
    category: "split",
    severity,
    title: `${plural(c.affected, `${c.where} row`)} ${c.affected === 1 ? "is" : "are"} also in training${c.hasTarget ? ` (${plural(c.sameLabel, "row")} with the same label)` : ""}`,
    why: "A model scored on rows it was trained on looks better than it is. Every number measured on this split is too optimistic by the share of the rows that were seen.",
    measure: { affectedRows: c.affected, share: fraction, score: c.hasTarget ? share(c.sameLabel, c.affected) : undefined },
    evidence: { rows: c.rows, pairs: c.pairs, limit: c.limit },
    fixes: [
      { kind: "remove-rows", label: `Remove the ${c.affected === 1 ? "copy" : "copies"} from ${c.where}`, part: c.part, rows: c.allRows ?? c.rows },
      { kind: "resplit", label: "Split again so copies stay together", mode: "grouped" },
      { kind: "review", label: "Look at the rows" },
    ],
  };
}

export function s3Finding(g: { column: string; declared: boolean; where: string; shared: number; values: string[]; affected: number; evalCount: number; rows: number[]; limit: number }): Found {
  const { column, declared } = g;
  return {
    id: `S3:${column}`,
    check: "S3",
    category: "split",
    severity: declared ? "blocking" : "warning",
    title: `${plural(g.shared, column)} ${g.shared === 1 ? "has" : "have"} rows in training and in ${g.where} (${plural(g.affected, "row")})`,
    why: declared
      ? `Rows of the same ${column} resemble each other, so a model that has seen one scores well on the others without having learned anything general.`
      : `${column} looks like it names a group (a person, a customer) whose rows are alike. If it does, a model scored on rows of a ${column} it was trained on looks better than it is. Confirm whether it is a group.`,
    measure: { affectedRows: g.affected, share: share(g.affected, g.evalCount) },
    evidence: { rows: g.rows, columns: [column], values: g.values.slice(0, 10), limit: g.limit },
    fixes: [
      { kind: "resplit", label: `Split again, grouped by ${column}`, mode: "grouped", column },
      ...(declared ? [] : [{ kind: "role" as const, label: `Mark ${column} as a group`, column, role: "group" as const }]),
    ],
  };
}

export function s4Finding(t: { column: string; where: string; early: number; evalCount: number; ordered: boolean; rows: number[]; limit: number }): Found {
  return {
    id: `S4:${t.column}`,
    check: "S4",
    category: "split",
    severity: t.ordered ? "blocking" : "warning",
    title: `${plural(t.early, `${t.where} row`)} ${t.early === 1 ? "is" : "are"} older than the newest training row (by ${t.column})`,
    why: t.ordered ? "This data is ordered in time, so a model must be scored on rows later than the ones it learned from. Scored on earlier rows it has seen the future." : "The held-out rows are older than most of the training rows, so the model is being asked about the past from what it learned of the present.",
    measure: { affectedRows: t.early, share: share(t.early, t.evalCount) },
    evidence: { rows: t.rows, columns: [t.column], limit: t.limit },
    fixes: [{ kind: "resplit", label: `Split by time, on ${t.column}`, mode: "time", column: t.column }],
  };
}

export function s5Findings(s: { where: string; absent: string[]; absentRows: number; evalCount: number; rows: number[]; thin: string[]; trainClasses: number }): Found[] {
  const out: Found[] = [];
  if (s.absent.length > 0) {
    out.push({
      id: "S5:absent",
      check: "S5",
      category: "split",
      severity: "blocking",
      title: `${plural(s.absent.length, "class", "classes")} in ${s.where} never appear${s.absent.length === 1 ? "s" : ""} in training: ${s.absent.slice(0, 5).join(", ")}${s.absent.length > 5 ? "…" : ""}`,
      why: "A model cannot predict a class it has never been shown, so those rows can only be wrong.",
      measure: { affectedRows: s.absentRows, share: share(s.absentRows, s.evalCount) },
      evidence: { rows: s.rows.slice(0, 50), values: s.absent.slice(0, 10), limit: 50 },
      fixes: [{ kind: "resplit", label: "Split again, stratified by the target", mode: "stratified" }],
    });
  }
  if (s.thin.length > 0) {
    out.push({
      id: "S5:thin",
      check: "S5",
      category: "split",
      severity: "warning",
      title: `${plural(s.thin.length, "class", "classes")} ${s.thin.length === 1 ? "has" : "have"} one training row: ${s.thin.slice(0, 5).join(", ")}${s.thin.length > 5 ? "…" : ""}`,
      why: "A class with one example cannot be learned, only remembered.",
      measure: { affectedRows: s.thin.length, share: share(s.thin.length, s.trainClasses) },
      evidence: { values: s.thin.slice(0, 10), limit: 10 },
      fixes: [{ kind: "review", label: "Look at the classes" }],
    });
  }
  return out;
}

/** S6 from the rows in each part, the classes there are, and the ones each held-out part lacks. */
export function s6Findings(counts: Record<Part, number>, n: number, missing: Partial<Record<"validation" | "test", string[]>>, classes: number | null): Found[] {
  const out: Found[] = [];
  if (counts.train === 0) {
    out.push({ id: "S6:no-train", check: "S6", category: "split", severity: "blocking", title: "No row is in training", why: "Nothing can be learned without training rows. The split column may not say train, or the values may be written another way.", measure: { affectedRows: 0, share: 0 }, evidence: { limit: 0 }, fixes: [{ kind: "review", label: "Check the split column" }] });
  } else if (counts.validation + counts.test === 0) {
    out.push({ id: "S6:no-eval", check: "S6", category: "split", severity: "warning", title: "No row is held out for validation or test", why: "Without held-out rows a run can only report how well the model fits what it was taught.", measure: { affectedRows: 0, share: 0 }, evidence: { limit: 0 }, fixes: [{ kind: "resplit", label: "Hold some rows out", mode: "random" }] });
  }
  for (const part of ["validation", "test"] as const) {
    if (counts[part] > 0 && counts[part] < 30) out.push({ id: `S6:small:${part}`, check: "S6", category: "split", severity: "warning", title: `The ${part} part has ${plural(counts[part], "row")}`, why: "Fewer than 30 rows is too few for a score to mean much: one row moves it by several points.", measure: { affectedRows: counts[part], share: share(counts[part], n) }, evidence: { limit: 0 }, fixes: [{ kind: "resplit", label: "Split again with a larger share", mode: "stratified" }] });
  }
  if (classes !== null && classes <= 50) {
    for (const part of ["validation", "test"] as const) {
      const absent = missing[part] ?? [];
      if (counts[part] === 0 || absent.length === 0 || out.some((f) => f.id === `S6:small:${part}`)) continue;
      out.push({ id: `S6:classes:${part}`, check: "S6", category: "split", severity: "warning", title: `${plural(absent.length, "class", "classes")} ${absent.length === 1 ? "has" : "have"} no row in ${part}: ${absent.slice(0, 5).join(", ")}${absent.length > 5 ? "…" : ""}`, why: "A score on this part says nothing about a class it holds no example of.", measure: { affectedRows: absent.length, share: share(absent.length, classes) }, evidence: { values: absent.slice(0, 10), limit: 10 }, fixes: [{ kind: "resplit", label: "Split again, stratified by the target", mode: "stratified" }] });
    }
  }
  return out;
}
