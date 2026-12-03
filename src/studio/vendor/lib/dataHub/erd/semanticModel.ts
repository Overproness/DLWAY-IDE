// Milestone 4, slice 6 — the ERD canvas's own data model (design artboard 10a: "drag field-to-
// field to join · dashed = auto-detect suggestion · measures feed notebooks & BI"). Tables +
// relationships + referential integrity shipped first; measures (the DAX-like formula language —
// lib/dataHub/measures/) are a later, separate follow-on, added additively here as an optional
// field so an already-saved model with no measures needs no migration.
//
// One semantic model per project (the design shows a single "sales_dw" breadcrumb, not a
// switcher) — persisted under the existing, general-purpose IDB `kv` store the exact way
// smartCollections.ts already established for "one small structured value per project," not a
// new dedicated object store.

import { openStudioDb } from "@/lib/idb/schema";
import { get as idbGet, put as idbPut } from "@/lib/idb/db";
import type { FieldFormatKind } from "./fieldFormat";

export interface FieldRef {
  datasetId: string;
  column: string;
}

export type RelationshipCardinality = "one-to-many" | "one-to-one" | "many-to-many";

export interface Relationship {
  id: string;
  /** The "one" side by convention — matches the design's own "customers ⟶ orders" arrow
   *  direction (dim -> fact). For one-to-one this is just "the side listed first"; for
   *  many-to-many neither side is privileged and referentialIntegrity.ts skips the orphan check
   *  entirely rather than guessing a direction that isn't real. */
  left: FieldRef;
  /** The "many" side. */
  right: FieldRef;
  cardinality: RelationshipCardinality;
  /** True for a relationship "✨ Auto-detect relations" suggested but the user hasn't accepted
   *  yet — the design's own "dashed = auto-detect suggestion" edge styling reads this. A accepted
   *  (or manually drawn) relationship is never suggested; this flag exists only to distinguish
   *  "shown, pending a decision" from "real." */
  suggested?: boolean;
}

export interface TablePosition {
  x: number;
  y: number;
}

/** A named DAX-like formula (lib/dataHub/measures/ — grammar/AST/validator/SQL compiler). The
 *  formula text is the single source of truth; nothing here parses or validates it — that's
 *  entirely the measures module's job, kept independent of this persistence layer the same way
 *  Relationship's own shape doesn't know how referentialIntegrity.ts checks it. */
export interface Measure {
  id: string;
  name: string;
  formula: string;
  /** DAX-accurate design: a measure's own display format is a property of the measure itself,
   *  not inherited from whatever column(s) it happens to aggregate — a "Revenue" measure and an
   *  "Order Count" measure both reading from the same table can (and usually should) format
   *  differently. Absent/"none" is a plain unformatted number. */
  format?: FieldFormatKind;
}

/** A column's own display-format setting (design artboard 10a's own "$ 1,234.00" field-format
 *  picker) — one entry per {table, column} pair that's ever had a format explicitly set (not one
 *  entry per column on the canvas; a column with no entry here just means "never formatted,"
 *  the same "absence isn't an error" convention every other optional array here already uses). */
export interface FieldFormat {
  datasetId: string;
  column: string;
  format: FieldFormatKind;
}

export interface SemanticModel {
  /** Which datasets are "tables" in this model — order is display-only. */
  datasetIds: string[];
  relationships: Relationship[];
  /** Optional — absent on any model saved before measures existed; every reader treats absence
   *  as "no measures", not an error. */
  measures?: Measure[];
  /** Optional — absent on any model saved before field formats existed; every reader treats
   *  absence as "nothing formatted", not an error. */
  fieldFormats?: FieldFormat[];
  /** React Flow node positions, keyed by datasetId — purely cosmetic (canvas layout), never read
   *  for relationship semantics. */
  positions: Record<string, TablePosition>;
  updatedAt: number;
}

function emptyModel(): SemanticModel {
  return { datasetIds: [], relationships: [], measures: [], fieldFormats: [], positions: {}, updatedAt: Date.now() };
}

interface KvRow {
  key: string;
  value: SemanticModel;
}

function kvKey(projectId: string): string {
  return `semanticModel:${projectId}`;
}

export async function loadSemanticModel(projectId: string): Promise<SemanticModel> {
  const db = await openStudioDb();
  const row = await idbGet<KvRow>(db, "kv", kvKey(projectId));
  return row?.value ?? emptyModel();
}

