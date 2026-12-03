// What the Transform window's column header menu does, as the change it makes to the list of steps. Each action either EXTENDS the step
// before it, when that step is the same kind of change (three renames in a row are one "Renamed columns" step, as in Power Query), or adds a
// new step. Pure and dependency-free so the rules can be tested without a screen.

import { castSpecsOf } from "../../ml/preprocessing/castSpecs";
import { editsOf, type CellEdit } from "../../ml/preprocessing/transforms/structural/editCells";
import type { CastTargetType } from "../../ml/preprocessing/transforms/structural/castType";
import type { CellValue, FilterCondition, PipelineStep, ValueMapping } from "../../ml/preprocessing/types";

export type StepEdit = { kind: "add"; transformId: string; params: Record<string, unknown> } | { kind: "update"; stepId: string; params: Record<string, unknown> };
/** A step that goes away (a Filter rows step left with no conditions). */
export type StepRemoval = { kind: "remove"; stepId: string };

/** The step that was added last, if it is on and is `transformId`. A disabled step, or one with something after it, is not extended. */
function lastStep(steps: readonly PipelineStep[], transformId: string): PipelineStep | null {
  const last = steps[steps.length - 1];
  return last && last.enabled && last.transformId === transformId ? last : null;
}

const asList = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

export function renameColumnEdit(steps: readonly PipelineStep[], oldName: string, newName: string): StepEdit {
  const last = lastStep(steps, "rename-column");
  const renames = asList<{ oldName: string; newName: string }>(last?.params.renames);
  // A column renamed earlier in this same step is renamed again from its ORIGINAL name: a→b then b→c is one rename a→c.
  const chained = renames.findIndex((r) => r.newName === oldName);
  const next = chained >= 0 ? renames.map((r, i) => (i === chained ? { ...r, newName } : r)) : [...renames, { oldName, newName }];
  const cleaned = next.filter((r) => r.oldName !== r.newName);
  return last ? { kind: "update", stepId: last.id, params: { ...last.params, renames: cleaned } } : { kind: "add", transformId: "rename-column", params: { renames: cleaned } };
}

/** Rename the value `from` (and any others given) to `to` in `column`. */
export function replaceValuesEdit(steps: readonly PipelineStep[], column: string, from: string[], to: string): StepEdit {
  const last = lastStep(steps, "standardize-values");
  const sameColumn = last && last.params.column === column ? last : null;
  const existing = asList<ValueMapping>(sameColumn?.params.mappings);
  const fromSet = new Set(from);
  // The tool maps each ORIGINAL value once, in a single pass. A value earlier steps turned into "M" now shows as "M": renaming "M" to "Mr"
  // has to change where those earlier mappings point too, or "Male" would stay on "M".
  const composed = existing.map((m) => (fromSet.has(m.toValue) ? { ...m, toValue: to } : m));
  const mappings = [...composed, { fromValues: from, toValue: to }].filter((m) => !(m.fromValues.length === 1 && m.fromValues[0] === m.toValue));
  const params = { column, mappings, unmappedBehavior: "leave_as_is" };
  return sameColumn ? { kind: "update", stepId: sameColumn.id, params } : { kind: "add", transformId: "standardize-values", params };
}

export type ValueSelection = { mode: "keep"; values: string[]; includeBlank: boolean } | { mode: "drop"; values: string[] };

/** Keep only the picked values (or drop the unpicked ones when the list is too long to show whole). */
export function filterValuesEdit(steps: readonly PipelineStep[], column: string, selection: ValueSelection): StepEdit {
  const condition: FilterCondition =
    selection.mode === "keep"
      ? { column, operator: "in_list", values: selection.values, ...(selection.includeBlank ? { includeBlank: true } : {}) }
      : { column, operator: "not_in_list", values: selection.values };
  return addCondition(steps, condition);
}

/** Keep rows by a condition on one column: "contains", "greater than", "is empty"… */
export function filterConditionEdit(steps: readonly PipelineStep[], condition: FilterCondition): StepEdit {
  return addCondition(steps, condition);
}

/** Conditions of which a column has only one at a time: a second pick from the list of values, the tree of dates, or "top 10" / "above average" replaces the first. A
 *  range (greater than 5, then less than 10) adds up instead. */
const ONE_PER_COLUMN = new Set<string>(["in_list", "not_in_list", "date_in", "top_n", "bottom_n", "above_average", "below_average"]);

