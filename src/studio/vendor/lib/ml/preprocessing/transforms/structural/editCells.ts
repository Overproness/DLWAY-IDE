import type { Transform, DataFrame, TransformResult, CellValue } from "../../types";
import { registerTransform } from "../../registry";

/** One cell the person changed by hand, as Excel would let them: this cell, not every cell that holds the same value. */
export interface CellEdit {
  column: string;
  /** Where the cell was, in the rows going into this step: its position (0 is the first row). */
  row: number;
  /** A column that told the rows apart when the edit was made (an id), and this row's value in it. When present the row is found by it, so
   *  the edit still lands on the right row if an earlier step reorders or removes rows. */
  key?: { column: string; value: CellValue };
  /** What the cell held when it was edited. The edit only applies while the cell still holds this, so a row that moved can never be
   *  overwritten by an edit meant for another. */
  from: CellValue;
  to: CellValue;
}

interface Params {
  edits: CellEdit[];
}
type State = object;

const same = (a: CellValue | undefined, b: CellValue | undefined): boolean => {
  const blank = (v: CellValue | undefined) => v === null || v === undefined || v === "";
  if (blank(a) || blank(b)) return blank(a) && blank(b);
  return String(a) === String(b);
};

export function editsOf(raw: unknown): CellEdit[] {
  return (Array.isArray(raw) ? raw : []).filter((e): e is CellEdit => !!e && typeof e === "object" && typeof (e as CellEdit).column === "string" && typeof (e as CellEdit).row === "number");
}

const editCells: Transform<Params, State> = {
  id: "edit-cells",
  name: "Edited Cells",
  category: "structural",
  priority: 4,
  description: "Cells changed by hand. Each edit applies to that one cell, and only while the cell still holds the value that was edited.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      // Built by editing cells in the grid and listed by the step's own form; there is nothing to type here.
      edits: { type: "string", label: "Edited cells", default: [] },
    },
  },

  fit(): State {
    return {};
  },

  transform(df: DataFrame, params: Params): TransformResult {
    const edits = editsOf(params.edits);
    if (edits.length === 0) return { df, diagnostics: ["No cells edited"] };
    const columns = df.columns.map((c) => ({ ...c, values: c.values.slice() }));
    const byName = new Map(columns.map((c) => [c.name, c]));
    const diagnostics: string[] = [];
    let applied = 0;
    for (const edit of edits) {
      const target = byName.get(edit.column);
      if (!target) {
        diagnostics.push(`Column "${edit.column}" is no longer there, so its edit was skipped`);
        continue;
      }
      // Find the row: by the id it had when edited if that column is still there, else by position.
      let row = edit.row;
      const keyColumn = edit.key ? byName.get(edit.key.column) : undefined;
      if (edit.key && keyColumn) {
        row = keyColumn.values.findIndex((v) => same(v, edit.key!.value));
        if (row < 0) {
          diagnostics.push(`${edit.key.column} ${String(edit.key.value)} is no longer in the data, so its ${edit.column} edit was skipped`);
          continue;
        }
      }
      if (row < 0 || row >= df.rowCount) {
        diagnostics.push(`Row ${edit.row + 1} is no longer in the data, so its ${edit.column} edit was skipped`);
        continue;
      }
      if (!same(target.values[row], edit.from)) {
        diagnostics.push(`${edit.column}, row ${row + 1}: expected "${String(edit.from ?? "")}" but found "${String(target.values[row] ?? "")}", so the edit was skipped`);
        continue;
      }
      target.values[row] = edit.to;
      applied++;
    }
    diagnostics.unshift(`Edited ${applied} cell${applied === 1 ? "" : "s"}`);
    return { df: { ...df, columns }, diagnostics };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(editCells);
export { editCells };
