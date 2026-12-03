// A semantic model ready to be queried: the tables with their columns indexed, the relationships resolved to row-to-row maps, the measures parsed. The interpreter (dax/interp.ts) runs formulas
// against it; the filter context (dax/context.ts) says which rows of which table are visible.

import { parseExpression } from "./dax/parser";
import { groupAndBinColumns, groupAndBinProblems } from "./groupsAndBins";
import type { Node } from "./dax/ast";
import { DaxError, Tbl, norm, type TCol } from "./dax/value";
import type { Interp } from "./dax/interp";
import type {
  CalculatedColumnDef,
  Cell,
  ColumnRef,
  ColumnType,
  CrossFilter,
  MeasureDef,
  ModelColumn,
  ModelDefinition,
  ModelTable,
  RelationshipDef,
} from "./types";

export interface ModelOptions {
  /** The date TODAY() and the relative-date functions use (a date number). Default: the real today. */
  today?: number;
  /** What USERPRINCIPALNAME() and USERNAME() answer. */
  user?: string;
}

export class ColRt {
  values: Cell[];
  state: "ready" | "pending" | "computing" = "ready";
  expr?: Node;
  private normed?: Cell[];

  constructor(
    readonly table: TableRt,
    public name: string,
    public type: ColumnType,
    values: Cell[],
    readonly def: ModelColumn | null,
  ) {
    this.values = values;
  }

  /** The values with text lower-cased: what rows are matched and grouped by. */
  keys(): Cell[] {
    if (this.normed) return this.normed;
    const v = this.table.model.valuesOf(this);
    if (this.type !== "text") return (this.normed = v);
    return (this.normed = v.map(norm));
  }

  invalidate(): void {
    this.normed = undefined;
  }
}

export class TableRt {
  cols: ColRt[] = [];
  private byName = new Map<string, ColRt>();
  private all?: Int32Array;

  constructor(
    readonly model: Model,
    readonly name: string,
    public n: number,
    readonly def: ModelTable | null,
  ) {}

  get lower(): string {
    return this.name.toLowerCase();
  }

  addColumn(col: ColRt): void {
    this.cols.push(col);
    this.byName.set(col.name.toLowerCase(), col);
  }

  column(name: string): ColRt | undefined {
    return this.byName.get(name.toLowerCase());
  }

  /** 0 … n-1. */
  allIds(): Int32Array {
    if (!this.all) {
      this.all = new Int32Array(this.n);
      for (let i = 0; i < this.n; i++) this.all[i] = i;
    }
    return this.all;
  }

  /** The whole table (every row, every column) as a table value. */
  asTbl(ids: ArrayLike<number> = this.allIds()): Tbl {
    const cols: TCol[] = this.cols.map((c) => ({ name: c.name, table: this.name, column: c.name, type: c.type }));
    const arrays = this.cols;
    return new Tbl(cols, ids.length, (r, c) => {
      const id = ids[r];
      return id >= this.n ? null : this.model.valuesOf(arrays[c])[id];
    }, { table: this.name, ids });
  }
}

export type RelationshipKind = "many-to-one" | "one-to-one" | "many-to-many";

export class RelRt {
  readonly kind: RelationshipKind;
  readonly crossFilter: CrossFilter;
  readonly active: boolean;
  private built?: { m2o: Int32Array; orphans: Int32Array; duplicateKeys: number };

  constructor(
    readonly model: Model,
    readonly id: string,
    readonly def: RelationshipDef,
    readonly many: ColRt,
    readonly one: ColRt,
  ) {
    this.kind = def.cardinality ?? "many-to-one";
    this.crossFilter = this.kind === "one-to-one" ? "both" : (def.crossFilter ?? "single");
    this.active = def.active !== false;
  }

  /** Row of the "one" table for every row of the "many" table; `one.n` (the blank row) for a key that is empty or has no match. */
  get m2o(): Int32Array {
    return this.build().m2o;
  }

  /** The rows of the many table whose key points at the blank member. */
  get orphans(): Int32Array {
    return this.build().orphans;
  }

  get hasOrphans(): boolean {
    return this.build().orphans.length > 0;
  }

  /** Rows of the one-side key column that repeat an earlier key (a many-to-one relationship needs them to be unique). */
  get duplicateKeys(): number {
    return this.build().duplicateKeys;
  }

  private build(): { m2o: Int32Array; orphans: Int32Array; duplicateKeys: number } {
    if (this.built) return this.built;
    const oneTable = this.one.table;
    const manyTable = this.many.table;
    const oneKeys = this.one.keys();
    const manyKeys = this.many.keys();
    const index = new Map<Cell, number>();
    let duplicateKeys = 0;
    for (let i = 0; i < oneTable.n; i++) {
      const k = oneKeys[i];
      if (k === null) continue;
      if (index.has(k)) duplicateKeys++;
      else index.set(k, i);
    }
    const m2o = new Int32Array(manyTable.n);
    const orphans: number[] = [];
    for (let i = 0; i < manyTable.n; i++) {
      const k = manyKeys[i];
      const hit = k === null ? undefined : index.get(k);
      if (hit === undefined) {
        m2o[i] = oneTable.n;
        orphans.push(i);
      } else m2o[i] = hit;
    }
    this.built = { m2o, orphans: Int32Array.from(orphans), duplicateKeys };
    return this.built;
  }
}

