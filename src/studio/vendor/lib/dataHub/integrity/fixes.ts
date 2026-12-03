// A role change as a fix (M8, §4.4): the dataset's saved roles with one column changed. A dataset with no roles yet gets one for every column, so the change is the only thing said.

import type { ColumnRole, DatasetMLSchema, MLRole } from "@/lib/dataHub/schema/mlSchema";

export function rolesWith(headers: string[], schema: DatasetMLSchema | undefined, target: string | null, column: string, role: MLRole): ColumnRole[] {
  const kept = new Map((schema?.roles ?? []).map((entry) => [entry.name, entry]));
  return headers.map((name) => {
    const current = kept.get(name) ?? { name, role: (name === target ? "target" : "feature") as MLRole };
    return name === column ? { ...current, role } : current;
  });
}
