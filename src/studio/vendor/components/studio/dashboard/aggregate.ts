import type { TableRef } from "@/lib/database/types";
import type { AggregateResult } from "./aggregateCursor";

export async function aggregateDatabaseDataset(
  connectionId: string,
  tableRef: TableRef,
  groupByField: string,
  measureFields: string[],
  databaseApi: <T>(url: string, init?: RequestInit) => Promise<T>,
): Promise<AggregateResult> {
  const result = await databaseApi<{
    rows: { name: string; [k: string]: number | string }[];
    totalRows: number;
  }>(`/api/studio/database/connections/${connectionId}/aggregate`, {
    method: "POST",
    body: JSON.stringify({
      tableRef,
      groupBy: groupByField,
      measures: measureFields.map((field) => ({ field, agg: "sum" as const })),
    }),
  });
  return {
    chartData: result.rows,
    rowsProcessed: result.totalRows,
    totalRows: result.totalRows,
  };
}