// Labels and quality (M8, §4.2 L1 to L4, Q1 and Q2). What it finds are suspects to look at, never errors to fix: a label is only wrong if a person who knows the data says so, so nothing here
// relabels or removes a row by itself.

import { isMissing, keyOf, rowsOf, type ScanContext } from "../context";
import { plural, percent, sampleOf, share } from "../stats";
import type { IntegrityLimits } from "../types";
import type { Found } from "./split";
import { mulberry32 } from "@/lib/repro/seed";

/** L1: rows with the same features and different labels. */
export function conflictingDuplicates(context: ScanContext, limits: IntegrityLimits): Found[] {
  if (context.task !== "classification" || !context.target || context.keyFeatures.length === 0) return [];
  const target = context.columns.get(context.target)!;
  const columns = context.keyFeatures.map((name) => context.columns.get(name)!);
  const groups = new Map<string, { rows: number[]; labels: Set<string> }>();
  for (let row = 0; row < context.n; row++) {
    if (isMissing(target[row])) continue;
    const key = columns.map((column) => keyOf(column[row])).join("\u0001");
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { rows: [], labels: new Set() }));
    group.rows.push(row);
    group.labels.add(keyOf(target[row]));
  }
  const conflicts = [...groups.values()].filter((g) => g.labels.size > 1);
  if (conflicts.length === 0) return [];
  const rows = conflicts.flatMap((g) => g.rows);
  const fraction = share(rows.length, context.n);
  return [
    {
      id: "L1:conflicts",
      check: "L1",
      category: "labels",
      severity: fraction >= 0.005 ? "warning" : "info",
      title: `${plural(rows.length, "row")} (${percent(fraction)}) share their features with a row that has another label`,
      why: "Rows that look the same to the model but carry different labels cannot all be right. Either some are mislabelled or the features do not hold what separates them. A model can do no better on them than guess.",
      measure: { affectedRows: rows.length, share: fraction },
      evidence: { rows: rows.slice(0, limits.evidence), pairs: conflicts.slice(0, limits.evidence).map((g) => [g.rows[0], g.rows[1]] as [number, number]), limit: limits.evidence },
      fixes: [{ kind: "review", label: "Look at the conflicting rows" }],
    },
  ];
}

/** L3: a class with under 5% of the training rows. */
export function imbalance(context: ScanContext): Found[] {
  if (context.task !== "classification" || !context.target) return [];
  const target = context.columns.get(context.target)!;
  const rows = rowsOf(context, "train").filter((row) => !isMissing(target[row]));
  const base = rows.length > 0 ? rows : target.map((_, i) => i).filter((i) => !isMissing(target[i]));
  const counts = new Map<string, number>();
  for (const row of base) counts.set(keyOf(target[row]), (counts.get(keyOf(target[row])) ?? 0) + 1);
  if (counts.size < 2 || counts.size > 50) return [];
  const [rarest, n] = [...counts].reduce((a, b) => (b[1] < a[1] ? b : a));
  const fraction = share(n, base.length);
  if (fraction >= 0.05) return [];
  return [
    {
      id: "L3:imbalance",
      check: "L3",
      category: "labels",
      severity: "info",
      title: `${rarest} is ${percent(fraction)} of the training rows (${plural(n, "row")})`,
      why: "A model can score well by never predicting a rare class. Look at precision and recall for it, not accuracy alone.",
      measure: { affectedRows: n, share: fraction },
      evidence: { values: [rarest], limit: 1 },
      fixes: [{ kind: "review", label: "Balance the classes (Transform)" }],
    },
  ];
}

/** L4: rows with no label. */
export function missingTargets(context: ScanContext): Found[] {
  if (!context.target) return [];
  const target = context.columns.get(context.target)!;
  const missing = target.map((v, i) => (isMissing(v) ? i : -1)).filter((i) => i >= 0);
  if (missing.length === 0) return [];
  return [
    {
      id: "L4:missing",
      check: "L4",
      category: "labels",
      severity: "warning",
      title: `${plural(missing.length, "row")} ha${missing.length === 1 ? "s" : "ve"} no ${context.target}`,
      why: "A row with no label teaches nothing and cannot be scored; depending on how it is handled it is dropped or counted as a class of its own.",
      measure: { affectedRows: missing.length, share: share(missing.length, context.n) },
      evidence: { rows: missing.slice(0, 50), limit: 50 },
      fixes: [{ kind: "review", label: "Look at the rows" }],
    },
  ];
}

/** Q1 and Q2: a feature that is the same in every row, or empty in most. */
export function columnQuality(context: ScanContext): Found[] {
  const out: Found[] = [];
  for (const column of context.features) {
    const values = context.columns.get(column)!;
    const present = values.filter((v) => !isMissing(v));
    if (present.length === 0) continue;
    if (present.length === context.n && context.n >= 2 && new Set(present.map(keyOf)).size === 1) {
      out.push({ id: `Q1:${column}`, check: "Q1", category: "quality", severity: "info", title: `${column} is ${keyOf(present[0])} in every row`, why: "A column that never changes tells a model nothing.", measure: { affectedRows: context.n, share: 1 }, evidence: { columns: [column], limit: 1 }, fixes: [{ kind: "role", label: `Do not use ${column} as a feature`, column, role: "ignore" }] });
    } else if (present.length < context.n * 0.5) {
      out.push({ id: `Q2:${column}`, check: "Q2", category: "quality", severity: "info", title: `${column} is empty in ${percent(1 - present.length / context.n)} of the rows`, why: "A column that is mostly empty gives a model little to work with, and how the gaps are filled can matter more than the values.", measure: { affectedRows: context.n - present.length, share: 1 - present.length / context.n }, evidence: { columns: [column], limit: 1 }, fixes: [{ kind: "review", label: "Fill or drop it (Transform)" }] });
    }
  }
  return out;
}

