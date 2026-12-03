import type { Column, ColumnType, DataFrame } from "./types";
import type { DatasetSchema } from "./columnSchema";

type RawCell = string | number | boolean | null | undefined;

export function bridgeToDataFrame(
  headers: string[],
  rows: RawCell[][],
  schema: DatasetSchema,
): DataFrame {
  const schemaMap = new Map(schema.columns.map((column) => [column.name, column]));

  const columns: Column[] = headers.map((name, colIdx) => {
    const type: ColumnType = schemaMap.get(name)?.type ?? "unknown";
    const rawValues = rows.map((row) => row[colIdx] ?? null);

    let values: Column["values"];
    switch (type) {
      case "float64":
      case "int64":
        values = rawValues.map((value) => {
          if (value === null || value === "") return null;
          const numeric = Number(value);
          return Number.isNaN(numeric) ? null : numeric;
        });
        break;
      case "boolean":
        values = rawValues.map((value) => {
          if (value === null || value === "") return null;
          return value === true || value === "true" || value === "1" || value === 1;
        });
        break;
      case "datetime":
        values = rawValues.map((value) => (value === null || value === "" ? null : String(value)));
        break;
      default:
        values = rawValues.map((value) => (value === null || value === "" ? null : String(value)));
    }

    return { name, type, values };
  });

  return { columns, rowCount: rows.length };
}
