// The new-connection form's state and defaults, shared by DataHub.tsx (which owns the state and the
// save/test/import handlers) and ConnectionsScreen.tsx (which renders it, design artboard 15b).

import type { DatabaseConnectionPublic, DatabaseEngine, TableRef } from "@/lib/database/types";
import { DEFAULT_PRIVACY, type PrivacyLevel } from "@/lib/governance/privacy";

export type HttpAuthMode = "none" | "bearer" | "header" | "basic";
export type VectorProvider = "qdrant" | "chroma" | "pinecone";

export interface DatabaseFormState {
  name: string;
  engine: DatabaseEngine;
  host: string;
  port: string;
  database: string;
  schema: string;
  username: string;
  password: string;
  connectionString: string;
  ssl: boolean;
  adminMode: boolean;
  /** Where data read from or written to it may go (lib/governance/privacy.ts). */
  privacy: PrivacyLevel;
  account: string;
  warehouse: string;
  role: string;
  projectId: string;
  dataset: string;
  location: string;
  serviceAccountJson: string;
  privateKey: string;
  // REST API ("http") connector
  baseUrl: string;
  recordsPath: string;
  paginationStrategy: "none" | "offset" | "page";
  pageParam: string;
  limitParam: string;
  authMode: HttpAuthMode;
  headerName: string;
  token: string;
  // Vector DB connector
  vectorProvider: VectorProvider;
  collection: string;
  namespace: string;
}

export const DATABASE_ENGINE_LABEL: Record<DatabaseEngine, string> = {
  postgres: "PostgreSQL",
  mysql: "MySQL",
  mongodb: "MongoDB",
  redshift: "Redshift",
  snowflake: "Snowflake",
  bigquery: "BigQuery",
  mssql: "SQL Server",
  http: "REST API",
  vector: "Vector DB",
  sqlite: "SQLite",
};

export function defaultPort(engine: DatabaseEngine): string {
  if (engine === "postgres" || engine === "redshift") return "5432";
  if (engine === "mysql") return "3306";
  if (engine === "mongodb") return "27017";
  if (engine === "mssql") return "1433";
  return "";
}

export function initialDatabaseForm(engine: DatabaseEngine = "postgres"): DatabaseFormState {
  return {
    name: "",
    engine,
    host: "",
    port: defaultPort(engine),
    database: "",
    schema: engine === "postgres" ? "public" : "",
    username: "",
    password: "",
    connectionString: "",
    ssl: engine === "redshift" || engine === "snowflake" || engine === "bigquery",
    adminMode: false,
    privacy: DEFAULT_PRIVACY,
    account: "",
    warehouse: "",
    role: "",
    projectId: "",
    dataset: "",
    location: "",
    serviceAccountJson: "",
    privateKey: "",
    baseUrl: "",
    recordsPath: "",
    paginationStrategy: "none",
    pageParam: "",
    limitParam: "",
    authMode: "none",
    headerName: "",
    token: "",
    vectorProvider: "qdrant",
    collection: "",
    namespace: "",
  };
}

export function tableDisplayName(ref: TableRef): string {
  return ref.displayName || [ref.database, ref.schema, ref.name].filter(Boolean).join(".");
}

/** "db.internal:5432 · sales_dw", "project.dataset", "https://api.example.com/items". */
export function connectionSummary(connection: DatabaseConnectionPublic): string {
  const cfg = connection.config ?? {};
  if (connection.engine === "http") return cfg.baseUrl || "REST endpoint";
  if (connection.engine === "vector") return cfg.baseUrl || cfg.vectorProvider || "vector store";
  if (connection.engine === "bigquery") return [cfg.projectId, cfg.dataset].filter(Boolean).join(".") || "BigQuery";
  if (connection.engine === "snowflake") return [cfg.account, cfg.warehouse].filter(Boolean).join(" · ") || "Snowflake";
  if (connection.engine === "sqlite") return cfg.database || "no file chosen";
  const hostPort = [cfg.host, cfg.port].filter(Boolean).join(":");
  return [hostPort, cfg.database].filter(Boolean).join(" · ") || "not configured";
}

export function connectionTableCount(connection: DatabaseConnectionPublic): number | null {
  return connection.schemaCache ? connection.schemaCache.schemas.reduce((n, s) => n + s.tables.length, 0) : null;
}
