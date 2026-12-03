// The semantic model: tables of data, how they relate, and the named calculations written on top of them (measures, calculated columns and tables, hierarchies, calculation groups,
// security roles). A plain description, saved as it is; lib/model/model.ts compiles it into something that can be queried.

/** A cell. `null` is DAX's BLANK. Dates are numbers of days since 1899-12-30 (the way DAX and Excel keep them), shown as dates because the column says they are. */
export type Cell = number | string | boolean | null;

export type ColumnType = "number" | "text" | "boolean" | "date";

export interface ModelColumn {
  name: string;
  type: ColumnType;
  values: Cell[];
  hidden?: boolean;
  description?: string;
  /** Another column of the table that gives this one its order: Month name sorted by Month number. */
  sortByColumn?: string;
  /** How a visual adds the column up when it is dropped on one: `none` for an id that must not be summed. */
  summarizeBy?: "sum" | "average" | "min" | "max" | "count" | "distinctCount" | "none";
  /** What the values mean: City, Country, Latitude, Longitude, Url, ImageUrl, Barcode… */
  dataCategory?: string;
  /** The column's own display format string. */
  format?: string;
  isKey?: boolean;
  displayFolder?: string;
  /** Other names a question can use for it ("territory" for region). */
  synonyms?: string[];
}

export interface ModelTable {
  name: string;
  columns: ModelColumn[];
  rowCount: number;
  hidden?: boolean;
  description?: string;
  /** The date column of a table marked as the date table: time-intelligence functions read it. */
  dateColumn?: string;
}

export interface ColumnRef {
  table: string;
  column: string;
}

export type CrossFilter = "single" | "both";

export interface RelationshipDef {
  id?: string;
  /** The many side (the foreign key). */
  many: ColumnRef;
  /** The one side (the key). */
  one: ColumnRef;
  cardinality?: "many-to-one" | "one-to-one" | "many-to-many";
  crossFilter?: CrossFilter;
  /** An inactive relationship only works inside USERELATIONSHIP. Default true. */
  active?: boolean;
}

export interface MeasureDef {
  name: string;
  expression: string;
  /** The table the measure is shown in. Measures have one model-wide namespace whatever table they sit in. */
  table?: string;
  format?: string;
  /** A DAX expression giving the format string (dynamic format strings). */
  formatExpression?: string;
  description?: string;
  displayFolder?: string;
  hidden?: boolean;
  /** Other names a question can use for it ("revenue"). */
  synonyms?: string[];
  /** A KPI on the measure: its value against a target (a measure, or an expression) and the ratios that say good, so-so, bad. */
  kpi?: { target?: string; goalExpression?: string; thresholds?: [number, number]; direction?: "higher-better" | "lower-better" };
}

export interface CalculatedColumnDef {
  table: string;
  name: string;
  expression: string;
  type?: ColumnType;
  hidden?: boolean;
  format?: string;
  sortByColumn?: string;
  /** Other names a question can use for it. */
  synonyms?: string[];
}

/** A column that puts the values of another column into named groups (East and West are "Americas"). */
export interface GroupColumnDef {
  table: string;
  /** The new column. */
  name: string;
  /** The column whose values are grouped. */
  column: string;
  groups: { name: string; members: (string | number)[] }[];
  /** What a value in no group is called ("Other" by default); null keeps the value itself. */
  other?: string | null;
  hidden?: boolean;
  synonyms?: string[];
}

/** A column that cuts a number column into bins of one size: the lower edge of the bin a value falls in, or its range ("0–500"). */
export interface BinColumnDef {
  table: string;
  name: string;
  column: string;
  size: number;
  /** Where the first bin starts (default 0). */
  start?: number;
  /** What a bin is called: its lower edge (the default) or its range. */
  label?: "lower" | "range";
  hidden?: boolean;
  synonyms?: string[];
}

/** A word taught to the question box for the whole model: "domestic" means the country is the USA. The field is a column as it is written in DAX (Customer[country]) or a measure ([Sales]). */
export interface LinguisticTerm {
  phrase: string;
  conditions: { field: string; op: string; numValue?: number; numValue2?: number; values?: (string | number)[] }[];
}

/** What the model tells the question box beyond the names of its fields: the synonyms are written on the measures and columns, and the terms are here. */
export interface LinguisticSchema {
  terms?: LinguisticTerm[];
}

export interface CalculatedTableDef {
  name: string;
  expression: string;
  hidden?: boolean;
}

export interface HierarchyDef {
  table: string;
  name: string;
  /** Column names, top level first. */
  levels: string[];
}

export interface CalculationItemDef {
  name: string;
  /** Written with SELECTEDMEASURE(). */
  expression: string;
  formatExpression?: string;
  ordinal?: number;
}