export interface MeasureRt {
  def: MeasureDef;
  name: string;
  ast?: Node;
  error?: string;
}

export class Model {
  readonly tables = new Map<string, TableRt>();
  readonly measures = new Map<string, MeasureRt>();
  readonly options: Required<Pick<ModelOptions, "user">> & { today: number };
  private interpreter?: Interp;
  private relCache?: { tables: number; list: RelRt[] };
  private pendingCalcTables: { name: string; expression: string }[] = [];
  /** Calculated columns on a table that does not exist yet (a calculated table is made later): added when it is. */
  private pendingColumns: CalculatedColumnDef[] = [];
  /** Problems found while building: a formula that does not parse, a key that repeats. Listed, never thrown, so one bad measure does not stop the model. */
  readonly diagnostics: { kind: "measure" | "column" | "table" | "relationship"; name: string; message: string }[] = [];

  constructor(readonly def: ModelDefinition, options: ModelOptions = {}) {
    const now = new Date();
    const today = options.today ?? Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000 + 25569;
    this.options = { today, user: options.user ?? "user@example.com" };
    for (const t of def.tables) this.addDefinedTable(t);
    for (const m of def.measures ?? []) this.addMeasure(m);
    for (const group of def.calculationGroups ?? []) this.addCalculationGroupTable(group.name, group.column ?? group.name, group.items.map((i) => i.name));
    for (const p of def.fieldParameters ?? []) this.addFieldParameterTable(p);
    this.pendingCalcTables = [...(def.calculatedTables ?? [])];
    this.pendingColumns = [...(def.calculatedColumns ?? []), ...groupAndBinColumns(def)];
    for (const problem of groupAndBinProblems(def)) this.diagnostics.push({ kind: "column", name: "groups and bins", message: problem });
    this.flushPendingColumns();
  }

  private get interp(): Interp {
    if (!this.interpreter) throw new DaxError("The model has no interpreter attached.");
    return this.interpreter;
  }

  attach(interp: Interp): void {
    this.interpreter = interp;
    // Calculated tables are computed once the interpreter is there, in the order they are written.
    const pending = this.pendingCalcTables;
    this.pendingCalcTables = [];
    for (const t of pending) {
      try {
        this.addCalculatedTable(t.name, interp.tableOf(t.expression));
        this.flushPendingColumns();
      } catch (e) {
        this.diagnostics.push({ kind: "table", name: t.name, message: (e as Error).message });
      }
    }
    for (const c of this.pendingColumns) this.diagnostics.push({ kind: "column", name: `${c.table}[${c.name}]`, message: `There is no table "${c.table}".` });
    this.pendingColumns = [];
  }

  /** Adds the calculated columns whose table exists now. */
  private flushPendingColumns(): void {
    const waiting: CalculatedColumnDef[] = [];
    for (const c of this.pendingColumns) {
      if (this.findTable(c.table)) this.addCalculatedColumn(c);
      else waiting.push(c);
    }
    this.pendingColumns = waiting;
  }

  private addDefinedTable(def: ModelTable): void {
    const rt = new TableRt(this, def.name, def.rowCount, def);
    for (const c of def.columns) rt.addColumn(new ColRt(rt, c.name, c.type, c.values, c));
    this.tables.set(def.name.toLowerCase(), rt);
    this.relCache = undefined;
  }

  /** Adds a table made of a table value (a calculated table). */
  addCalculatedTable(name: string, tbl: Tbl): TableRt {
    const rt = new TableRt(this, name, tbl.n, null);
    const used = new Set<string>();
    tbl.cols.forEach((c, i) => {
      let colName = c.name;
      for (let k = 2; used.has(colName.toLowerCase()); k++) colName = `${c.name}-${k}`;
      used.add(colName.toLowerCase());
      const values: Cell[] = new Array(tbl.n);
      for (let r = 0; r < tbl.n; r++) values[r] = tbl.get(r, i);
      rt.addColumn(new ColRt(rt, colName, c.type, values, null));
    });
    this.tables.set(name.toLowerCase(), rt);
    this.relCache = undefined;
    return rt;
  }

  private addCalculationGroupTable(name: string, column: string, items: string[]): void {
    const rt = new TableRt(this, name, items.length, null);
    rt.addColumn(new ColRt(rt, column, "text", items.slice(), null));
    rt.addColumn(new ColRt(rt, "Ordinal", "number", items.map((_, i) => i), null));
    this.tables.set(name.toLowerCase(), rt);
  }

