import type { Transform, DataFrame, TransformResult, Column, CellValue, ColumnType } from "../../types";
import { registerTransform } from "../../registry";

type AggFn = "first" | "sum" | "mean" | "count" | "min" | "max";
type Totals = "none" | "rows" | "columns" | "both";
type Layout = "flat" | "compact" | "outline" | "tabular";
type Subtotals = "auto" | "top" | "bottom" | "off";

interface Params {
  indexColumn: string;
  /** More row labels, each nested inside the one before (Region, then Category). */
  extraIndexColumns?: string[];
  /** How the row labels are drawn when there are several: one row for each combination ("flat"), or the layouts of an Excel PivotTable. */
  layout?: Layout;
  subtotals?: Subtotals;
  /** Name the item on every row instead of only where it starts. */
  repeatLabels?: boolean;
  /** A blank row after each item of the first row label. */
  blankRows?: boolean;
  pivotColumn: string;
  valueColumn: string;
  aggFn: AggFn;
  /** More value columns to spread across the headers beside the first (sales and quantity at once). */
  extraValueColumns?: string[];
  /** What goes in a cell where no row has that row label and header (empty text keeps it empty; a number such as 0 fills it). */
  fillValue?: string;
  /** A total at the end of each row, a total row at the foot, or both. */
  grandTotals?: Totals;
  totalLabel?: string;
  /** Rows whose header value is empty get a column of their own instead of being left out. */
  includeBlank?: boolean;
  blankLabel?: string;
}
interface State {
  categories: string[];
  indexColumn: string;
  extraIndexColumns?: string[];
  layout?: Layout;
  subtotals?: Subtotals;
  repeatLabels?: boolean;
  blankRows?: boolean;
  pivotColumn: string;
  valueColumn: string;
  aggFn: string;
  extraValueColumns?: string[];
  fillValue?: string;
  grandTotals?: Totals;
  totalLabel?: string;
  includeBlank?: boolean;
  blankLabel?: string;
}

const isBlank = (v: CellValue | undefined): boolean => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

