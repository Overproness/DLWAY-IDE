// Milestone 4, ERD canvas — "Export model" (design artboard 10a's own model-export scope item).
// Four pure, dependency-free text generators over the same semantic model the canvas already
// builds: JSON (a structural snapshot), SQL DDL (CREATE TABLE + FOREIGN KEY), a Python Pandera
// DataFrameSchema per table, and a Python Pydantic BaseModel per table. Mirrors
// lib/dataHub/structure/loaderCodegen.ts's own established shape (plain string generators over
// one shared config, no I/O) rather than inventing a new convention.
//
// A real, deliberate value-add over a bare column-type dump: when a table's dataset has saved
// constraints (lib/dataHub/schema/constraints.ts, Schema Editor slice 2 — already-built, already
// in useDatasetStore, previously never read by anything outside the Schema Editor itself), a
// not-null constraint drops the field's nullability and a range constraint becomes a real Pandera
// Check / Pydantic Field bound — not just a column-type table. A "unique" constraint is
// deliberately NOT mapped to Pandera/Pydantic: Pandera's per-column `unique=True` only checks
// within a single DataFrame instance, and Pydantic has no single-row concept of uniqueness at
// all (it validates one record at a time) — mapping it would silently promise a guarantee neither
// library can actually enforce at that scope.

import { quoteIdent } from "../engine/sql";
import type { ColumnType } from "@/lib/ml/preprocessing/types";
import type { Relationship } from "./semanticModel";
import type { Constraint } from "../schema/constraints";

export interface ExportColumn {
  name: string;
  type: ColumnType;
}

export interface ExportTable {
  datasetId: string;
  datasetName: string;
  columns: ExportColumn[];
  /** The dataset's saved constraints, if the Schema Editor was ever opened/saved for it — absent
   *  is a real, common case (not every dataset has one), not an error. */
  constraints?: Constraint[];
}

export interface ModelExportConfig {
  tables: ExportTable[];
  relationships: Relationship[];
}

const SQL_TYPE: Record<ColumnType, string> = {
  float64: "DOUBLE",
  int64: "BIGINT",
  string: "VARCHAR",
  boolean: "BOOLEAN",
  datetime: "TIMESTAMP",
  text: "TEXT",
  mediaRef: "VARCHAR",
  geometry: "VARCHAR",
  json: "JSON",
  unknown: "VARCHAR",
};

// Pandera Column dtypes: str/bool/object are real Python builtins, safe bare — but "int64"/
// "float64" are numpy dtype NAMES, not Python identifiers, and would raise a real NameError if
// left unquoted (caught only by actually executing generated output through a real interpreter,
// not by inspecting the generated text — the same class of miss this session has hit before).
const PANDERA_DTYPE: Record<ColumnType, string> = {
  float64: '"float64"',
  int64: '"int64"',
  string: "str",
  boolean: "bool",
  datetime: '"datetime64[ns]"',
  text: "str",
  mediaRef: "str",
  geometry: "str",
  json: "str",
  unknown: "object",
};

const PYDANTIC_TYPE: Record<ColumnType, string> = {
  float64: "float",
  int64: "int",
  string: "str",
  boolean: "bool",
  datetime: "datetime",
  text: "str",
  mediaRef: "str",
  geometry: "str",
  json: "str",
  unknown: "Any",
};

function tableNameById(tables: ExportTable[], datasetId: string): string {
  return tables.find((t) => t.datasetId === datasetId)?.datasetName ?? datasetId;
}

function pyStr(s: string): string {
  return JSON.stringify(s);
}

/** Sanitizes a free-form name into a valid Python identifier — snake_case, non-alnum collapsed
 *  to underscores, a leading digit prefixed. Mirrors loaderCodegen.ts's toPythonClassName() in
 *  spirit (same edge cases) but for lower_snake_case field/variable names rather than
 *  PascalCase class names. */
function toPythonIdentifier(name: string, fallback: string): string {
  const snake = name
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  if (!snake) return fallback;
  return /^[0-9]/.test(snake) ? `_${snake}` : snake;
}

/** Mirrors loaderCodegen.ts's toPythonClassName() exactly (same word-splitting/Pascal-casing
 *  rules) — not re-derived, so a table name sanitizes identically whether it ends up naming a
 *  loader Dataset class or a Pydantic model. */
