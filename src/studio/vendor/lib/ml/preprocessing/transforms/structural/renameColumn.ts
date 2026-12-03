import type { Transform, DataFrame, TransformResult, ColumnRename } from "../../types";
import { registerTransform } from "../../registry";

interface Params { renames: ColumnRename[]; }
type State = object;

const renameColumn: Transform<Params, State> = {
  id: "rename-column",
  name: "Rename Column",
  category: "structural",
  priority: 8,
  description: "Rename one or more columns.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      renames: { type: "renames", label: "Renames", default: [], required: true },
    },
    required: ["renames"],
  },

  validateParams(params: Params): string | null {
    if (!params.renames?.length) return "Add at least one rename.";
    if (params.renames.some((r) => !r.oldName || !r.newName)) return "Every rename needs both an old and new name.";
    return null;
  },

  fit(): State {
    return {};
  },

  transform(df: DataFrame, params: Params): TransformResult {
    const renameMap = new Map((params.renames ?? []).map((r) => [r.oldName, r.newName]));
    let renamedCount = 0;
    const columns = df.columns.map((c) => {
      const newName = renameMap.get(c.name);
      if (!newName) return c;
      renamedCount++;
      return { ...c, name: newName };
    });
    return { df: { ...df, columns }, diagnostics: [`Renamed ${renamedCount} column(s)`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(renameColumn);
export { renameColumn };
