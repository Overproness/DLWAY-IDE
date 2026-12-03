// What a "Run SQL" step accepts as its query. The query runs in DLWAY's in-browser DuckDB over the datasets connected to the step, which it sees as the
// tables `data`, `other` and `third`. It must be ONE read-only query: this isn't a place to create, change or delete anything, to load extensions, or
// to reach files and addresses the pipeline didn't hand it. The words are checked outside quotes and comments, so a column called "update" or a
// string that says "drop" is fine. Pure: text in, a reason out.

/** The tables a query can read, one per input port of the step, in order. The first is required. */
export const SQL_TABLES = ["data", "other", "third"] as const;
export type SqlTable = (typeof SQL_TABLES)[number];

export const MAX_SQL_CHARS = 20_000;
/** A query that returns more rows than this is refused, not clipped (a partial table would look complete). The result goes to Parquet inside the engine and never
 *  becomes JavaScript rows, so these are far past the limits of the steps that hold a table in memory; what bounds them is the browser's memory for the engine and for the
 *  Parquet file read back out of it, which has not been stress-tested in a real browser. */
export const DEFAULT_SQL_ROWS = 1_000_000;
export const MAX_SQL_ROWS = 10_000_000;

/** The query with its comments removed and every quoted string or identifier emptied, so only SQL's own words are left to look at. */
export function sqlWithoutQuotes(sql: string): string {
  let out = "";
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      while (i + 1 < sql.length && sql[i + 1] !== "\n") i++; // stops on the comment's last character; the line break after it is kept
      out += " ";
    } else if (c === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 1;
      out += " ";
    } else if (c === "'" || c === '"' || c === "`") {
      // A quote opens a string or identifier that runs to the matching quote; a doubled quote inside it is a literal one.
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === c && sql[j + 1] === c) j += 2;
        else if (sql[j] === c) break;
        else j++;
      }
      out += `${c}${c}`;
      i = j;
    } else {
      out += c;
    }
  }
  return out;
}

const BLOCKED_WORDS = [
  "attach", "detach", "install", "load", "force", "copy", "export", "import", "pragma", "create", "drop", "alter", "insert", "update", "delete", "truncate", "call",
  "set", "reset", "checkpoint", "vacuum", "use", "begin", "commit", "rollback", "grant", "revoke", "merge", "replace", "comment", "prepare", "execute", "deallocate",
];
const BLOCKED_PATTERN = new RegExp(`\\b(${BLOCKED_WORDS.join("|")})\\b`, "i");
// Functions that read files or addresses, or the engine's own catalogue — nothing the pipeline didn't connect to this step.
const BLOCKED_FUNCTIONS = /\b(read_\w+|glob|sniff_csv|parquet_\w+|csv_scan|json_scan|duckdb_\w+|pragma_\w+|query_table|query)\s*\(/i;

/** Why this can't be the step's query, or null when it can. */
export function sqlProblem(sql: string): string | null {
  const text = sql.trim();
  if (text === "") return "Write the query to run.";
  if (text.length > MAX_SQL_CHARS) return `A query is limited to ${MAX_SQL_CHARS.toLocaleString()} characters.`;
  const bare = sqlWithoutQuotes(text).trim().replace(/;+\s*$/, "");
  if (bare.includes(";")) return "Only one query can run at a time, remove the semicolon in the middle.";
  if (!/^(select|with|from|values|table)\b/i.test(bare)) return "The query has to read: start it with SELECT or WITH.";
  const blocked = BLOCKED_PATTERN.exec(bare)?.[1];
  if (blocked) return `“${blocked.toUpperCase()}” isn't allowed here. This step only reads the datasets connected to it.`;
  const fn = BLOCKED_FUNCTIONS.exec(bare)?.[1];
  if (fn) return `${fn}() isn't allowed here, a query reads only the tables ${SQL_TABLES.join(", ")} (the datasets connected to the step).`;
  return null;
}