export async function saveSemanticModel(projectId: string, model: SemanticModel): Promise<void> {
  const db = await openStudioDb();
  await idbPut(db, "kv", { key: kvKey(projectId), value: { ...model, updatedAt: Date.now() } });
}

export function newRelationshipId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return `rel-${crypto.randomUUID()}`;
  return `rel-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Adds a table (a no-op if it's already in the model — dropping a dataset onto the canvas twice
 *  shouldn't duplicate it). */
export function addTableToModel(model: SemanticModel, datasetId: string, position: TablePosition): SemanticModel {
  if (model.datasetIds.includes(datasetId)) return model;
  return {
    ...model,
    datasetIds: [...model.datasetIds, datasetId],
    positions: { ...model.positions, [datasetId]: position },
  };
}

/** Removes a table, every relationship touching it, and every field format set on one of its
 *  columns — a dangling relationship referencing a table no longer on the canvas would be
 *  meaningless (and unrenderable: nothing to draw an edge to), and a stale field format for a
 *  column that no longer resolves to anything real is exactly the kind of orphaned state this
 *  function already exists to prevent for relationships. */
export function removeTableFromModel(model: SemanticModel, datasetId: string): SemanticModel {
  const { [datasetId]: _removed, ...positions } = model.positions;
  void _removed;
  return {
    ...model,
    datasetIds: model.datasetIds.filter((id) => id !== datasetId),
    relationships: model.relationships.filter((r) => r.left.datasetId !== datasetId && r.right.datasetId !== datasetId),
    fieldFormats: (model.fieldFormats ?? []).filter((f) => f.datasetId !== datasetId),
    positions,
  };
}

export function addRelationship(model: SemanticModel, relationship: Relationship): SemanticModel {
  return { ...model, relationships: [...model.relationships, relationship] };
}

export function removeRelationship(model: SemanticModel, id: string): SemanticModel {
  return { ...model, relationships: model.relationships.filter((r) => r.id !== id) };
}

export function updateRelationshipCardinality(model: SemanticModel, id: string, cardinality: RelationshipCardinality): SemanticModel {
  return { ...model, relationships: model.relationships.map((r) => (r.id === id ? { ...r, cardinality } : r)) };
}

export function acceptSuggestedRelationship(model: SemanticModel, id: string): SemanticModel {
  return { ...model, relationships: model.relationships.map((r) => (r.id === id ? { ...r, suggested: undefined } : r)) };
}

export function updateTablePosition(model: SemanticModel, datasetId: string, position: TablePosition): SemanticModel {
  return { ...model, positions: { ...model.positions, [datasetId]: position } };
}

export function newMeasureId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return `measure-${crypto.randomUUID()}`;
  return `measure-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function addMeasure(model: SemanticModel, measure: Measure): SemanticModel {
  return { ...model, measures: [...(model.measures ?? []), measure] };
}

export function updateMeasure(model: SemanticModel, id: string, patch: Partial<Pick<Measure, "name" | "formula">>): SemanticModel {
  return { ...model, measures: (model.measures ?? []).map((m) => (m.id === id ? { ...m, ...patch } : m)) };
}

export function removeMeasure(model: SemanticModel, id: string): SemanticModel {
  return { ...model, measures: (model.measures ?? []).filter((m) => m.id !== id) };
}

/** Sets (or replaces) a column's display format. "none" is stored explicitly rather than
 *  removing the entry — an explicit "reset to Default" is a real user action worth keeping
 *  distinct from "never touched," even though both currently render identically; clearFieldFormat
 *  below is the one that actually removes the entry. */
export function setFieldFormat(model: SemanticModel, datasetId: string, column: string, format: FieldFormatKind): SemanticModel {
  const existing = model.fieldFormats ?? [];
  const withoutThis = existing.filter((f) => !(f.datasetId === datasetId && f.column === column));
  return { ...model, fieldFormats: [...withoutThis, { datasetId, column, format }] };
}

export function clearFieldFormat(model: SemanticModel, datasetId: string, column: string): SemanticModel {
  return { ...model, fieldFormats: (model.fieldFormats ?? []).filter((f) => !(f.datasetId === datasetId && f.column === column)) };
}
