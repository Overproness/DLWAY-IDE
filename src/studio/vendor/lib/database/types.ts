import type { DatabaseEngine } from "@/lib/models";
import type { IncrementalRequest, KeysetRequest, PagingInfo } from "./keysetPaging";
import type { WritePolicy } from "./write/policy";

export type { DatabaseEngine };

export type DatabaseObjectKind = "table" | "view" | "collection";

export interface EncryptedSecretPayload {
  alg: "aes-256-gcm";
  keyVersion: number;
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface DatabaseConnectionConfig {
  host?: string;
  port?: number;
  database?: string;
  schema?: string;
  username?: string;
  ssl?: boolean;
  connectionString?: string;
  account?: string;
  warehouse?: string;
  role?: string;
  projectId?: string;
  dataset?: string;
  location?: string;
  /** Where data read from or written to the connection may go: "public", "organizational" (the default) or "private" (lib/governance/privacy.ts). */
  privacy?: "public" | "organizational" | "private";
  authMode?: "password" | "connectionString" | "serviceAccount" | "privateKey" | "none" | "bearer" | "header" | "basic";
  options?: Record<string, string | number | boolean>;
  // REST/GraphQL ("http") connector
  baseUrl?: string;
  recordsPath?: string;
  paginationStrategy?: "none" | "offset" | "page";
  pageParam?: string;
  limitParam?: string;
  // Shared HTTP-style auth (http + vector)
  headerName?: string;
  // Vector DB connector
  vectorProvider?: "pinecone" | "qdrant" | "chroma";
  collection?: string;
  namespace?: string;
}

export interface DatabaseConnectionSecret {
  password?: string;
  connectionString?: string;
  privateKey?: string;
  serviceAccountJson?: string;
  token?: string;
}

export interface DatabaseConnectionInput {
  name: string;
  engine: DatabaseEngine;
  adminMode?: boolean;
  /** How pipelines may write to it. Omitted: off. */
  writePolicy?: Partial<WritePolicy>;
  config: DatabaseConnectionConfig;
  secrets: DatabaseConnectionSecret;
}

export interface DatabaseConnectionPublic {
  id: string;
  name: string;
  engine: DatabaseEngine;
  adminMode: boolean;
  /** How pipelines may write to it; "off" unless it was turned on. */
  writePolicy: WritePolicy;
  config: DatabaseConnectionConfig;
  schemaCache?: SchemaSnapshot | null;
  lastTestedAt?: string | null;
  lastTestStatus?: "ok" | "failed" | null;
  lastTestMessage?: string | null;
  /** Round trip from the DLWAY server to the database during the last successful test — not
   *  from the user's browser. Null when the last test failed or predates this field. */
  lastTestLatencyMs?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface LoadedDatabaseConnection extends DatabaseConnectionPublic {
  userId: string;
  secrets: DatabaseConnectionSecret;
}

export interface TableRef {
  engine: DatabaseEngine;
  kind: DatabaseObjectKind;
  database?: string;
  schema?: string;
  name: string;
  displayName?: string;
}

export interface ColumnMeta {
  name: string;
  type: string;
  nullable?: boolean;
  ordinal?: number;
  sampleValues?: string[];
}

export interface TableMeta {
  ref: TableRef;
  columns?: ColumnMeta[];
  rowCountEstimate?: number | null;
  /** The primary key's columns, in order, when the engine could say — what a table is read in order by. */
  primaryKey?: string[];
}

export interface SchemaMeta {
  name: string;
  database?: string;
  tables: TableMeta[];
}

export interface SchemaSnapshot {
  engine: DatabaseEngine;
  connectionId: string;
  refreshedAt: number;
  schemas: SchemaMeta[];
}

export interface DatabaseRowsResult {
  headers: string[];
  rows: (string | number)[][];
  records: Record<string, string | number>[];
  columns: ColumnMeta[];
  rowCountEstimate?: number | null;
  nextOffset?: number | null;
  /** Set when the page was read by key (or says why not): how to ask for the page after it. */
  paging?: PagingInfo;
}

export interface DatabaseDatasetBinding {
  sourceKind: "databaseQuery";
  connectionId: string;
  serverDatasetId: string;
  tableRef: TableRef;
  queryBacked: true;
  rowCountEstimate?: number | null;
  previewLimit: number;
  createdAt: number;
}

export interface AdapterPreviewOptions {
  limit?: number;
  offset?: number;
  /** Read in key order, resuming after a key, instead of by offset. */
  keyset?: KeysetRequest;
  /** Only rows whose growing column (a timestamp, a date, a number) is at least `since`. */
  incremental?: IncrementalRequest;
}

export interface AdapterContext {
  connection: LoadedDatabaseConnection;
}

export interface AggregateSpec {
  groupBy: string;
  measures: { field: string; agg: "sum" | "avg" | "count" | "min" | "max" }[];
}

export interface AggregateRowResult {
  rows: Record<string, string | number>[];
  totalGroups: number;
}

export interface DatabaseAdapter {
  engine: DatabaseEngine;
  test(ctx: AdapterContext): Promise<{ ok: true; message: string }>;
  listSchemas(ctx: AdapterContext): Promise<SchemaSnapshot>;
  describeTable(ctx: AdapterContext, table: TableRef): Promise<TableMeta>;
  preview(
    ctx: AdapterContext,
    table: TableRef,
    options?: AdapterPreviewOptions,
  ): Promise<DatabaseRowsResult>;
  queryBatch(
    ctx: AdapterContext,
    table: TableRef,
    options?: AdapterPreviewOptions,
  ): Promise<DatabaseRowsResult>;
  aggregate(
    ctx: { connection: LoadedDatabaseConnection },
    tableRef: TableRef,
    spec: AggregateSpec,
  ): Promise<AggregateRowResult>;

  estimatedCount(
    ctx: { connection: LoadedDatabaseConnection },
    tableRef: TableRef,
  ): Promise<number>;
}