export interface CalculationGroupDef {
  /** The table the group is. */
  name: string;
  /** Its one column; the table name by default. */
  column?: string;
  /** The group with the higher precedence is applied first (wraps the others). */
  precedence?: number;
  items: CalculationItemDef[];
}

export interface FieldParameterDef {
  /** The table. */
  name: string;
  /** Its items: a label, the field it stands for (`Customer[region]` for a column, `[Sales]` for a measure) and the order. */
  items: { label: string; field: string; order?: number }[];
}

export interface RoleDef {
  name: string;
  /** One DAX condition per table; a row stays when it is true. */
  tableFilters: { table: string; expression: string }[];
  /** Tables, columns or measures a member of the role cannot see ("Orders", "Product[unit_cost]", "[Cost]"). */
  hidden?: string[];
  /** Off by default: a table filter that is true for every row still hides the rows that belong to no row of that table (a sale whose customer is unknown), as Power BI does. On: a filter that is
   *  true for every row of its table lifts the restriction on that table, so a "*" rule (see everything) really sees everything. */
  liftWhenAllRowsPass?: boolean;
}

/** A curated view of the model for one kind of question: the table the questions are about, the tables joined to it and the relationship each is reached through (see lib/model/explores.ts). */
export interface ExploreDef {
  name: string;
  description?: string;
  base: string;
  joins: { table: string; relationship?: string }[];
  /** The measures to show; by default every measure that can be worked out from the explore's tables. */
  measures?: string[];
}

export interface PerspectiveDef {
  name: string;
  tables: string[];
}

export type Summarization = "sum" | "min" | "max" | "count";

/** A summary table of a big table: what it groups by and what it holds (see lib/model/aggregations.ts). */
export interface AggregationDef {
  /** The summary table (already in the model, related to the dimension tables the same way the detail table is). */
  table: string;
  /** The table it summarises. */
  detail: string;
  /** Its columns that are the detail table's columns grouped by: the summary column and the detail column. */
  groupBy: { column: string; detail: string }[];
  /** What it holds for each group: the summary column, how it was made, and (for all but a count of rows) the detail column it came from. */
  summaries: { column: string; summarization: Summarization; detail?: string }[];
  /** Of two tables that can answer, the one with the higher precedence is tried first; by default the smaller. */
  precedence?: number;
}

/** How a big table is refreshed in parts (see lib/model/refreshPolicy.ts). */
export interface RefreshPolicyDef {
  table: string;
  /** The date column the parts are cut by. */
  column: string;
  /** The parts are days, months or years. */
  grain: "day" | "month" | "year";
  /** How far back the table is kept, and how far back it is re-read on every refresh (both in units of the grain, counted back from the last one). */
  keep: number;
  refresh: number;
  /** Only parts that are complete are re-read: the one still being filled is skipped. Default false. */
  completeOnly?: boolean;
}

export interface ModelDefinition {
  name?: string;
  /** What COUNTROWS gives for a table with no rows: "blank" (the default, as DAX does: a visual leaves the cell empty) or "zero". */
  countRowsOfNothing?: "blank" | "zero";
  /** The table marked as the date table and its date column (a calculated table cannot carry the mark itself). */
  dateTable?: { table: string; column: string };
  /** A visual that drops a number column on its values well makes a measure of it on the fly (an implicit measure); true says to make people write measures instead. */
  discourageImplicitMeasures?: boolean;
  /** The cultures the model has translated names for (`translations` has the names). */
  defaultCulture?: string;
  tables: ModelTable[];
  relationships: RelationshipDef[];
  measures?: MeasureDef[];
  calculatedColumns?: CalculatedColumnDef[];
  /** What the question box knows about the model: the terms of its own ("domestic customers"); the synonyms of fields are written on the fields. */
  linguistic?: LinguisticSchema;
  /** Columns that group the values of another column. */
  groups?: GroupColumnDef[];
  /** Columns that cut a number column into bins. */
  bins?: BinColumnDef[];
  calculatedTables?: CalculatedTableDef[];
  hierarchies?: HierarchyDef[];
  calculationGroups?: CalculationGroupDef[];
  fieldParameters?: FieldParameterDef[];
  roles?: RoleDef[];
  perspectives?: PerspectiveDef[];
  /** Curated views of the model, each with the joins its questions go along. */
  explores?: ExploreDef[];
  /** Summary tables a query is answered from when they can answer it. */
  aggregations?: AggregationDef[];
  /** How the big tables are refreshed in parts. */
  refreshPolicies?: RefreshPolicyDef[];
  /** Translated names: `{ fr: { "Sales": "Ventes", "Customer[region]": "Région" } }`. */
  translations?: Record<string, Record<string, string>>;
}
