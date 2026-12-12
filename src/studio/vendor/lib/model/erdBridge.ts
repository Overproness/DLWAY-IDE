// The ERD canvas's model (datasets, relationships drawn between their fields, measures) as a semantic model the DAX engine can run: each dataset becomes a table named after it, each relationship a many-to-one
// relationship from the foreign key to the key.

import type { DataFrame } from "../ml/preprocessing/types";
import { simpleFormulaToDax } from "../dataHub/measures/toDax";
import { tableFromFrame } from "./fromFrames";
import type { MeasureDef, ModelDefinition, RelationshipDef } from "./types";

export interface ErdTableInput {
  /** The table's name in formulas: the dataset's name. */
  name: string;
  df: DataFrame;
}

export interface ErdRelationshipInput {
  /** The "one" side, as the canvas draws it (the arrow starts here). */
  left: { table: string; column: string };
  /** The "many" side. */
  right: { table: string; column: string };
  cardinality: "one-to-many" | "one-to-one" | "many-to-many";
  id?: string;
}

export function relationshipsFromErd(rels: ErdRelationshipInput[]): RelationshipDef[] {
  return rels.map((r, i) => ({
    id: r.id ?? `rel${i + 1}`,
    many: { table: r.right.table, column: r.right.column },
    one: { table: r.left.table, column: r.left.column },
    cardinality: r.cardinality === "one-to-many" ? "many-to-one" : r.cardinality,
    crossFilter: r.cardinality === "one-to-many" ? "single" : "both",
  }));
}

export function modelFromErd(input: { tables: ErdTableInput[]; relationships: ErdRelationshipInput[]; measures: { name: string; formula: string }[] }): ModelDefinition {
  // A measure written in the canvas's simple language (SUM(orders.amount)) is handed to the DAX engine as the DAX it stands for; anything else is DAX already and goes as it is.
  const names = input.tables.map((t) => ({ name: t.name, columns: t.df.columns.map((c) => c.name) }));
  const measures: MeasureDef[] = input.measures.map((m) => ({ name: m.name, expression: simpleFormulaToDax(m.formula, names) ?? m.formula }));
  return { tables: input.tables.map((t) => tableFromFrame(t.name, t.df)), relationships: relationshipsFromErd(input.relationships), measures };
}