function toPythonClassName(name: string): string {
  const words = name.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  const pascal = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
  if (!pascal) return "CustomModel";
  return /^[0-9]/.test(pascal) ? `Model${pascal}` : pascal;
}

function notNullColumns(constraints: Constraint[] | undefined): Set<string> {
  return new Set((constraints ?? []).filter((c) => c.kind === "not-null").map((c) => c.column));
}

function rangeByColumn(constraints: Constraint[] | undefined): Map<string, { min?: number; max?: number }> {
  const map = new Map<string, { min?: number; max?: number }>();
  for (const c of constraints ?? []) {
    if (c.kind === "range") map.set(c.column, { min: c.min, max: c.max });
  }
  return map;
}

/** A structural JSON snapshot of the model — every table's columns (with real, resolved types)
 *  and every relationship (dataset ids resolved to table names), plus each column's saved
 *  not-null/range constraints when present. Not meant to round-trip back into a SemanticModel
 *  (positions/ids are deliberately omitted — this is an export for other tools, not a backup). */
export function generateJsonExport(config: ModelExportConfig): string {
  const model = {
    tables: config.tables.map((t) => ({
      name: t.datasetName,
      columns: t.columns.map((c) => {
        const notNull = notNullColumns(t.constraints);
        const ranges = rangeByColumn(t.constraints);
        const range = ranges.get(c.name);
        return {
          name: c.name,
          type: c.type,
          nullable: !notNull.has(c.name),
          ...(range ? { min: range.min ?? null, max: range.max ?? null } : {}),
        };
      }),
    })),
    relationships: config.relationships.map((r) => ({
      left: { table: tableNameById(config.tables, r.left.datasetId), column: r.left.column },
      right: { table: tableNameById(config.tables, r.right.datasetId), column: r.right.column },
      cardinality: r.cardinality,
      suggested: r.suggested ?? false,
    })),
  };
  return JSON.stringify(model, null, 2);
}

/** Orders tables so a "one" side (a relationship's `left`) is always created before any "many"
 *  side (`right`) that references it — required for the inline FOREIGN KEY constraints below,
 *  since a referenced table has to already exist. Kahn's algorithm; a genuine cycle (rare — would
 *  need two relationships pointing at each other's tables) just appends whatever's left in its
 *  original order rather than looping forever, and generateSqlDdl's own inline-vs-deferred check
 *  below is what actually notices and discloses the leftover case, not this function. */
function topoSortTables(tables: ExportTable[], relationships: Relationship[]): ExportTable[] {
  const dependsOn = new Map<string, Set<string>>();
  for (const t of tables) dependsOn.set(t.datasetId, new Set());
  for (const r of relationships) {
    if (r.cardinality === "many-to-many" || r.left.datasetId === r.right.datasetId) continue;
    if (dependsOn.has(r.right.datasetId) && dependsOn.has(r.left.datasetId)) {
      dependsOn.get(r.right.datasetId)!.add(r.left.datasetId);
    }
  }
  const ordered: ExportTable[] = [];
  const placed = new Set<string>();
  let remaining = [...tables];
  while (remaining.length > 0) {
    const ready = remaining.filter((t) => [...dependsOn.get(t.datasetId)!].every((dep) => placed.has(dep)));
    if (ready.length === 0) {
      ordered.push(...remaining); // cycle — bail out in original order, disclosed via deferral below
      break;
    }
    for (const t of ready) {
      ordered.push(t);
      placed.add(t.datasetId);
    }
    remaining = remaining.filter((t) => !placed.has(t.datasetId));
  }
  return ordered;
}

