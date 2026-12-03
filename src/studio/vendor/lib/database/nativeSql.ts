// Native SQL on a database connection: the person writes a query in the database's own SQL, with named parameters (`:region`) and, if they need it, statements that set up the session first (a time zone, a schema search path),
// and gets the rows back as a table. Everything here is the part that decides what may be sent: the text is read once with comments and quoted text set aside, so a word inside a string or a comment is never mistaken for a
// command; only a single read statement is accepted (SELECT, WITH, VALUES, SHOW, DESCRIBE, EXPLAIN without ANALYZE); anything that writes, locks, runs a program, reads a server file or sleeps is refused with a sentence; and the session
// statements are limited to settings. The statement is then run in a read-only transaction where the database has one, with a statement time limit and a row cap (lib/database/adapters/native.ts).
export type NativeEngine = "postgres" | "redshift" | "mysql" | "mssql" | "snowflake" | "bigquery";
export const NATIVE_ENGINES: readonly NativeEngine[] = ["postgres", "redshift", "mysql", "mssql", "snowflake", "bigquery"];
export const isNativeEngine = (engine: string): engine is NativeEngine => (NATIVE_ENGINES as readonly string[]).includes(engine);

export const DEFAULT_NATIVE_ROWS = 1000;
export const MAX_NATIVE_ROWS = 50_000;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_TIMEOUT_MS = 120_000;
export const MAX_SQL_CHARS = 100_000;
export const MAX_INIT_STATEMENTS = 5;

export class NativeSqlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NativeSqlError";
  }
}

export type NativeValue = string | number | boolean | null;

export interface NativeRequest {
  sql: string;
  params?: Record<string, NativeValue>;
  /** Statements run first in the same session: settings only. */
  initSql?: string[];
  limit?: number;
  timeoutMs?: number;
}

export const clampNativeLimit = (limit: number | undefined): number => Math.max(1, Math.min(MAX_NATIVE_ROWS, Math.floor(Number(limit) || DEFAULT_NATIVE_ROWS)));
export const clampTimeout = (ms: number | undefined): number => Math.max(1000, Math.min(MAX_TIMEOUT_MS, Math.floor(Number(ms) || DEFAULT_TIMEOUT_MS)));

/** The SQL with comments and the inside of quoted text and quoted names blanked out (the same length, so a position in one is a position in the other). */
export function maskSql(sql: string, engine: NativeEngine): string {
  const out = sql.split("");
  const n = sql.length;
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to && k < n; k++) if (out[k] !== "\n") out[k] = " ";
  };
  const backslash = engine === "mysql" || engine === "bigquery" || engine === "snowflake";
  const dollar = engine === "postgres" || engine === "redshift";
  const hashComment = engine === "mysql";
  const nested = dollar;
  let i = 0;
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      let j = i;
      while (j < n && sql[j] !== "\n") j++;
      blank(i, j);
      i = j;
    } else if (hashComment && c === "#") {
      let j = i;
      while (j < n && sql[j] !== "\n") j++;
      blank(i, j);
      i = j;
    } else if (c === "/" && next === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (nested && sql[j] === "/" && sql[j + 1] === "*") {
          depth++;
          j += 2;
        } else if (sql[j] === "*" && sql[j + 1] === "/") {
          depth--;
          j += 2;
        } else j++;
      }
      blank(i, j);
      i = j;
    } else if (c === "'" || c === '"' || c === "`" || (engine === "mssql" && c === "[")) {
      const close = c === "[" ? "]" : c;
      let j = i + 1;
      for (; j < n; j++) {
        if (backslash && sql[j] === "\\" && c !== "`") {
          j++;
          continue;
        }
        if (sql[j] === close) {
          if (sql[j + 1] === close && c !== "[") {
            j++;
            continue;
          }
          break;
        }
      }
      blank(i + 1, j);
      i = j + 1;
    } else if (dollar && c === "$") {
      const tag = /^\$([A-Za-z_][\w]*)?\$/.exec(sql.slice(i));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        const stop = end < 0 ? n : end;
        blank(i + tag[0].length, stop);
        i = end < 0 ? n : end + tag[0].length;
      } else i++;
    } else i++;
  }
  return out.join("");
}

