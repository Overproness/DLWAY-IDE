// Shared engine presentation metadata for the Database panel's 15b cards / catalog.

import type { DatabaseEngine } from "@/lib/database/types";

export interface EngineMeta {
  label: string;
  /** 2–3 char mono badge. */
  short: string;
  /** Tailwind classes for the badge chip. */
  badgeClass: string;
  /** One-line catalog description. */
  desc: string;
}

export const ENGINE_META: Record<DatabaseEngine, EngineMeta> = {
  postgres: { label: "PostgreSQL", short: "PG", badgeClass: "bg-sky-500/15 text-sky-600 dark:text-sky-400", desc: "Relational · SQL" },
  redshift: { label: "Amazon Redshift", short: "RS", badgeClass: "bg-red-500/15 text-red-600 dark:text-red-400", desc: "Warehouse · Postgres-compatible" },
  mysql: { label: "MySQL", short: "MY", badgeClass: "bg-orange-500/15 text-orange-600 dark:text-orange-400", desc: "Relational · SQL" },
  mongodb: { label: "MongoDB", short: "MG", badgeClass: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400", desc: "Document store" },
  snowflake: { label: "Snowflake", short: "SF", badgeClass: "bg-cyan-500/15 text-cyan-600 dark:text-cyan-400", desc: "Cloud warehouse" },
  bigquery: { label: "Google BigQuery", short: "BQ", badgeClass: "bg-blue-500/15 text-blue-600 dark:text-blue-400", desc: "Cloud warehouse" },
  mssql: { label: "SQL Server", short: "MS", badgeClass: "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400", desc: "Relational · SQL" },
  http: { label: "REST / GraphQL API", short: "API", badgeClass: "bg-violet-500/15 text-violet-600 dark:text-violet-400", desc: "HTTP endpoint · JSON records" },
  vector: { label: "Vector DB", short: "VEC", badgeClass: "bg-fuchsia-500/15 text-fuchsia-600 dark:text-fuchsia-400", desc: "Pinecone · Qdrant · Chroma" },
  sqlite: { label: "SQLite file", short: "SQL", badgeClass: "bg-teal-500/15 text-teal-600 dark:text-teal-400", desc: "A database file on this computer" },
};

/** DLWAY Desktop sets this when it builds the Studio: it can open files on the computer, which the web cannot. */
const IN_DESKTOP = process.env.NEXT_PUBLIC_DLWAY_DESKTOP === "1";

/** The engines DLWAY Desktop connects to itself (its own connector); the others need the website's server. */
export const DESKTOP_ENGINES: readonly DatabaseEngine[] = ["postgres", "mysql", "redshift", "sqlite"];

/** What the desktop catalog says of an engine it cannot connect to. */
export const WEBSITE_ONLY = "On the website for now";

/** Whether this build connects to the engine. */
export function engineAvailable(engine: DatabaseEngine, desktop: boolean = IN_DESKTOP): boolean {
  return !desktop || DESKTOP_ENGINES.includes(engine);
}

const WEBSITE_ORDER: DatabaseEngine[] = ["postgres", "mysql", "mongodb", "redshift", "snowflake", "bigquery", "mssql", "http", "vector"];

/** The catalog's order: on the desktop the engines it connects to first, then the website's others (greyed out). */
export function catalogOrder(desktop: boolean): DatabaseEngine[] {
  if (!desktop) return WEBSITE_ORDER;
  return [...WEBSITE_ORDER.filter((e) => DESKTOP_ENGINES.includes(e)), "sqlite", ...WEBSITE_ORDER.filter((e) => !DESKTOP_ENGINES.includes(e))];
}

export const ENGINE_ORDER: DatabaseEngine[] = catalogOrder(IN_DESKTOP);

export function engineMeta(engine: DatabaseEngine): EngineMeta {
  return ENGINE_META[engine] ?? { label: engine, short: engine.slice(0, 2).toUpperCase(), badgeClass: "bg-muted text-muted-foreground", desc: engine };
}
