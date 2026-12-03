// The Transform window's right-click menu on its grid, as a list of items: what each does is one of the same step edits the column header menu makes
// (lib/dataHub/transform/columnActions.ts), so a right-click is a shortcut to a step, never a different kind of change. Pure, so the items can be tested
// without a screen. The grid adds its own Copy items above these.

import type { GridMenuItem, GridMenuTarget } from "@/components/studio/grid/types";
import type { GridRange } from "@/components/studio/grid/selection";
import { SPECIAL_KINDS, type PasteSpecialOptions, type SpecialKind } from "@/components/studio/grid/special";
import type { CellValue, DataFrame, PipelineStep } from "@/lib/ml/preprocessing/types";
import type { CastTargetType } from "@/lib/ml/preprocessing/transforms/structural/castType";
import { columnsByRow, reorderColumnsEdit, changeTypeEdit, filterConditionEdit, filterValuesEdit, keepColumnsEdit, moveColumnEdit, removeColumnsEdit, rowsByPositionEdit, sortEdit, type StepEdit } from "@/lib/dataHub/transform/columnActions";

export interface GridMenuContext {
  steps: readonly PipelineStep[];
  /** The table the grid shows, for the values of the cells selected. */
  df: DataFrame;
  /** The grid shows the table the last step leaves, so a step added now is applied to exactly these rows (a position in it means what the grid says). */
  atEnd: boolean;
  applyEdit(edit: StepEdit): void;
  startRename(columnKey: string): void;
  /** Add a tool's step with these settings: at once when `instant`, else opened in the step editor with them filled in, for the person to finish. */
  addTool?(transformId: string, params: Record<string, unknown>, instant: boolean): void;
  /** How many of the first columns are held in place, and how to change that; with the columns in the order they are drawn. Leave out for no freeze items. */
  frozen?: number;
  setFrozen?(count: number): void;
  columnOrder?: readonly string[];
  /** Paste Special at the cell the menu was opened on: reads the clipboard and puts it in as the options say. */
  pasteSpecial?(at: { row: number; columnKey: string }, options: PasteSpecialOptions): void;
  /** Go To Special: move to the next cell of a kind (blanks, errors…), from the one selected. */
  goToSpecial?(kind: SpecialKind): void;
  /** Quick Analysis of the cells selected. */
  quickAnalysis?(range: GridRange): void;
  /** Opens the comments and notes on a cell. */
  comments?(at: { row: number; columnKey: string }): void;
  /** Shows where a column is used: the visuals, measures and owners. */
  usage?(columnKey: string): void;
}

const blank = (v: CellValue | undefined): boolean => v === null || v === undefined || v === "";

/** Paste Special, Go To Special and Quick Analysis for a cell or a block, when the surface can do them. */
function specialItems(target: Extract<GridMenuTarget, { kind: "cell" }>, ctx: GridMenuContext): GridMenuItem[] {
  const items: GridMenuItem[] = [];
  const at = { row: target.range.r0, columnKey: target.columns[0]?.key ?? target.column.key };
  if (ctx.pasteSpecial) {
    const paste = ctx.pasteSpecial;
    const choices: { id: string; label: string; options: PasteSpecialOptions }[] = [
      { id: "paste-transposed", label: "Values, turned (rows to columns)", options: { transpose: true } },
      { id: "paste-skip-blanks", label: "Values, skipping blanks", options: { skipBlanks: true } },
      { id: "paste-add", label: "Add to the cells", options: { operation: "add" } },
      { id: "paste-subtract", label: "Subtract from the cells", options: { operation: "subtract" } },
      { id: "paste-multiply", label: "Multiply the cells", options: { operation: "multiply" } },
      { id: "paste-divide", label: "Divide the cells", options: { operation: "divide" } },
    ];
    choices.forEach((c, i) => items.push({ id: c.id, label: c.label, run: () => paste(at, c.options), submenu: "Paste special", separatorBefore: i === 0 }));
  }
  if (ctx.goToSpecial) {
    const go = ctx.goToSpecial;
    SPECIAL_KINDS.forEach((k, i) => items.push({ id: `go-${k.id}`, label: k.label, run: () => go(k.id), submenu: "Go to special", separatorBefore: i === 0 && !ctx.pasteSpecial }));
  }
  if (ctx.comments) {
    const open = ctx.comments;
    items.push({ id: "comments", label: "Comments and notes…", run: () => open(at), separatorBefore: true });
  }
  if (ctx.quickAnalysis && (target.range.r0 !== target.range.r1 || target.range.c0 !== target.range.c1)) {
    const quick = ctx.quickAnalysis;
    items.push({ id: "quick-analysis", label: "Quick analysis…", run: () => quick(target.range) });
  }
  return items;
}

