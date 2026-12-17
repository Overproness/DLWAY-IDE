import type { Column, ColumnType, DataFrame } from "./types";
import type { DatasetSchema } from "./columnSchema";

type RawCell = string | number | boolean | null | undefined;

export function bridgeToDataFrame(
  headers: string[],
  rows: RawCell[][],
  schema: DatasetSchema,
): DataFrame {
  const schemaMap = new Map(schema.columns.map((column) => [column.name, column]));

  // One pass per column straight into its array: no intermediate copy of the column (a table of millions of cells, such as one
  // after one-hot encoding, used to be copied once more here than needed).
  const count = rows.length;
  const columns: Column[] = headers.map((name, colIdx) => {
    const type: ColumnType = schemaMap.get(name)?.type ?? "unknown";
    const values = new Array(count);
    switch (type) {
      case "float64":
      case "int64":
        for (let r = 0; r < count; r++) {
          const value = rows[r][colIdx] ?? null;
          if (typeof value === "number") values[r] = Number.isNaN(value) ? null : value;
          else if (value === null || value === "") values[r] = null;
          else {
            const numeric = Number(value);
            values[r] = Number.isNaN(numeric) ? null : numeric;
          }
        }
        break;
      case "boolean":
        for (let r = 0; r < count; r++) {
          const value = rows[r][colIdx] ?? null;
          values[r] = value === null || value === "" ? null : value === true || value === "true" || value === "1" || value === 1;
        }
        break;
      default:
        // datetime and text are kept as text
        for (let r = 0; r < count; r++) {
          const value = rows[r][colIdx] ?? null;
          values[r] = value === null || value === "" ? null : typeof value === "string" ? value : String(value);
        }
    }
    return { name, type, values: values as Column["values"] };
  });

  return { columns, rowCount: rows.length };
}
