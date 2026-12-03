// lib/database/adapters/sql-shared.ts
import { AggregateSpec, TableRef, AggregateRowResult } from "../types";

export type SqlDialect = "postgres" | "mysql" | "redshift" | "snowflake" | "bigquery";

function quoteIdent(name: string, dialect: SqlDialect): string {
  if (dialect === "mysql" || dialect === "bigquery") {
    return `\`${name.replace(/`/g, "``")}\``;
  }
  return `"${name.replace(/"/g, '""')}"`;
}

export function buildAggSql(
  tableRef: TableRef,
  spec: AggregateSpec,
  dialect: SqlDialect,
): string {
  // ✅ Type-safe filter
  const parts = [tableRef.schema, tableRef.name].filter((p): p is string => p != null && p !== '');
  const quotedParts = parts.map((p) => quoteIdent(p, dialect));
  const qualifiedTable = quotedParts.join(".");
  const groupCol = quoteIdent(spec.groupBy, dialect);
  const selectParts = [`${groupCol} AS name`];
  for (const m of spec.measures) {
    const col = quoteIdent(m.field, dialect);
    const fn = m.agg.toUpperCase();
    selectParts.push(`${fn}(${col}) AS ${quoteIdent(m.field, dialect)}`);
  }
  return `SELECT ${selectParts.join(", ")} FROM ${qualifiedTable} GROUP BY ${groupCol}`;
}

export interface SqlClient {
  query(sql: string, params?: any[]): Promise<{ rows: any[] }>;
}

export async function sqlAggregate(
  client: SqlClient,
  tableRef: TableRef,
  spec: AggregateSpec,
  dialect: SqlDialect,
): Promise<AggregateRowResult> {
  const sql = buildAggSql(tableRef, spec, dialect);
  const result = await client.query(sql);
  return { rows: result.rows, totalGroups: result.rows.length };
}

export async function sqlEstimatedCount(
  client: SqlClient,
  tableRef: TableRef,
  dialect: SqlDialect,
): Promise<number> {
  const parts = [tableRef.schema, tableRef.name].filter((p): p is string => p != null && p !== '');
  const quotedParts = parts.map((p) => quoteIdent(p, dialect));
  const qualifiedTable = quotedParts.join(".");

  switch (dialect) {
    case "postgres":
    case "redshift": {
      const result = await client.query(
        `SELECT reltuples::bigint AS estimate FROM pg_class WHERE oid = $1::regclass`,
        [parts.join(".")],
      );
      const estimate = result.rows[0]?.estimate;
      if (estimate && estimate > 0) return Number(estimate);
      const exact = await client.query(`SELECT COUNT(*) AS count FROM ${qualifiedTable}`);
      return Number(exact.rows[0]?.count ?? 0);
    }
    case "mysql": {
      const dbName = tableRef.database || parts[0];
      const tableName = tableRef.name;
      const result = await client.query(
        `SELECT TABLE_ROWS AS estimate FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
        [dbName, tableName],
      );
      const estimate = result.rows[0]?.estimate;
      if (estimate && estimate > 0) return Number(estimate);
      const exact = await client.query(`SELECT COUNT(*) AS count FROM ${qualifiedTable}`);
      return Number(exact.rows[0]?.count ?? 0);
    }
    case "snowflake": {
      const result = await client.query(
        `SELECT row_count AS estimate FROM ${tableRef.database || parts[0]}.INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME = ?`,
        [tableRef.name],
      );
      const estimate = result.rows[0]?.estimate;
      if (estimate && estimate > 0) return Number(estimate);
      const exact = await client.query(`SELECT COUNT(*) AS count FROM ${qualifiedTable}`);
      return Number(exact.rows[0]?.count ?? 0);
    }
    case "bigquery": {
      const dataset = tableRef.schema || parts[0];
      const table = tableRef.name;
      const result = await client.query(
        `SELECT row_count AS estimate FROM \`${dataset}.__TABLES__\` WHERE table_id = ?`,
        [table],
      );
      const estimate = result.rows[0]?.estimate;
      if (estimate && estimate > 0) return Number(estimate);
      const exact = await client.query(`SELECT COUNT(*) AS count FROM \`${dataset}.${table}\``);
      return Number(exact.rows[0]?.count ?? 0);
    }
    default: {
      const exact = await client.query(`SELECT COUNT(*) AS count FROM ${qualifiedTable}`);
      return Number(exact.rows[0]?.count ?? 0);
    }
  }
}