/** A value as it reads in a menu label: quoted, and cut short. */
function shown(v: CellValue): string {
  const text = String(v);
  return `“${text.length > 28 ? `${text.slice(0, 27)}…` : text}”`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const NUMERIC = new Set(["int64", "float64"]);
/** Distinct values of a selection are listed in a filter only up to this many. */
const MAX_LISTED_VALUES = 500;

/** Hold the columns up to this one in place while the rest scroll, or let them all scroll again. */
function freezeItems(key: string, ctx: GridMenuContext): GridMenuItem[] {
  if (!ctx.setFrozen || !ctx.columnOrder) return [];
  const at = ctx.columnOrder.indexOf(key);
  const frozen = ctx.frozen ?? 0;
  const items: GridMenuItem[] = [];
  // The last column cannot be frozen with the rest: something has to scroll.
  if (at >= 0 && at < ctx.columnOrder.length - 1 && frozen !== at + 1) items.push({ id: "freeze", label: at === 0 ? "Freeze this column" : `Freeze columns up to ${key}`, run: () => ctx.setFrozen!(at + 1) });
  if (frozen > 0) items.push({ id: "unfreeze", label: "Unfreeze columns", run: () => ctx.setFrozen!(0) });
  return items;
}

const TYPE_CHOICES: { target: CastTargetType; label: string }[] = [
  { target: "string", label: "Text" },
  { target: "int64", label: "Whole number" },
  { target: "float64", label: "Decimal number" },
  { target: "boolean", label: "True / False" },
  { target: "datetime", label: "Date" },
];

/** Move a column left, right, to the front or to the back: one Reorder step, extended by the next move. */
function moveItems(key: string, ctx: GridMenuContext): GridMenuItem[] {
  const order = ctx.columnOrder;
  if (!order) return [];
  const at = order.indexOf(key);
  if (at < 0 || order.length < 2) return [];
  const move = (to: number) => () => ctx.applyEdit(moveColumnEdit(ctx.steps, order, key, to));
  return [
    { id: "move-left", label: "Left", run: move(at - 1), disabled: at === 0, submenu: "Move" },
    { id: "move-right", label: "Right", run: move(at + 1), disabled: at === order.length - 1, submenu: "Move" },
    { id: "move-start", label: "To the beginning", run: move(0), disabled: at === 0, submenu: "Move" },
    { id: "move-end", label: "To the end", run: move(order.length - 1), disabled: at === order.length - 1, submenu: "Move" },
  ];
}

function columnItems(columns: readonly { key: string; type?: string }[], ctx: GridMenuContext): GridMenuItem[] {
  const tool = ctx.addTool;
  if (columns.length === 1) {
    const { key, type } = columns[0];
    const isText = type === "string";
    const others = (ctx.columnOrder ?? ctx.df.columns.map((c) => c.name)).filter((c) => c !== key);
    return [
      { id: "sort-asc", label: "Sort ascending", run: () => ctx.applyEdit(sortEdit(ctx.steps, key, "asc")), separatorBefore: true },
      { id: "sort-desc", label: "Sort descending", run: () => ctx.applyEdit(sortEdit(ctx.steps, key, "desc")) },
      { id: "rename", label: "Rename column…", run: () => ctx.startRename(key) },
      ...(tool ? [{ id: "duplicate", label: "Duplicate column", run: () => tool("duplicate-column", { column: key }, true) }] : []),
      ...TYPE_CHOICES.filter((t) => t.target !== type).map((t) => ({ id: `type-${t.target}`, label: t.label, run: () => ctx.applyEdit(changeTypeEdit(ctx.steps, key, t.target)), submenu: "Change type", separatorBefore: false })),
      ...(tool && isText
        ? [
            { id: "case-lower", label: "lowercase", run: () => tool("normalize-case", { columns: [key], to: "lowercase" }, true), submenu: "Transform" },
            { id: "case-upper", label: "UPPERCASE", run: () => tool("normalize-case", { columns: [key], to: "uppercase" }, true), submenu: "Transform" },
            { id: "case-title", label: "Capitalize Each Word", run: () => tool("normalize-case", { columns: [key], to: "titlecase" }, true), submenu: "Transform" },
            { id: "trim", label: "Trim spaces", run: () => tool("trim-whitespace", { columns: [key], mode: "both" }, true), submenu: "Transform" },
            { id: "length", label: "Length (new column)", run: () => tool("derive-column", { outputName: `${key} length`, formulaExpression: `LEN([${key}])` }, true), submenu: "Transform" },
          ]
        : []),
      ...(tool
        ? [
            { id: "replace-values", label: "Replace values…", run: () => tool("standardize-values", { column: key, mappings: [], unmappedBehavior: "leave_as_is" }, false) },
            { id: "fill-down", label: "Down", run: () => tool("fill-forward-backward", { direction: "forward", columns: [key] }, true), submenu: "Fill" },
            { id: "fill-up", label: "Up", run: () => tool("fill-forward-backward", { direction: "backward", columns: [key] }, true), submenu: "Fill" },
            ...(isText ? [{ id: "split", label: "Split column…", run: () => tool("split-column", { column: key }, false) }] : []),
            { id: "group-by", label: "Group by…", run: () => tool("aggregate-group-by", { groupByColumns: [key] }, false) },
            { id: "unpivot-this", label: "This column", run: () => tool("melt", { valueColumns: [key] }, false), submenu: "Unpivot" },
            ...(others.length > 0 ? [{ id: "unpivot-others", label: "Every other column", run: () => tool("melt", { idColumns: [key], valueColumns: others }, false), submenu: "Unpivot" }] : []),
          ]
        : []),
      ...(ctx.usage ? [{ id: "column-usage", label: "Where this column is used…", run: () => ctx.usage!(key), separatorBefore: true }] : []),
      ...moveItems(key, ctx),
      ...freezeItems(key, ctx),
      ...(others.length > 0 ? [{ id: "remove-other-columns", label: "Remove other columns", run: () => ctx.applyEdit(keepColumnsEdit([key])), separatorBefore: true }] : []),
      { id: "remove-column", label: "Remove column", run: () => ctx.applyEdit(removeColumnsEdit(ctx.steps, [key])), danger: true },
    ];
  }
  const keys = columns.map((c) => c.key);
  return [
    { id: "keep-columns", label: `Keep only these ${columns.length} columns`, run: () => ctx.applyEdit(keepColumnsEdit(keys)), separatorBefore: true },
    ...(tool
      ? [
          { id: "merge-columns", label: "Merge columns…", run: () => tool("merge-columns", { columns: keys }, false) },
          { id: "group-by-columns", label: "Group by these columns…", run: () => tool("aggregate-group-by", { groupByColumns: keys }, false) },
          { id: "unpivot-columns", label: "Unpivot these columns…", run: () => tool("melt", { valueColumns: keys }, false) },
        ]
      : []),
    { id: "remove-columns", label: `Remove these ${columns.length} columns`, run: () => ctx.applyEdit(removeColumnsEdit(ctx.steps, keys)), danger: true },
  ];
}

export function transformGridMenu(target: GridMenuTarget, ctx: GridMenuContext): GridMenuItem[] {
  if (target.kind === "column") {
    const { key, label, type } = target.column;
    return [
      ...columnItems([{ key, type }], ctx),
      { id: "drop-empty", label: `Remove rows with no ${label}`, run: () => ctx.applyEdit(filterConditionEdit(ctx.steps, { column: key, operator: "is_not_null" })), separatorBefore: true },
    ];
  }

  if (target.kind === "row") {
    const { r0, r1 } = target.range;
    const count = r1 - r0 + 1;
    const where = count === 1 ? `row ${r0}` : `rows ${r0}–${r1}`;
    const note = ctx.atEnd ? "" : " (open the last step first)";
    return [
      { id: "remove-rows", label: `Remove ${where}${note}`, disabled: !ctx.atEnd, run: () => ctx.applyEdit(rowsByPositionEdit("remove", r0, count)), danger: true, separatorBefore: true },
      { id: "keep-rows", label: `Keep only ${where}${note}`, disabled: !ctx.atEnd, run: () => ctx.applyEdit(rowsByPositionEdit("keep", r0, count)) },
    ];
  }

  // A cell, or a block of cells.
  const { range, column, value, columns } = target;
  const items: GridMenuItem[] = [];
  if (range.c0 === range.c1) {
    const key = column.key;
    const numeric = NUMERIC.has(column.type ?? "");
    if (range.r0 === range.r1) {
      if (blank(value)) {
        items.push(
          { id: "keep-empty", label: `Keep rows where ${column.label} is empty`, run: () => ctx.applyEdit(filterConditionEdit(ctx.steps, { column: key, operator: "is_null" })), separatorBefore: true },
          { id: "drop-empty", label: `Remove rows where ${column.label} is empty`, run: () => ctx.applyEdit(filterConditionEdit(ctx.steps, { column: key, operator: "is_not_null" })) },
        );
      } else {
        const text = String(value);
        items.push(
          { id: "keep-equal", label: `Keep rows where ${column.label} is ${shown(value)}`, run: () => ctx.applyEdit(filterValuesEdit(ctx.steps, key, { mode: "keep", values: [text], includeBlank: false })), separatorBefore: true },
          { id: "drop-equal", label: `Remove rows where ${column.label} is ${shown(value)}`, run: () => ctx.applyEdit(filterValuesEdit(ctx.steps, key, { mode: "drop", values: [text] })) },
        );
        if (column.type === "string") items.push({ id: "keep-contains", label: `Keep rows where ${column.label} contains ${shown(value)}`, run: () => ctx.applyEdit(filterConditionEdit(ctx.steps, { column: key, operator: "contains", value: text })) });
        if (numeric) {
          items.push(
            { id: "keep-above", label: `Keep rows where ${column.label} is above ${shown(value)}`, run: () => ctx.applyEdit(filterConditionEdit(ctx.steps, { column: key, operator: "gt", value: text })) },
            { id: "keep-below", label: `Keep rows where ${column.label} is below ${shown(value)}`, run: () => ctx.applyEdit(filterConditionEdit(ctx.steps, { column: key, operator: "lt", value: text })) },
          );
        }
        // Opens Replace values with this value already listed, for the person to type what it becomes.
        if (ctx.addTool) {
          const tool = ctx.addTool;
          items.push({ id: "replace-everywhere", label: `Replace ${shown(value)} everywhere…`, run: () => tool("standardize-values", { column: key, mappings: [{ fromValues: [text], toValue: "" }], unmappedBehavior: "leave_as_is" }, false) });
        }
      }
    } else {
      // Several cells of one column: filter by the values they hold.
      const values = ctx.df.columns.find((c) => c.name === key)?.values;
      if (values) {
        const held = new Set<string>();
        let hasBlank = false;
        for (let r = range.r0; r <= range.r1 && r < values.length; r++) {
          if (blank(values[r])) hasBlank = true;
          else held.add(String(values[r]));
        }
        const list = [...held];
        if (list.length > 0 && list.length <= MAX_LISTED_VALUES) {
          const what = plural(list.length, "value");
          items.push(
            { id: "keep-values", label: `Keep rows with these ${what} in ${column.label}`, run: () => ctx.applyEdit(filterValuesEdit(ctx.steps, key, { mode: "keep", values: list, includeBlank: hasBlank })), separatorBefore: true },
            { id: "drop-values", label: `Remove rows with these ${what} in ${column.label}`, run: () => ctx.applyEdit(filterValuesEdit(ctx.steps, key, { mode: "drop", values: list })) },
          );
        }
      }
    }
  }
  // Sort the columns left to right by this row (Excel's Sort options ▸ Sort left to right)
  if (range.r0 === range.r1 && ctx.atEnd) {
    const row = range.r0;
    const names = ctx.df.columns.map((c) => c.name);
    if (names.length > 1) {
      items.push(
        { id: "sort-columns-asc", label: `Sort the columns by row ${row + 1}, lowest first`, run: () => ctx.applyEdit(reorderColumnsEdit(ctx.steps, columnsByRow(ctx.df, row, "asc"))), submenu: "Sort left to right" },
        { id: "sort-columns-desc", label: `Sort the columns by row ${row + 1}, highest first`, run: () => ctx.applyEdit(reorderColumnsEdit(ctx.steps, columnsByRow(ctx.df, row, "desc"))), submenu: "Sort left to right" },
      );
    }
  }
  return [...items, ...specialItems(target, ctx), ...columnItems(columns, ctx)];
}
