// Maps a detected QualityIssue (qualityIssues.ts) to the exact Transform step that fixes it —
// ProfileView's "Fix in Transform" opens the Transform window with this step already seeded, for
// the user to review, tweak, and Apply. This is artboard 8a's "every ⚠ links to Transform", made
// concrete: not just "opens Transform" but "opens Transform ready to fix this specific thing".
//
// Kept as its own tiny, dependency-light module (types only) so it's unit-testable without
// pulling in ProfileView's whole client-component import graph (createEngine, loadDatasetSource…).

import type { ColumnProfile } from "../eda";
import type { QualityIssue } from "./qualityIssues";
import type { StepSpec } from "../transform/session";

const fmt = (n: number) => String(Number(n.toFixed(6)));

/** Returns [] when the fix can't be fully specified from what's on hand — an outlier fix needs
 *  the column's mean/std, which only its numeric ColumnProfile carries. */
export function seedStepsForIssue(issue: QualityIssue, profile: ColumnProfile | null | undefined): StepSpec[] {
  switch (issue.kind) {
    case "outliers": {
      if (!profile?.numeric) return [];
      const { mean, std } = profile.numeric;
      return [
        {
          transformId: "filter-rows",
          params: {
            conditions: [{ column: issue.column, operator: "between", value: fmt(mean - 3 * std), valueTo: fmt(mean + 3 * std) }],
          },
          label: `Keep ${issue.column} within 3σ`,
        },
      ];
    }
    case "outliers-iqr":
      // Only seeded, never applied: the user reviews the step in Transform and decides whether to
      // keep it. Rows outside the fences are dropped; the bounds stay editable in the step.
      return [
        {
          transformId: "filter-rows",
          params: {
            conditions: [{ column: issue.column, operator: "between", value: fmt(issue.lower), valueTo: fmt(issue.upper) }],
          },
          label: `Remove ${issue.column} outliers (1.5 x IQR)`,
        },
      ];
    case "constant-column":
      return [{ transformId: "drop-constant-columns", params: { ignoreColumns: [] }, label: "Drop constant columns" }];
    case "mixed-type":
      return [
        {
          transformId: "cast-type",
          params: { columns: { [issue.column]: { targetType: "float64", onFailure: "null" } } },
          label: `Cast ${issue.column} to number`,
        },
      ];
    case "duplicate-rows":
      return [{ transformId: "deduplicate-rows", params: { keepFirst: true }, label: "Remove duplicate rows" }];
  }
}