/** CREATE TABLE per table, topologically ordered (see topoSortTables), each carrying its own
 *  inline FOREIGN KEY table constraints (a NOT NULL column modifier when the Schema Editor's own
 *  constraint says so). Deliberately NOT `ALTER TABLE ... ADD FOREIGN KEY` — confirmed live
 *  against a real DuckDB engine (`duckdb.connect()`, Python bindings, v1.5.5) that DuckDB itself
 *  has no support for adding a foreign key via ALTER TABLE at all ("Not implemented Error: No
 *  support for that ALTER TABLE option yet!"), and DuckDB is this app's own live query engine —
 *  exporting DDL a user can't actually run against the same engine the app itself uses would be a
 *  real, not cosmetic, defect. Inline constraints are also the more portable choice (every other
 *  mainstream SQL engine supports them too), at the cost of needing table-creation order sorted
 *  first. A relationship whose "one" side can't be placed before its "many" side (a genuine
 *  cycle) is deferred to a disclosing SQL comment rather than silently dropped or emitted
 *  out-of-order. many-to-many relationships are always comment-only — the same "no single FK
 *  direction" reasoning referentialIntegrity.ts's own header already established for that
 *  cardinality. A referenced ("left"/"one") column also needs a real PRIMARY KEY or UNIQUE
 *  constraint before any SQL engine will accept a FOREIGN KEY pointing at it — confirmed live
 *  against the same real DuckDB engine ("there is no primary key or unique constraint for
 *  referenced table"), not assumed. Rather than silently fail or defer every relationship whose
 *  referenced column lacks an explicit Schema Editor "unique" constraint (the common case — a
 *  hand-drawn or auto-detected relationship rarely also has one), a UNIQUE constraint is added
 *  automatically for any column actually used as an emitted FK's target: that's exactly what this
 *  ERD's own left=one/right=many convention already means a "left" column is. Identifier quoting
 *  goes through quoteIdent (engine/sql.ts), this codebase's one injection-surface primitive, even
 *  though every name here originates from already-trusted dataset/column metadata, not
 *  user-typed SQL. */
export function generateSqlDdl(config: ModelExportConfig): string {
  const orderedTables = topoSortTables(config.tables, config.relationships);
  const orderIndex = new Map(orderedTables.map((t, i) => [t.datasetId, i]));

  const fkByRightTable = new Map<string, Relationship[]>();
  const deferred: Relationship[] = [];
  for (const r of config.relationships) {
    if (r.cardinality === "many-to-many") {
      deferred.push(r);
      continue;
    }
    const leftIdx = orderIndex.get(r.left.datasetId);
    const rightIdx = orderIndex.get(r.right.datasetId);
    if (leftIdx === undefined || rightIdx === undefined || leftIdx >= rightIdx) {
      deferred.push(r);
      continue;
    }
    if (!fkByRightTable.has(r.right.datasetId)) fkByRightTable.set(r.right.datasetId, []);
    fkByRightTable.get(r.right.datasetId)!.push(r);
  }

  const autoUniqueByTable = new Map<string, Set<string>>();
  for (const rels of fkByRightTable.values()) {
    for (const r of rels) {
      if (!autoUniqueByTable.has(r.left.datasetId)) autoUniqueByTable.set(r.left.datasetId, new Set());
      autoUniqueByTable.get(r.left.datasetId)!.add(r.left.column);
    }
  }

  const lines: string[] = [];
  for (const t of orderedTables) {
    const notNull = notNullColumns(t.constraints);
    const explicitUnique = new Set((t.constraints ?? []).filter((c) => c.kind === "unique").map((c) => c.column));
    const autoUnique = autoUniqueByTable.get(t.datasetId) ?? new Set<string>();
    lines.push(`CREATE TABLE ${quoteIdent(t.datasetName)} (`);
    const colLines = t.columns.map((c) => {
      const sqlType = SQL_TYPE[c.type] ?? "VARCHAR";
      const notNullSuffix = notNull.has(c.name) ? " NOT NULL" : "";
      const uniqueSuffix = explicitUnique.has(c.name) || autoUnique.has(c.name) ? " UNIQUE" : "";
      return `  ${quoteIdent(c.name)} ${sqlType}${notNullSuffix}${uniqueSuffix}`;
    });
    const fkLines = (fkByRightTable.get(t.datasetId) ?? []).map((r) => {
      const leftTable = tableNameById(config.tables, r.left.datasetId);
      return `  FOREIGN KEY (${quoteIdent(r.right.column)}) REFERENCES ${quoteIdent(leftTable)}(${quoteIdent(r.left.column)})`;
    });
    lines.push([...colLines, ...fkLines].join(",\n"));
    lines.push(");");
    lines.push("");
  }
  for (const r of deferred) {
    const leftTable = tableNameById(config.tables, r.left.datasetId);
    const rightTable = tableNameById(config.tables, r.right.datasetId);
    if (r.cardinality === "many-to-many") {
      lines.push(
        `-- ${rightTable}.${r.right.column} <-> ${leftTable}.${r.left.column}: many-to-many, no single FK direction to emit (see referentialIntegrity.ts).`,
      );
    } else {
      lines.push(
        `-- ${rightTable}.${r.right.column} -> ${leftTable}.${r.left.column} (${r.cardinality}): not emitted as a FOREIGN KEY: ${leftTable} isn't created before ${rightTable} in this export (a relationship cycle), and DuckDB has no ALTER TABLE ADD FOREIGN KEY to add it after the fact.`,
      );
    }
  }
  return lines.join("\n");
}