function addCondition(steps: readonly PipelineStep[], condition: FilterCondition): StepEdit {
  const last = lastStep(steps, "filter-rows");
  const conditions = asList<FilterCondition>(last?.params.conditions);
  // Only an ALL-of filter that keeps what matches is extended: adding to an ANY-of filter, or to one that removes the rows that match, would change what the earlier conditions mean.
  if (last && (last.params.logic ?? "AND") === "AND" && (last.params.action ?? "keep") === "keep" && conditions.length > 0) {
    // A second pick of that kind on the same column replaces the first: the newest pick is the one that counts.
    const kept = ONE_PER_COLUMN.has(condition.operator) ? conditions.filter((c) => !(c.column === condition.column && ONE_PER_COLUMN.has(c.operator))) : conditions;
    return { kind: "update", stepId: last.id, params: { ...last.params, conditions: [...kept, condition], logic: "AND" } };
  }
  return { kind: "add", transformId: "filter-rows", params: { conditions: [condition], logic: "AND" } };
}

/** The columns the recipe filters on, for the funnel on their menu. */
export function filteredColumns(steps: readonly PipelineStep[]): Set<string> {
  const out = new Set<string>();
  for (const step of steps) {
    if (!step.enabled || step.transformId !== "filter-rows") continue;
    for (const c of asList<FilterCondition>(step.params.conditions)) if (c.column) out.add(c.column);
  }
  return out;
}

/** "Clear filter from this column": its conditions come out of every Filter rows step, and a step left with none is removed. */
export function clearColumnFilterEdits(steps: readonly PipelineStep[], column: string): (StepEdit | StepRemoval)[] {
  const edits: (StepEdit | StepRemoval)[] = [];
  for (const step of steps) {
    if (step.transformId !== "filter-rows") continue;
    const conditions = asList<FilterCondition>(step.params.conditions);
    if (!conditions.some((c) => c.column === column)) continue;
    const kept = conditions.filter((c) => c.column !== column);
    edits.push(kept.length === 0 ? { kind: "remove", stepId: step.id } : { kind: "update", stepId: step.id, params: { ...step.params, conditions: kept } });
  }
  return edits;
}

/** The edits after one more cell was changed: changing the same cell again keeps what it ORIGINALLY held, and changing it back to that removes the edit. */
function withCellEdit(existing: CellEdit[], edit: CellEdit): CellEdit[] {
  const same = (e: CellEdit) => e.column === edit.column && (edit.key && e.key ? String(e.key.value) === String(edit.key.value) : e.row === edit.row);
  const previous = existing.find(same);
  const merged: CellEdit = previous ? { ...edit, from: previous.from } : edit;
  const blank = (v: unknown) => v === null || v === undefined || v === "";
  const revertsToOriginal = blank(merged.from) ? blank(merged.to) : String(merged.from) === String(merged.to);
  const others = existing.filter((e) => !same(e));
  return revertsToOriginal ? others : [...others, merged];
}

/** One cell the person changed. Edits collect in a single "Edited cells" step. */
export function editCellEdit(steps: readonly PipelineStep[], edit: CellEdit): StepEdit {
  return editCellsEdit(steps, [edit]);
}

/** Several cells changed at once (Delete over a selection, a block pasted from Excel): all of them join the one "Edited cells" step. */
export function editCellsEdit(steps: readonly PipelineStep[], edits: readonly CellEdit[]): StepEdit {
  const last = lastStep(steps, "edit-cells");
  const merged = edits.reduce((all, edit) => withCellEdit(all, edit), editsOf(last?.params.edits));
  return last ? { kind: "update", stepId: last.id, params: { ...last.params, edits: merged } } : { kind: "add", transformId: "edit-cells", params: { edits: merged } };
}

/** A column dragged to a new place: `toIndex` is where it ends up among `columnOrder` (the columns as they are now). One Reorder step, extended by the next drag. */
export function moveColumnEdit(steps: readonly PipelineStep[], columnOrder: readonly string[], column: string, toIndex: number): StepEdit {
  const without = columnOrder.filter((c) => c !== column);
  const at = Math.max(0, Math.min(toIndex, without.length));
  const ordered = [...without.slice(0, at), column, ...without.slice(at)];
  const last = lastStep(steps, "reorder-columns");
  return last ? { kind: "update", stepId: last.id, params: { ...last.params, orderedColumns: ordered } } : { kind: "add", transformId: "reorder-columns", params: { orderedColumns: ordered } };
}

/** The edits a step list currently holds in its LAST step, if that is an "Edited cells" step. */
export function pendingCellEdits(steps: readonly PipelineStep[]): CellEdit[] {
  return editsOf(lastStep(steps, "edit-cells")?.params.edits);
}

export function sortEdit(steps: readonly PipelineStep[], column: string, direction: "asc" | "desc"): StepEdit {
  const last = lastStep(steps, "sort-rows");
  const params = { columns: [{ column, direction }] };
  return last ? { kind: "update", stepId: last.id, params } : { kind: "add", transformId: "sort-rows", params };
}

