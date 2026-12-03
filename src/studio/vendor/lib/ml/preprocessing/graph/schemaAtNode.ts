import type { DataFrame } from "../types";
import type { ColumnMeta, DatasetSchema } from "../columnSchema";

/** Converts a resolved node's output DataFrame into a DatasetSchema — what a node's config
 *  panel (and the field components it renders: KeyPairsField, ConditionsField, ...) need for
 *  live, schema-aware column dropdowns. Distinct from lib/ml/preprocessing/types.ts's
 *  dfToColumnMeta, which produces the unrelated lib/database/types.ts ColumnMeta shape used for
 *  the database wire format, not this one (uniqueCount/sampleValues/min/max). */
export function dataFrameToSchema(
  df: DataFrame,
  datasetId: string,
  datasetName: string,
): DatasetSchema {
  const columns: ColumnMeta[] = df.columns.map((column) => {
    const nonNull = column.values.filter(
      (value) => value !== null && value !== "",
    );
    const numeric = nonNull
      .map((value) => (typeof value === "number" ? value : Number(value)))
      .filter((value) => !Number.isNaN(value));
    const sampleValues: ColumnMeta["sampleValues"] = [];
    const seen = new Set<string>();
    for (const value of nonNull) {
      const key = String(value);
      if (seen.has(key)) continue;
      seen.add(key);
      sampleValues.push(typeof value === "number" ? value : String(value));
      if (sampleValues.length >= 5) break;
    }
    const stringLengths =
      column.type === "string"
        ? nonNull.map((value) => String(value).length)
        : [];
    return {
      name: column.name,
      type: column.type,
      nullable: nonNull.length < column.values.length,
      uniqueCount: new Set(nonNull.map((value) => String(value))).size,
      sampleValues,
      min: numeric.length
        ? numeric.reduce((a, b) => Math.min(a, b), Infinity)
        : undefined,
      max: numeric.length
        ? numeric.reduce((a, b) => Math.max(a, b), -Infinity)
        : undefined,
      meanLength: stringLengths.length
        ? stringLengths.reduce((sum, value) => sum + value, 0) /
          stringLengths.length
        : undefined,
    };
  });

  return {
    datasetId,
    datasetName,
    rowCount: df.rowCount,
    columns,
    inferredAt: Date.now(),
    sourceKind: "file",
  };
}