const FORBIDDEN_WORDS = [
  "INSERT", "UPDATE", "DELETE", "MERGE", "UPSERT", "DROP", "ALTER", "CREATE", "TRUNCATE", "GRANT", "REVOKE", "CALL", "EXEC", "EXECUTE", "COPY", "LOAD", "ATTACH", "DETACH", "VACUUM", "REINDEX", "CLUSTER", "LOCK", "NOTIFY", "LISTEN", "UNLISTEN",
  "DO", "INTO", "OUTFILE", "DUMPFILE", "SET", "BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT", "PREPARE", "DEALLOCATE", "DISCARD", "RESET", "REFRESH", "COMMENT", "ANALYZE", "ANALYSE", "OPTIMIZE", "REPAIR", "RENAME", "USE", "HANDLER", "PRAGMA",
  "WAITFOR", "SHUTDOWN", "KILL", "BACKUP", "RESTORE", "DBCC", "OPENROWSET", "OPENQUERY", "OPENDATASOURCE", "BULK",
];
const FORBIDDEN_WORD_RE = new RegExp(`\\b(${FORBIDDEN_WORDS.join("|")})\\b`, "i");
const FORBIDDEN_CALL_RE =
  /\b(pg_sleep\w*|pg_read_file|pg_read_binary_file|pg_ls_dir|pg_stat_file|lo_import|lo_export|lo_unlink|dblink\w*|set_config|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_advisory\w*|load_file|sleep|benchmark|get_lock|release_lock|xp_\w+|sp_\w+|fn_\w+)\s*\(|\bSYSTEM\$\w+/i;
const READ_STARTS = new Set(["SELECT", "WITH", "VALUES", "TABLE", "SHOW", "DESCRIBE", "DESC", "EXPLAIN"]);

/** The one statement a query is, trimmed of its trailing semicolon; throws a sentence when it is anything but a read. */
export function assertReadOnly(sql: string, engine: NativeEngine): string {
  if (sql.length > MAX_SQL_CHARS) throw new NativeSqlError(`A query can be at most ${MAX_SQL_CHARS.toLocaleString()} characters.`);
  const masked = maskSql(sql, engine);
  // statements are split at semicolons outside quotes and comments
  const filled: { masked: string; original: string }[] = [];
  for (let start = 0, k = 0; k <= masked.length; k++) {
    if (k < masked.length && masked[k] !== ";") continue;
    if (masked.slice(start, k).trim() !== "") filled.push({ masked: masked.slice(start, k), original: sql.slice(start, k) });
    start = k + 1;
  }
  if (filled.length === 0) throw new NativeSqlError("Write a query to run.");
  if (filled.length > 1) throw new NativeSqlError("Only one statement can be run at a time. Remove the extra statements after the semicolon.");
  const single = filled[0];
  const first = (/^\s*\(*\s*([A-Za-z]+)/.exec(single.masked)?.[1] ?? "").toUpperCase();
  if (!READ_STARTS.has(first)) throw new NativeSqlError(`Only queries that read can be run here (SELECT, WITH, VALUES, SHOW, DESCRIBE or EXPLAIN); this one starts with ${first || "something else"}.`);
  const word = FORBIDDEN_WORD_RE.exec(single.masked);
  if (word) throw new NativeSqlError(`“${word[1].toUpperCase()}” is not allowed: only queries that read can be run, and nothing that writes, locks or changes settings. (If ${word[1]} is the name of a column, put it in quotes.)`);
  const call = FORBIDDEN_CALL_RE.exec(single.masked);
  if (call) throw new NativeSqlError(`The function ${call[0].replace(/\s*\($/, "")} is not allowed: it can reach outside the database or hold it up.`);
  if (first === "EXPLAIN" && /\bANALY[SZ]E\b/i.test(single.masked)) throw new NativeSqlError("EXPLAIN ANALYZE runs the statement; use EXPLAIN alone to see the plan.");
  return single.original.trim();
}

const SESSION_PATTERNS: Partial<Record<NativeEngine, RegExp[]>> = {
  postgres: [/^SET\s+(SESSION\s+|LOCAL\s+)?TIME\s+ZONE\s+\S.*$/i, /^SET\s+(SESSION\s+|LOCAL\s+)?(?!SESSION\s+AUTHORIZATION)[A-Za-z_][\w.]*\s*(=|TO)\s*\S.*$/i, /^SET\s+ROLE\s+\S.*$/i],
  redshift: [/^SET\s+(SESSION\s+|LOCAL\s+)?TIME\s+ZONE\s+\S.*$/i, /^SET\s+(SESSION\s+|LOCAL\s+)?[A-Za-z_][\w.]*\s*(=|TO)\s*\S.*$/i],
  mysql: [/^SET\s+(SESSION\s+)?(?!GLOBAL|PERSIST)(@{1,2}[\w.]+|[A-Za-z_][\w.]*)\s*=\s*\S.*$/i, /^USE\s+[\w`]+$/i],
};

/** A statement that sets up the session, checked against what the engine allows: settings only. Throws a sentence otherwise. */
export function assertSessionStatement(statement: string, engine: NativeEngine): string {
  const patterns = SESSION_PATTERNS[engine];
  if (!patterns) throw new NativeSqlError(`Session statements are not available for ${engine} connections: put the settings in the query itself.`);
  const masked = maskSql(statement, engine);
  if (masked.includes(";")) throw new NativeSqlError("Each session statement is a single statement: remove the semicolon.");
  const trimmed = statement.trim();
  if (trimmed === "") throw new NativeSqlError("A session statement is empty.");
  if (/@@(global|persist)\b|\bGLOBAL\b|\bPERSIST/i.test(masked)) throw new NativeSqlError("Settings for the whole server cannot be changed here, only for this session.");
  if (!patterns.some((p) => p.test(masked.trim()))) {
    throw new NativeSqlError(`“${trimmed.split(/\s+/).slice(0, 3).join(" ")}…” is not a session setting that can be used here. Allowed: ${engine === "mysql" ? "SET [SESSION] name = value, USE database" : "SET [SESSION] name = value, SET TIME ZONE …, SET ROLE …"}.`);
  }
  return trimmed;
}

export interface BoundQuery {
  /** The SQL in the engine's own parameter style. */
  text: string;
  /** For engines with positional parameters, in order of use. */
  positional: NativeValue[];
  /** For engines with named parameters (SQL Server, BigQuery). */
  named: Record<string, NativeValue>;
  /** The names used, in order of first use. */
  names: string[];
}

/** `:name` parameters (never `::` casts, never inside quotes or comments) in the engine's own style: $1, ?, @name. Throws a sentence for a name with no value. */
export function bindNamedParameters(sql: string, params: Record<string, NativeValue> | undefined, engine: NativeEngine): BoundQuery {
  const masked = maskSql(sql, engine);
  const given = params ?? {};
  const names: string[] = [];
  const positional: NativeValue[] = [];
  const named: Record<string, NativeValue> = {};
  let text = "";
  let last = 0;
  const re = /(?<!:):([A-Za-z_]\w*)/g;
  for (let m = re.exec(masked); m; m = re.exec(masked)) {
    const name = m[1];
    if (!(name in given)) throw new NativeSqlError(`Give a value for :${name}.`);
    const value = given[name];
    if (value !== null && typeof value === "object") throw new NativeSqlError(`The value for :${name} has to be a text, a number, true/false or empty.`);
    if (!names.includes(name)) names.push(name);
    text += sql.slice(last, m.index);
    last = m.index + m[0].length;
    if (engine === "postgres" || engine === "redshift") text += `$${names.indexOf(name) + 1}`;
    else if (engine === "mssql" || engine === "bigquery") {
      text += `@${name}`;
      named[name] = value;
    } else {
      text += "?";
      positional.push(value);
    }
  }
  text += sql.slice(last);
  if (engine === "postgres" || engine === "redshift") for (const name of names) positional.push(given[name]);
  return { text, positional, named, names };
}

/** The parameters a query uses, for asking the person for values. */
export function parameterNames(sql: string, engine: NativeEngine = "postgres"): string[] {
  const masked = maskSql(sql, engine);
  return [...new Set([...masked.matchAll(/(?<!:):([A-Za-z_]\w*)/g)].map((m) => m[1]))];
}

const WRAPPABLE = new Set(["SELECT", "WITH", "VALUES", "TABLE"]);
/** The query with a limit on the rows it can return (one more than asked, to tell the person there were more). Statements that cannot sit in a subquery (SHOW, EXPLAIN) are returned as they are. */
export function limitedSql(text: string, engine: NativeEngine, limit: number): { sql: string; wrapped: boolean } {
  const first = (/^\s*\(*\s*([A-Za-z]+)/.exec(maskSql(text, engine))?.[1] ?? "").toUpperCase();
  if (!WRAPPABLE.has(first) || engine === "mssql") return { sql: text, wrapped: false };
  return { sql: `SELECT * FROM (${text.replace(/;+\s*$/, "")}) AS dlway_query LIMIT ${limit + 1}`, wrapped: true };
}

/** `SET x = 1` as `SET LOCAL x = 1` for Postgres, so the setting ends with the transaction instead of staying on a pooled connection. */
export function localizedSet(statement: string, engine: NativeEngine): string {
  if ((engine !== "postgres" && engine !== "redshift") || /^SET\s+LOCAL\b/i.test(statement)) return statement;
  return statement.replace(/^SET\s+(SESSION\s+)?/i, "SET LOCAL ");
}