export function changeTypeEdit(steps: readonly PipelineStep[], column: string, target: CastTargetType): StepEdit {
  const last = lastStep(steps, "cast-type");
  const specs = castSpecsOf(last?.params.columns);
  const onFailure = Object.values(specs)[0]?.onFailure ?? "null";
  const params = { columns: { ...specs, [column]: { targetType: target, onFailure } } };
  return last ? { kind: "update", stepId: last.id, params } : { kind: "add", transformId: "cast-type", params };
}

export function removeColumnEdit(steps: readonly PipelineStep[], column: string): StepEdit {
  return removeColumnsEdit(steps, [column]);
}

/** Remove several columns in one step (extending an earlier "remove columns" step, as removing them one by one would). */
export function removeColumnsEdit(steps: readonly PipelineStep[], columns: readonly string[]): StepEdit {
  const last = lastStep(steps, "column-select");
  if (last && last.params.action === "remove") {
    const existing = asList<string>(last.params.columns);
    return { kind: "update", stepId: last.id, params: { ...last.params, columns: [...existing, ...columns.filter((c) => !existing.includes(c))] } };
  }
  return { kind: "add", transformId: "column-select", params: { action: "remove", columns: [...new Set(columns)] } };
}

/** Keep only these columns, in one step. */
export function keepColumnsEdit(columns: readonly string[]): StepEdit {
  return { kind: "add", transformId: "column-select", params: { action: "keep", columns: [...new Set(columns)] } };
}

/** Keep or remove rows by where they are in the table the step sees: `first` is the row number beside the grid (the first row is 0), then `count` rows. */
export function rowsByPositionEdit(action: "keep" | "remove", first: number, count: number): StepEdit {
  return { kind: "add", transformId: "keep-rows", params: { action, part: "range", start: first, count } };
}

/** F4: the last step done again, with the same settings, as a step of its own. Null when there is no step to repeat. */
export function repeatLastStepEdit(steps: readonly PipelineStep[]): StepEdit | null {
  const last = [...steps].reverse().find((s) => s.enabled);
  return last ? { kind: "add", transformId: last.transformId, params: JSON.parse(JSON.stringify(last.params)) as Record<string, unknown> } : null;
}

/** Alt+=: the total of a column, as a column that holds it in every row (a calculated column with SUM). */
export function autoSumEdit(column: string): StepEdit {
  return { kind: "add", transformId: "derive-column", params: { outputName: `Total ${column}`, formulaExpression: `SUM([${column}])` } };
}

/** Rows typed or pasted below the table: added to the "Added rows" step if it was the last step, else a step of their own. */
export function addRowsEdit(steps: readonly PipelineStep[], rows: readonly { values: Record<string, CellValue> }[]): StepEdit {
  const last = lastStep(steps, "add-rows");
  const merged = [...asList<{ values: Record<string, CellValue> }>(last?.params.rows), ...rows];
  return last ? { kind: "update", stepId: last.id, params: { ...last.params, rows: merged } } : { kind: "add", transformId: "add-rows", params: { rows: merged } };
}

/** The columns in a given order (all of them): one Reorder step, extended by the next move. */
export function reorderColumnsEdit(steps: readonly PipelineStep[], ordered: readonly string[]): StepEdit {
  const last = lastStep(steps, "reorder-columns");
  return last ? { kind: "update", stepId: last.id, params: { ...last.params, orderedColumns: [...ordered] } } : { kind: "add", transformId: "reorder-columns", params: { orderedColumns: [...ordered] } };
}

/** The columns sorted left to right by the values they hold in one row (numbers as numbers, the rest as text, empty cells last). A column that is not in the row's list keeps its place at the end. */
export function columnsByRow(df: { columns: { name: string; values: readonly CellValue[] }[] }, row: number, direction: "asc" | "desc"): string[] {
  const sign = direction === "asc" ? 1 : -1;
  const rank = (v: CellValue | undefined): [number, number | string] => (v === null || v === undefined || v === "" ? [2, 0] : typeof v === "number" ? [0, v] : Number.isFinite(Number(v)) && String(v).trim() !== "" ? [0, Number(v)] : [1, String(v).toLowerCase()]);
  return [...df.columns]
    .map((c, i) => ({ name: c.name, key: rank(c.values[row]), i }))
    .sort((a, b) => {
      if (a.key[0] !== b.key[0]) return a.key[0] === 2 ? 1 : b.key[0] === 2 ? -1 : a.key[0] - b.key[0];
      if (a.key[0] === 2) return a.i - b.i;
      const cmp = typeof a.key[1] === "number" && typeof b.key[1] === "number" ? a.key[1] - b.key[1] : String(a.key[1]).localeCompare(String(b.key[1]));
      return cmp * sign || a.i - b.i;
    })
    .map((c) => c.name);
}
