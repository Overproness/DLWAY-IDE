// Shared "resolve a dataset's real column schema via a live DuckDB engine" — extracted out of
// SchemaEditor.tsx once the ERD canvas needed the identical resolution a second time (one table
// per node, each needing its own schema), rather than duplicating the type-override logic in two
// places where a future fix could land in one and not the other.
//
// inferSchema's own type detection (inferColumn, lib/ml/preprocessing/schemaInference.ts) is a
// string/number heuristic built for values coming out of the CSV/text format parsers. Fed
// DuckDB-native sample rows instead, it mistypes anything DuckDB itself already resolved to a
// non-numeric column (a DATE reads back as a raw epoch-ms number, so it "looks" int64) —
// confirmed live: a DATE column read back Date32<DAY> from the engine but showed as int64 before
// this override. The engine's own Arrow-derived type (arrowTypeToColumnType, already used by
// loadDatasetSource for exactly this reason) is authoritative; inferSchema's own contribution
// that's still trustworthy for DuckDB-sourced rows is semanticType (a plain String()-of-the-value
// regex match, indifferent to numeric-vs-date typing).

import { loadDatasetSource, arrowTypeToColumnType, type LoadedDatasetSource } from "../transform/loadDatasetSource";
import { inferSchema } from "@/lib/ml/preprocessing/schemaInference";
import type { DatasetSchema } from "@/lib/ml/preprocessing/columnSchema";
import type { EngineHandle } from "../engine/types";
import type { CellValue } from "@/lib/ml/preprocessing/types";

export interface ResolvedTableSchema {
  source: LoadedDatasetSource;
  schema: DatasetSchema;
  /** The raw sample rows inferSchema was built from — a caller needing per-column sample values
   *  (e.g. uniqueRatioOf) can reuse this instead of re-deriving it from source.sampleDf. */
  raw: (CellValue | undefined)[][];
}

/** Returns null when the dataset has no single file to read (a multi-file tree) or its format
 *  isn't DuckDB-readable — the same "not resolvable" cases loadDatasetSource itself already
 *  reports as null, passed through rather than re-described here. */
export async function resolveTableSchema(
  projectId: string,
  datasetId: string,
  datasetName: string,
  engine: EngineHandle,
  sampleRows: number,
): Promise<ResolvedTableSchema | null> {
  const source = await loadDatasetSource(projectId, datasetId, engine, sampleRows);
  if (!source) return null;

  const headers = source.sampleDf.columns.map((c) => c.name);
  const raw: (CellValue | undefined)[][] = source.sampleDf.columns.length
    ? source.sampleDf.columns[0].values.map((_, ri) => source.sampleDf.columns.map((c) => c.values[ri] as CellValue))
    : [];
  const schema = inferSchema(datasetId, datasetName, headers, raw);
  schema.columns.forEach((meta, ci) => {
    const engineCol = source.columns[ci];
    if (engineCol) meta.type = arrowTypeToColumnType(engineCol.type);
  });

  return { source, schema, raw };
}