// ── L2 ─────────────────────────────────────────────────────────────────────────────────────────

/** L2 (deep): rows whose nearest neighbours mostly carry another label. A suspect, ranked; at most the top 1% are listed. */
export function neighbourDisagreement(context: ScanContext, limits: IntegrityLimits): { findings: Found[]; note: string | null } {
  if (context.task !== "classification" || !context.target) return { findings: [], note: null };
  const target = context.columns.get(context.target)!;
  // Features as numbers: a number standardised, a category with a few levels one-hot.
  const columns: { values: number[] }[] = [];
  for (const name of context.features.slice(0, 40)) {
    const values = context.columns.get(name)!;
    const kind = context.kinds.get(name);
    if (kind === "numeric") {
      const nums = values.map((v) => (isMissing(v) ? Number.NaN : Number(v)));
      const finite = nums.filter(Number.isFinite);
      if (finite.length < 2) continue;
      const mean = finite.reduce((a, b) => a + b, 0) / finite.length;
      const sd = Math.sqrt(finite.reduce((a, b) => a + (b - mean) ** 2, 0) / finite.length) || 1;
      columns.push({ values: nums.map((v) => (Number.isFinite(v) ? (v - mean) / sd : 0)) });
    } else if (kind === "categorical") {
      const levels = [...new Set(values.filter((v) => !isMissing(v)).map(keyOf))];
      if (levels.length < 2 || levels.length > 10) continue;
      for (const level of levels) columns.push({ values: values.map((v) => (keyOf(v) === level ? 1 : 0)) });
    }
  }
  if (columns.length === 0) return { findings: [], note: "L2 had no numeric or small-category feature to measure distance with" };
  const labelled = target.map((v, i) => (isMissing(v) ? -1 : i)).filter((i) => i >= 0);
  const k = 10;
  if (labelled.length < k * 3) return { findings: [], note: null };
  const rows = sampleOf(labelled, limits.neighbourRows);
  const dimensions = columns.length;
  const matrix = rows.map((row) => columns.map((c) => c.values[row]));
  const labels = rows.map((row) => keyOf(target[row]));
  const suspects: { row: number; disagreement: number; given: string; among: string }[] = [];
  for (let i = 0; i < rows.length; i++) {
    const best: { d: number; j: number }[] = [];
    for (let j = 0; j < rows.length; j++) {
      if (j === i) continue;
      let d = 0;
      for (let c = 0; c < dimensions; c++) {
        const diff = matrix[i][c] - matrix[j][c];
        d += diff * diff;
      }
      if (best.length < k) {
        best.push({ d, j });
        if (best.length === k) best.sort((a, b) => a.d - b.d);
      } else if (d < best[k - 1].d) {
        best[k - 1] = { d, j };
        best.sort((a, b) => a.d - b.d);
      }
    }
    const counts = new Map<string, number>();
    for (const { j } of best) counts.set(labels[j], (counts.get(labels[j]) ?? 0) + 1);
    const [commonest, n] = [...counts].reduce((a, b) => (b[1] > a[1] ? b : a));
    const agree = counts.get(labels[i]) ?? 0;
    if (commonest !== labels[i] && agree / k <= 0.2 && n / k >= 0.7) suspects.push({ row: rows[i], disagreement: 1 - agree / k, given: labels[i], among: commonest });
  }
  if (suspects.length === 0) return { findings: [], note: rows.length < labelled.length ? `L2 looked at ${rows.length.toLocaleString("en-US")} of ${labelled.length.toLocaleString("en-US")} rows` : null };
  suspects.sort((a, b) => b.disagreement - a.disagreement);
  const listed = suspects.slice(0, Math.max(limits.evidence, Math.ceil(rows.length * 0.01)));
  void mulberry32;
  return {
    findings: [
      {
        id: "L2:neighbours",
        check: "L2",
        category: "labels",
        severity: "info",
        title: `${plural(suspects.length, "row")} look${suspects.length === 1 ? "s" : ""} more like another class than their own, among their ${k} nearest neighbours`,
        why: "These are suspects, not errors: a label can be right and still be unusual. Someone who knows the data should look at the rows at the top.",
        measure: { affectedRows: suspects.length, share: share(suspects.length, rows.length) },
        evidence: { rows: listed.map((s) => s.row).slice(0, limits.evidence), values: listed.slice(0, 5).map((s) => `${s.given} (neighbours say ${s.among})`), limit: limits.evidence },
        fixes: [{ kind: "review", label: "Look at the suspects, most doubtful first" }],
      },
    ],
    note: rows.length < labelled.length ? `L2 looked at ${rows.length.toLocaleString("en-US")} of ${labelled.length.toLocaleString("en-US")} rows` : null,
  };
}
