// Reading a table a page at a time without losing or repeating rows. Paging with `limit/offset` over an unordered table is only right while nothing
// writes to it: a row inserted or deleted ahead of the cursor shifts every later page by one. Paging BY KEY (`where key > last order by key`) doesn't
// have that problem — a page starts exactly after the last row of the one before, wherever other rows come and go — and `upTo` (the highest key
// there was when the reading began) keeps rows added meanwhile from being half-read. This builds those queries for the SQL dialects the proxy
// speaks. Pure: it makes text and parameters; the adapters run them.

export type PagingDialect = "postgres" | "mysql" | "mssql";

/** One value of a key or watermark column as it travels to the browser and back: numbers stay numbers, everything else is text the database parses. */
export type PagingValue = string | number;

export interface KeysetRequest {
  /** The columns that identify a row and sort it. Omitted: the table's primary key. */
  columns?: string[];
  /** Resume after the row with these key values (the last row of the previous page). */
  after?: PagingValue[];
  /** Read no further than this key — the highest there was when the reading began. */
  upTo?: PagingValue[];
}

export interface IncrementalRequest {
  /** A timestamp, date or number column that only grows. */
  column: string;
  /** Read rows whose column is at least this (the caller has already taken off its overlap window). Omitted: everything. */
  since?: PagingValue;
}

/** How a page was read: "key" is paged by key (no row lost or repeated by writes elsewhere), "offset" is the old limit/offset. */
export interface PagingInfo {
  consistency: "key" | "offset";
  keyColumns?: string[];
  /** The key of this page's last row, to ask for the page after it; null when this was the last. */
  nextAfter?: PagingValue[] | null;
  /** The highest key at the start of the reading; send it back with every later page. */
  upTo?: PagingValue[] | null;
}

export interface BuiltQuery {
  sql: string;
  params: PagingValue[];
}

const quoteDouble = (name: string) => `"${name.replaceAll('"', '""')}"`;
const quoteTick = (name: string) => `\`${name.replaceAll("`", "``")}\``;

/** Identifier quoting and placeholders of each dialect. SQL Server's named parameters are p1, p2, … — bind them with `request.input("p1", value)`. */
const DIALECTS: Record<PagingDialect, { quote: (name: string) => string; placeholder: (n: number) => string }> = {
  postgres: { quote: quoteDouble, placeholder: (n) => `$${n}` },
  mysql: { quote: quoteTick, placeholder: () => "?" },
  mssql: { quote: quoteDouble, placeholder: (n) => `@p${n}` },
};

/** Collects parameters as the text that uses them is built, so each placeholder lines up with its value in every dialect. */
class Params {
  readonly values: PagingValue[] = [];
  constructor(private readonly dialect: PagingDialect) {}
  add(value: PagingValue): string {
    this.values.push(value);
    return DIALECTS[this.dialect].placeholder(this.values.length);
  }
}

/** `(k1, k2) > (v1, v2)` (or `<=`) written out so it works in every dialect: k1 > v1 or (k1 = v1 and (k2 > v2)). Row-value comparison isn't everywhere. */
function lexicographic(dialect: PagingDialect, params: Params, columns: string[], values: PagingValue[], last: ">" | "<="): string {
  const { quote } = DIALECTS[dialect];
  const strict = last === ">" ? ">" : "<";
  const build = (i: number): string => {
    const column = quote(columns[i]);
    if (i === columns.length - 1) return `${column} ${last} ${params.add(values[i])}`;
    return `(${column} ${strict} ${params.add(values[i])} or (${column} = ${params.add(values[i])} and ${build(i + 1)}))`;
  };
  return build(0);
}

export function checkKeyValues(columns: string[], values: PagingValue[] | undefined, what: string): void {
  if (values && values.length !== columns.length) throw new Error(`The ${what} key has ${values.length} value(s) but the key has ${columns.length} column(s).`);
}