const pivot: Transform<Params, State> = {
  id: "pivot",
  name: "Pivoting / Transposing",
  category: "structural",
  priority: 10,
  description: "Reshape data from long-form to wide-form by pivoting a column: one column per value, with the result of one or more value columns, empty cells filled, and totals.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      indexColumn: { type: "columns", label: "Index column", required: true, columnRole: "input", minColumns: 1, maxColumns: 1 },
      pivotColumn: { type: "columns", label: "Pivot column (values become headers)", required: true, columnRole: "input", minColumns: 1, maxColumns: 1 },
      valueColumn: { type: "columns", label: "Value column", required: true, columnRole: "input", minColumns: 1, maxColumns: 1 },
      extraValueColumns: { type: "multiselect", label: "More value columns (each gets its own columns under every header)", default: [], columnRole: "input", advanced: true },
      extraIndexColumns: { type: "multiselect", label: "More row labels (each one nests inside the one before)", default: [], columnRole: "input", advanced: true },
      layout: {
        type: "select",
        label: "Layout of the row labels",
        enum: ["flat", "compact", "outline", "tabular"],
        options: [
          { value: "flat", label: "Flat", hint: "One row for each combination, every row naming all its items" },
          { value: "compact", label: "Compact", hint: "One column of labels, the items under another indented" },
          { value: "outline", label: "Outline", hint: "A column for each label, an item's subtotal above its rows" },
          { value: "tabular", label: "Tabular", hint: "A column for each label, an item's subtotal under its rows" },
        ],
        default: "flat",
        advanced: true,
        description: "Matters when there is more than one row label. Compact, Outline and Tabular add a subtotal row for each item, as an Excel PivotTable does.",
      },
      subtotals: {
        type: "select",
        label: "Subtotals",
        enum: ["auto", "top", "bottom", "off"],
        options: [
          { value: "auto", label: "As the layout does", hint: "Above the rows for Compact and Outline, under them for Tabular" },
          { value: "top", label: "Above the rows" },
          { value: "bottom", label: "Under the rows" },
          { value: "off", label: "None", hint: "An item is a heading with no numbers" },
        ],
        default: "auto",
        advanced: true,
        visibleWhen: { field: "layout", in: ["compact", "outline", "tabular"] },
      },
      repeatLabels: { type: "boolean", label: "Name the item on every row", default: false, advanced: true, visibleWhen: { field: "layout", in: ["outline", "tabular"] } },
      blankRows: { type: "boolean", label: "A blank row after each item", default: false, advanced: true, visibleWhen: { field: "layout", in: ["compact", "outline", "tabular"] } },
      aggFn: {
        type: "select",
        label: "Summarise with",
        enum: ["first", "sum", "mean", "count", "min", "max"],
        options: [
          { value: "first", label: "First value", hint: "Works for text and numbers" },
          { value: "sum", label: "Sum" },
          { value: "mean", label: "Average" },
          { value: "count", label: "Count", hint: "How many non-empty values" },
          { value: "min", label: "Smallest" },
          { value: "max", label: "Largest" },
        ],
        default: "first",
        description: "Used when several rows share the same row label and header. Sum, average, smallest and largest need numbers; first and count also work on text.",
      },
      fillValue: { type: "string", label: "Fill empty cells with", default: "", description: "Where no row has that row label and header: 0 for a number, or any text. Empty leaves them empty." },
      grandTotals: {
        type: "select",
        label: "Totals",
        enum: ["none", "rows", "columns", "both"],
        options: [
          { value: "none", label: "None" },
          { value: "rows", label: "A total at the end of each row" },
          { value: "columns", label: "A total row at the foot" },
          { value: "both", label: "Both" },
        ],
        default: "none",
        description: "Worked out from the rows behind the cells, the same way the cells are (an average total is the average of all the rows, not of the averages).",
      },
      totalLabel: { type: "string", label: "Name of the totals", default: "Grand total", visibleWhen: { field: "grandTotals", in: ["rows", "columns", "both"] } },
      includeBlank: { type: "boolean", label: "Give empty header values a column of their own", default: false, advanced: true },
      blankLabel: { type: "string", label: "Name of that column", default: "(blank)", advanced: true, visibleWhen: { field: "includeBlank", in: [true] } },
    },
    required: ["indexColumn", "pivotColumn", "valueColumn"],
  },

  fit(df: DataFrame, params: Params): State {
    const pivotCol = df.columns.find(c => c.name === params.pivotColumn);
    const blank = params.includeBlank === true;
    const blankLabel = params.blankLabel || "(blank)";
    const present = pivotCol?.values.filter(v => v != null && !(blank && isBlank(v))).map(String) ?? [];
    const categories = [...new Set(present)].sort();
    if (blank && pivotCol?.values.some((v) => isBlank(v))) categories.push(blankLabel);
    return {
      categories, indexColumn: params.indexColumn, pivotColumn: params.pivotColumn, valueColumn: params.valueColumn, aggFn: params.aggFn,
      extraIndexColumns: params.extraIndexColumns ?? [], layout: params.layout ?? "flat", subtotals: params.subtotals ?? "auto", repeatLabels: params.repeatLabels === true, blankRows: params.blankRows === true,
      extraValueColumns: params.extraValueColumns ?? [], fillValue: params.fillValue ?? "", grandTotals: params.grandTotals ?? "none", totalLabel: params.totalLabel || "Grand total", includeBlank: blank, blankLabel,
    };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const idxCol = df.columns.find(c => c.name === state.indexColumn);
    const pivCol = df.columns.find(c => c.name === state.pivotColumn);
    const valCol = df.columns.find(c => c.name === state.valueColumn);
    if (!idxCol || !pivCol || !valCol) {
      return { df, diagnostics: [`Column not found (${state.indexColumn}, ${state.pivotColumn}, or ${state.valueColumn})`] };
    }
    const valueCols = [valCol, ...(state.extraValueColumns ?? []).map((n) => df.columns.find((c) => c.name === n)).filter((c): c is Column => !!c && c !== valCol)];
    const multiple = valueCols.length > 1;
    const blank = state.includeBlank === true;
    const blankLabel = state.blankLabel || "(blank)";
    const totals = state.grandTotals ?? "none";
    const totalLabel = state.totalLabel || "Grand total";
    // The row labels: one, or several that nest (Region, then Category).
    const idxCols = [idxCol, ...(state.extraIndexColumns ?? []).map((n) => df.columns.find((c) => c.name === n)).filter((c): c is Column => !!c && c !== idxCol && c !== pivCol && c !== valCol)];
    const depth = idxCols.length;
    const layout: Layout = depth > 1 ? (state.layout ?? "flat") : "flat";
    // The rows behind each item, in the order the items first appear, the items of one item together. The labels keep their own type (a number column stays numbers), and a text value is a value, not a NaN.
    interface Item { label: CellValue; rows: number[]; children: Map<string, Item> }
    const top = new Map<string, Item>();
    const catOf: string[] = new Array(df.rowCount);
    for (let i = 0; i < df.rowCount; i++) {
      const rawCat = pivCol.values[i];
      catOf[i] = blank && isBlank(rawCat) ? blankLabel : String(rawCat ?? "");
      let level = top;
      for (const col of idxCols) {
        const raw = col.values[i];
        const key = String(raw ?? "");
        let item = level.get(key);
        if (!item) {
          item = { label: raw ?? null, rows: [], children: new Map() };
          level.set(key, item);
        }
        item.rows.push(i);
        level = item.children;
      }
    }
    let notNumbers = 0;
    const numbersOf = (cells: CellValue[]): number[] => {
      const out: number[] = [];
      for (const c of cells) {
        if (isBlank(c)) continue;
        const n = typeof c === "number" ? c : typeof c === "boolean" ? Number(c) : Number(String(c).replace(/,/g, ""));
        if (Number.isFinite(n)) out.push(n);
        else notNumbers++;
      }
      return out;
    };
    /** One cell: the chosen summary of the value column over the rows behind it (null when there are none). */
    const summarise = (rows: number[], column: Column): CellValue => {
      if (rows.length === 0) return null;
      const cells = rows.map((i) => column.values[i] ?? null);
      if (state.aggFn === "first") return cells.find((c) => !isBlank(c)) ?? null;
      if (state.aggFn === "count") return cells.filter((c) => !isBlank(c)).length;
      const nums = numbersOf(cells);
      if (nums.length === 0) return null;
      if (state.aggFn === "sum") return nums.reduce((a, b) => a + b, 0);
      if (state.aggFn === "mean") return nums.reduce((a, b) => a + b, 0) / nums.length;
      if (state.aggFn === "min") return Math.min(...nums);
      return Math.max(...nums);
    };
    const fill = (state.fillValue ?? "").trim();
    const fillCell: CellValue = fill === "" ? null : Number.isFinite(Number(fill)) ? Number(fill) : fill;
    const typeOfCells = (values: CellValue[]): ColumnType => {
      const present = values.filter((v) => v !== null);
      return present.length > 0 && present.every((v) => typeof v === "number") ? (state.aggFn === "count" || present.every((v) => Number.isInteger(v)) ? "int64" : "float64") : present.length > 0 && present.every((v) => typeof v === "boolean") ? "boolean" : present.length === 0 ? "float64" : "string";
    };
    const nameOf = (cat: string, column: Column) => (multiple ? `${state.pivotColumn}_${cat}_${column.name}` : `${state.pivotColumn}_${cat}`);

    // The rows of the result, top to bottom: an item's own row (its subtotal), the rows of the items in it, a blank row, the total.
    type Kind = "leaf" | "subtotal" | "heading" | "blank" | "total";
    interface Line { kind: Kind; level: number; path: CellValue[]; keys: string[]; rows: number[]; bottom?: boolean }
    const lines: Line[] = [];
    const subtotals = state.subtotals ?? "auto";
    const where: "top" | "bottom" | "off" = subtotals === "auto" ? (layout === "tabular" ? "bottom" : "top") : subtotals;
    const walk = (level: Map<string, Item>, at: number, path: CellValue[], keys: string[]) => {
      for (const [key, item] of level) {
        const p = [...path, item.label];
        const k = [...keys, key];
        if (at === depth - 1) lines.push({ kind: "leaf", level: at, path: p, keys: k, rows: item.rows });
        else if (layout === "flat") walk(item.children, at + 1, p, k);
        else {
          // an item with nothing to add up is a heading: its name, and no numbers
          if (where === "top") lines.push({ kind: "subtotal", level: at, path: p, keys: k, rows: item.rows });
          else if (where === "off" && layout !== "tabular") lines.push({ kind: "heading", level: at, path: p, keys: k, rows: [] });
          walk(item.children, at + 1, p, k);
          if (where === "bottom") lines.push({ kind: "subtotal", level: at, path: p, keys: k, rows: item.rows, bottom: true });
        }
        if (at === 0 && state.blankRows === true && layout !== "flat") lines.push({ kind: "blank", level: 0, path: [], keys: [], rows: [] });
      }
    };
    walk(top, 0, [], []);
    const withTotalRow = totals === "columns" || totals === "both";
    const withTotalColumn = totals === "rows" || totals === "both";
    const everyRow = Array.from({ length: df.rowCount }, (_, i) => i);
    if (withTotalRow) lines.push({ kind: "total", level: 0, path: [], keys: [], rows: everyRow });
    const numberless = (line: Line) => line.kind === "blank" || line.kind === "heading";
    // the rows behind a line, split by header once, so that a table with a thousand headers is not read a thousand times
    const split = new Map<Line, Map<string, number[]>>();
    const inCategory = (line: Line, cat: string): number[] => {
      let parts = split.get(line);
      if (!parts) {
        parts = new Map();
        for (const i of line.rows) {
          const list = parts.get(catOf[i]);
          if (list) list.push(i);
          else parts.set(catOf[i], [i]);
        }
        split.set(line, parts);
      }
      return parts.get(cat) ?? [];
    };

    const pivotCols: Column[] = [];
    for (const cat of state.categories) {
      for (const column of valueCols) {
        const values: CellValue[] = lines.map((line) => (numberless(line) ? null : summarise(inCategory(line, cat), column) ?? fillCell));
        pivotCols.push({ name: nameOf(cat, column), type: typeOfCells(values), values });
      }
    }
    if (withTotalColumn) {
      for (const column of valueCols) {
        const values: CellValue[] = lines.map((line) => (numberless(line) ? null : summarise(line.rows, column)));
        pivotCols.push({ name: multiple ? `${totalLabel}_${column.name}` : totalLabel, type: typeOfCells(values), values });
      }
    }

    // The columns of labels.
    const labelColumns: Column[] = [];
    if (layout === "flat") {
      idxCols.forEach((col, l) => {
        const own = lines.map((line) => (line.kind === "total" ? (l === 0 ? totalLabel : null) : (line.path[l] ?? null)));
        const asText = withTotalRow && col.type !== "string" && col.type !== "text";
        labelColumns.push({ name: col.name, type: asText ? "string" : col.type, values: asText ? own.map((v) => (v === null ? null : String(v))) : own });
      });
    } else if (layout === "compact") {
      const values = lines.map((line) => (line.kind === "total" ? totalLabel : line.kind === "blank" ? null : `${"  ".repeat(line.level)}${String(line.path[line.level] ?? "")}`));
      labelColumns.push({ name: idxCols.map((c) => c.name).join(" › "), type: "string", values });
    } else {
      const repeat = state.repeatLabels === true;
      const columns: (string | null)[][] = idxCols.map(() => []);
      // the path of the row above, so that an item is named only on the row where it starts
      let above: string[] | null = null;
      for (const line of lines) {
        const cells: (string | null)[] = idxCols.map(() => null);
        if (line.kind === "total") cells[0] = totalLabel;
        else if (line.kind !== "blank") {
          const own = String(line.path[line.level] ?? "");
          if (line.kind === "subtotal" && line.bottom) {
            for (let l = 0; l < line.level; l++) if (repeat) cells[l] = String(line.path[l] ?? "");
            cells[line.level] = `${own} Total`;
          } else if (layout === "outline") {
            for (let l = 0; l < line.level; l++) if (repeat) cells[l] = String(line.path[l] ?? "");
            cells[line.level] = own;
          } else {
            for (let l = 0; l <= line.level; l++) {
              const starts = above === null || above.length <= l || above.slice(0, l + 1).join("\u0001") !== line.keys.slice(0, l + 1).join("\u0001");
              if (repeat || starts) cells[l] = String(line.path[l] ?? "");
            }
            above = line.keys;
          }
        }
        cells.forEach((v, l) => columns[l].push(v));
      }
      idxCols.forEach((col, l) => labelColumns.push({ name: col.name, type: "string", values: columns[l] }));
    }
    const leaves = lines.filter((l) => l.kind === "leaf").length;
    const resultColumns: Column[] = [...labelColumns, ...pivotCols];
    return { df: { columns: resultColumns, rowCount: lines.length }, diagnostics: [`Pivoted ${df.rowCount} rows → ${leaves} rows, ${state.categories.length} categories${multiple ? ` × ${valueCols.length} value columns` : ""}${totals !== "none" ? `, with totals` : ""}${layout !== "flat" ? `, ${layout} layout` : ""}`, ...(notNumbers > 0 ? [`${notNumbers} ${notNumbers === 1 ? "value is not a number" : "values are not numbers"} and left out of the ${state.aggFn === "mean" ? "average" : state.aggFn}.`] : [])] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(pivot);
export { pivot };