/** One pa.DataFrameSchema per table. A not-null constraint sets nullable=False; a range
 *  constraint adds a real pa.Check.in_range/ge/le bound — both read from the same saved
 *  Constraint[] the Schema Editor itself writes, not re-derived or guessed. */
export function generatePanderaSchema(config: ModelExportConfig): string {
  // pandera.pandas, not the top-level pandera import — verified live against a real pandera
  // 0.33.1 install: the top-level import still works but now emits its own FutureWarning
  // recommending exactly this path for pandas validation, so generated code shouldn't hand a
  // user a deprecation warning on its very first run.
  const lines: string[] = ["import pandera.pandas as pa", ""];
  for (const t of config.tables) {
    const notNull = notNullColumns(t.constraints);
    const ranges = rangeByColumn(t.constraints);
    const varName = toPythonIdentifier(t.datasetName, "table") + "_schema";
    lines.push(`${varName} = pa.DataFrameSchema({`);
    for (const c of t.columns) {
      const dtype = PANDERA_DTYPE[c.type] ?? "object";
      const nullable = !notNull.has(c.name);
      const range = ranges.get(c.name);
      const checkArgs: string[] = [];
      if (range) {
        if (range.min != null && range.max != null) checkArgs.push(`pa.Check.in_range(${range.min}, ${range.max})`);
        else if (range.min != null) checkArgs.push(`pa.Check.ge(${range.min})`);
        else if (range.max != null) checkArgs.push(`pa.Check.le(${range.max})`);
      }
      const checksArg = checkArgs.length > 0 ? `, checks=[${checkArgs.join(", ")}]` : "";
      lines.push(`    ${pyStr(c.name)}: pa.Column(${dtype}, nullable=${nullable ? "True" : "False"}${checksArg}),`);
    }
    lines.push("})");
    lines.push("");
  }
  return lines.join("\n");
}

/** One Pydantic BaseModel per table. A not-null constraint drops the field from Optional[...];
 *  a range constraint becomes a real Field(ge=..., le=...) bound, on the SAME field whether or
 *  not it's also Optional (Pydantic allows a default alongside ge/le just fine). Field names are
 *  sanitized to valid Python identifiers (see toPythonIdentifier) since a real column name
 *  ("customer id", say) isn't always already one. */
export function generatePydanticModels(config: ModelExportConfig): string {
  const lines: string[] = ["from datetime import datetime", "from typing import Any, Optional", "from pydantic import BaseModel, Field", ""];
  for (const t of config.tables) {
    const notNull = notNullColumns(t.constraints);
    const ranges = rangeByColumn(t.constraints);
    const className = toPythonClassName(t.datasetName);
    lines.push(`class ${className}(BaseModel):`);
    if (t.columns.length === 0) lines.push("    pass");
    for (const c of t.columns) {
      const pyType = PYDANTIC_TYPE[c.type] ?? "Any";
      const isNotNull = notNull.has(c.name);
      const range = ranges.get(c.name);
      const fieldName = toPythonIdentifier(c.name, "field");
      const annotatedType = isNotNull ? pyType : `Optional[${pyType}]`;
      // Nullable fields always default via Field(default=None, ...) rather than a bare "= None"
      // — a range-constrained field needs Field(...) either way, so using it uniformly avoids a
      // field's assignment syntax silently changing shape depending on whether it also happens
      // to have a range constraint.
      const fieldArgs: string[] = [];
      if (!isNotNull) fieldArgs.push("default=None");
      if (range?.min != null) fieldArgs.push(`ge=${range.min}`);
      if (range?.max != null) fieldArgs.push(`le=${range.max}`);
      const assignment = fieldArgs.length > 0 ? ` = Field(${fieldArgs.join(", ")})` : "";
      lines.push(`    ${fieldName}: ${annotatedType}${assignment}`);
    }
    lines.push("");
    lines.push("");
  }
  return lines.join("\n").replace(/\n\n\n$/, "\n");
}