function whereClause(
  dialect: PagingDialect,
  params: Params,
  input: { keyColumns: string[]; after?: PagingValue[]; upTo?: PagingValue[]; incremental?: { column: string; since?: PagingValue } },
): string {
  const { quote } = DIALECTS[dialect];
  const parts: string[] = [];
  if (input.incremental?.since !== undefined) parts.push(`${quote(input.incremental.column)} >= ${params.add(input.incremental.since)}`);
  if (input.after) parts.push(lexicographic(dialect, params, input.keyColumns, input.after, ">"));
  if (input.upTo) parts.push(lexicographic(dialect, params, input.keyColumns, input.upTo, "<="));
  return parts.length > 0 ? ` where ${parts.join(" and ")}` : "";
}

/** One page, in key order. `table` is the already-quoted table name. */
export function buildKeysetPage(input: {
  dialect: PagingDialect;
  table: string;
  keyColumns: string[];
  limit: number;
  after?: PagingValue[];
  upTo?: PagingValue[];
  incremental?: { column: string; since?: PagingValue };
}): BuiltQuery {
  const { dialect, table, keyColumns, limit } = input;
  if (keyColumns.length === 0) throw new Error("A key needs at least one column.");
  checkKeyValues(keyColumns, input.after, "resume");
  checkKeyValues(keyColumns, input.upTo, "upper-bound");
  const { quote } = DIALECTS[dialect];
  const params = new Params(dialect);
  const where = whereClause(dialect, params, input);
  const order = keyColumns.map(quote).join(", ");
  // The limit is a number the proxy clamped itself, so it is written in rather than bound (SQL Server's `top` and MySQL's `limit` take it either way).
  const bounded = Math.max(1, Math.floor(limit));
  const sql = dialect === "mssql" ? `select top (${bounded}) * from ${table}${where} order by ${order}` : `select * from ${table}${where} order by ${order} limit ${bounded}`;
  return { sql, params: params.values };
}

/** The highest key of the rows the reading will cover (those matching the incremental filter), to bound every page by. */
export function buildUpperBoundQuery(input: { dialect: PagingDialect; table: string; keyColumns: string[]; incremental?: { column: string; since?: PagingValue } }): BuiltQuery {
  const { dialect, table, keyColumns } = input;
  if (keyColumns.length === 0) throw new Error("A key needs at least one column.");
  const { quote } = DIALECTS[dialect];
  const params = new Params(dialect);
  const where = whereClause(dialect, params, { keyColumns, incremental: input.incremental });
  const columns = keyColumns.map(quote).join(", ");
  const order = keyColumns.map((c) => `${quote(c)} desc`).join(", ");
  const sql = dialect === "mssql" ? `select top (1) ${columns} from ${table}${where} order by ${order}` : `select ${columns} from ${table}${where} order by ${order} limit 1`;
  return { sql, params: params.values };
}

/** A key column's value as it travels: a number stays a number, a date becomes its ISO text, anything else is text. Null when it can't be a key (empty, binary). */
export function pagingValueOf(value: unknown): PagingValue | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === "boolean") return null;
  return null;
}

/** The key of one row, from its raw column values — or null when any part of it can't be sent back (the page then falls back to offset). */
export function keyOfRow(row: Record<string, unknown>, keyColumns: string[]): PagingValue[] | null {
  const key: PagingValue[] = [];
  for (const column of keyColumns) {
    const value = pagingValueOf(row[column]);
    if (value === null) return null;
    key.push(value);
  }
  return key;
}

/** Key columns the table really has (in the case it spells them), or the first that it doesn't. */
export function resolveKeyColumns(requested: string[] | undefined, primaryKey: string[] | undefined, tableColumns: string[] | undefined): { ok: true; columns: string[] } | { ok: false; message: string } | null {
  const wanted = requested && requested.length > 0 ? requested : primaryKey;
  if (!wanted || wanted.length === 0) return null;
  if (tableColumns && tableColumns.length > 0) {
    const have = new Map(tableColumns.map((c) => [c.toLowerCase(), c]));
    const spelled: string[] = [];
    for (const column of wanted) {
      const found = have.get(column.toLowerCase());
      if (!found) return { ok: false, message: `The table has no column “${column}” to read it in order by.` };
      spelled.push(found);
    }
    return { ok: true, columns: spelled };
  }
  return { ok: true, columns: wanted };
}
