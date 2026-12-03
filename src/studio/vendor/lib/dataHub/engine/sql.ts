// Heavy-import-free. Every identifier/literal that ends up in a SQL string built by this app
// (duckdbReader implementations, folded transform SQL in chunk 9, etc.) must go through here —
// this is the injection surface, so it's deliberately tiny and gets unit-tested directly rather
// than trusted by inspection.

/** Double-quoted DuckDB identifier (table/column names, registered file names used as a table
 *  function argument's *identifier* position — not its string-literal position). */
export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Single-quoted DuckDB string literal (file paths, string constants). */
export function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