  private addFieldParameterTable(p: { name: string; items: { label: string; field: string; order?: number }[] }): void {
    const rt = new TableRt(this, p.name, p.items.length, null);
    rt.addColumn(new ColRt(rt, p.name, "text", p.items.map((i) => i.label), null));
    rt.addColumn(new ColRt(rt, `${p.name} Fields`, "text", p.items.map((i) => i.field), null));
    rt.addColumn(new ColRt(rt, `${p.name} Order`, "number", p.items.map((i, k) => i.order ?? k), null));
    this.tables.set(p.name.toLowerCase(), rt);
  }

  private addMeasure(def: MeasureDef): void {
    const rt: MeasureRt = { def, name: def.name };
    try {
      rt.ast = parseExpression(def.expression);
    } catch (e) {
      rt.error = (e as Error).message;
      this.diagnostics.push({ kind: "measure", name: def.name, message: rt.error });
    }
    this.measures.set(def.name.toLowerCase(), rt);
  }

  /** Defines (or redefines) a measure after the model was built: DEFINE MEASURE in a query, or a measure typed in the editor. */
  setMeasure(def: MeasureDef): void {
    this.addMeasure(def);
  }

  private addCalculatedColumn(def: CalculatedColumnDef): void {
    const table = this.tables.get(def.table.toLowerCase());
    if (!table) {
      this.diagnostics.push({ kind: "column", name: `${def.table}[${def.name}]`, message: `There is no table "${def.table}".` });
      return;
    }
    const col = new ColRt(table, def.name, def.type ?? "number", [], { name: def.name, type: def.type ?? "number", values: [], hidden: def.hidden, format: def.format, sortByColumn: def.sortByColumn });
    col.state = "pending";
    try {
      col.expr = parseExpression(def.expression);
    } catch (e) {
      this.diagnostics.push({ kind: "column", name: `${def.table}[${def.name}]`, message: (e as Error).message });
      col.state = "ready";
      col.values = new Array(table.n).fill(null);
    }
    table.addColumn(col);
  }

  /** Adds a calculated column to a built model. */
  defineColumn(def: CalculatedColumnDef): void {
    this.addCalculatedColumn(def);
    this.relCache = undefined;
  }

  /** A column's values, computing a calculated column the first time it is read. */
  valuesOf(col: ColRt): Cell[] {
    if (col.state === "ready") return col.values;
    if (col.state === "computing") throw new DaxError(`A circular dependency was detected in the calculated column ${col.table.name}[${col.name}].`);
    col.state = "computing";
    try {
      const values = this.interp.calculatedColumn(col.table, col.expr as Node);
      col.values = values.cells;
      // The column's type follows what the formula gave, unless the model said what it should be.
      if (!col.def || !(this.def.calculatedColumns ?? []).some((c) => c.table === col.table.name && c.name === col.name && c.type)) col.type = values.type;
      col.state = "ready";
    } catch (e) {
      col.state = "pending";
      throw e;
    }
    col.invalidate();
    return col.values;
  }

  table(name: string): TableRt {
    const t = this.tables.get(name.toLowerCase());
    if (!t) throw new DaxError(`The table "${name}" was not found in the model.`);
    return t;
  }

  findTable(name: string): TableRt | undefined {
    return this.tables.get(name.toLowerCase());
  }

  column(table: string, column: string): ColRt {
    const t = this.table(table);
    const c = t.column(column);
    if (!c) throw new DaxError(`The column "${column}" was not found in the table "${t.name}".`);
    return c;
  }

  measure(name: string): MeasureRt | undefined {
    return this.measures.get(name.toLowerCase());
  }

  /** Every relationship whose two tables exist. */
  relationships(): RelRt[] {
    if (this.relCache && this.relCache.tables === this.tables.size) return this.relCache.list;
    const list: RelRt[] = [];
    this.def.relationships.forEach((def, i) => {
      const many = this.findTable(def.many.table)?.column(def.many.column);
      const one = this.findTable(def.one.table)?.column(def.one.column);
      if (!many || !one) return;
      list.push(new RelRt(this, def.id ?? `rel${i + 1}`, def, many, one));
    });
    this.relCache = { tables: this.tables.size, list };
    return list;
  }

  /** The table marked as the date table, if any. */
  dateTable(): { table: TableRt; column: ColRt } | null {
    const marked = this.def.dateTable;
    if (marked) {
      const table = this.findTable(marked.table);
      const column = table?.column(marked.column);
      if (table && column) return { table, column };
    }
    for (const t of this.tables.values()) {
      if (t.def?.dateColumn) {
        const column = t.column(t.def.dateColumn);
        if (column) return { table: t, column };
      }
    }
    return null;
  }

  /** The date table behind a date column: the one marked, else the table the column is in. */
  dateTableOf(ref: ColumnRef): { table: TableRt; column: ColRt } {
    const column = this.column(ref.table, ref.column);
    return { table: column.table, column };
  }
}
