import type { ColumnType } from "./types";

// Detectable "hint" subtypes layered on top of the DataFrame's storage ColumnType (PLAN 3.6).
// Deliberately NOT merged into ColumnType itself — every existing transform's
// acceptedColumnTypes filters against ColumnType, and widening it to include these would ripple
// through ~50 transform files for a UI-only feature (the type-icon badge + its override menu).
export type SemanticType =
  | "email"
  | "phone"
  | "currency"
  | "percentage"
  | "category"
  | "geospatial";

export interface ColumnMeta {
  name: string;
  type: ColumnType;
  nullable: boolean;
  uniqueCount: number;
  missingCount?: number;
  sampleValues: (string | number | null)[];
  min?: number;
  max?: number;
  meanLength?: number;
  /** Detected via a priority-ordered regex chain (schemaInference.ts::inferSemanticType) — not
   *  a cast target, just a display hint for the column header's type badge. */
  semanticType?: SemanticType;
}

export interface DatasetSchema {
  datasetId: string;
  datasetName: string;
  rowCount: number;
  columns: ColumnMeta[];
  inferredAt: number;
  sourceKind: "file" | "databaseQuery";
}

export interface SchemaDriftReport {
  hasDrift: boolean;
  addedColumns: string[];
  removedColumns: string[];
  typeChangedColumns: { name: string; was: ColumnType; now: ColumnType }[];
  nullabilityChangedColumns: string[];
}
