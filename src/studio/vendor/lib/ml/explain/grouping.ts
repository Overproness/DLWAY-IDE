// One-hot columns that came from one column (plan_basic, plan_plus, plan_pro) are really one feature, so an explanation can show them as that feature,
// their SHAP values added together (the sum still adds up to the prediction), and permutation importance can shuffle them together.
//
// Which columns belong together is DETECTED from the data: PrepFlow does not keep the lineage of an encoder's columns, so nothing says where
// `plan_pro` came from. A set is taken to be one when its names share a prefix before the last underscore, it has at least two columns, every
// value in each is 0 or 1, and no row has more than one of them on. A set with an odd shape is left alone.

import type { ShapExplanation } from "./types";

type Row = Record<string, unknown>;

export interface FeatureGroup {
  /** What the group is called: the shared prefix, the column it came from. */
  name: string;
  /** Positions in the feature list. */
  columns: number[];
}

/** The one-hot sets among a model's feature columns, found from the rows. */
export function detectOneHotGroups(features: readonly string[], records: readonly Row[]): FeatureGroup[] {
  const byPrefix = new Map<string, number[]>();
  features.forEach((name, j) => {
    const cut = name.lastIndexOf("_");
    if (cut <= 0 || cut === name.length - 1) return;
    const prefix = name.slice(0, cut);
    byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), j]);
  });
  const groups: FeatureGroup[] = [];
  for (const [name, columns] of byPrefix) {
    if (columns.length < 2) continue;
    // A real column with the prefix as its own name means the underscores are part of ordinary names.
    if (features.includes(name)) continue;
    const binary = columns.every((j) => records.every((r) => {
      const v = r[features[j]];
      return v === 0 || v === 1 || v === "0" || v === "1" || v === true || v === false || v === null || v === undefined || v === "";
    }));
    if (!binary) continue;
    const exclusive = records.every((r) => columns.filter((j) => Number(r[features[j]]) === 1).length <= 1);
    if (exclusive) groups.push({ name, columns });
  }
  return groups;
}

/** The groups as the lists of column positions permutation importance shuffles together: each group, and every other column on its own. */
export function groupsForPermutation(features: readonly string[], groups: readonly FeatureGroup[]): number[][] {
  const grouped = new Set(groups.flatMap((g) => g.columns));
  return [...groups.map((g) => [...g.columns]), ...features.map((_, j) => [j]).filter(([j]) => !grouped.has(j))];
}

/** An explanation with each group shown as one feature. The values of a group are added, so everything still adds up; its displayed value is which
 *  category is on. */
export function groupExplanation(explanation: ShapExplanation, groups: readonly FeatureGroup[]): ShapExplanation {
  if (groups.length === 0) return explanation;
  const grouped = new Set(groups.flatMap((g) => g.columns));
  const plan: { name: string; columns: number[]; group?: FeatureGroup }[] = [
    ...explanation.features.map((name, j) => ({ name, columns: [j] })).filter((p) => !grouped.has(p.columns[0])),
    ...groups.map((g) => ({ name: g.name, columns: g.columns, group: g })),
  ];
  const features = plan.map((p) => p.name);
  return {
    ...explanation,
    features,
    rows: explanation.rows.map((row) => ({
      ...row,
      shap: plan.map((p) => p.columns.reduce((s, j) => s + row.shap[j], 0)),
      values: plan.map((p) => {
        if (!p.group) return row.values[p.columns[0]];
        const on = p.columns.find((j) => Number(row.values[j]) === 1);
        return on === undefined ? "(none)" : explanation.features[on].slice(p.name.length + 1);
      }),
    })),
  };
}
