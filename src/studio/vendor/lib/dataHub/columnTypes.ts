// The data engine's type of each column of a table the page holds, kept beside its rows (by the rows array itself, so it follows the
// rows wherever they are handed on and goes when they do). A module that has to know whether a column holds numbers can then trust the
// engine's answer instead of reading every cell: on 48,842 rows × 108 columns reading them all froze the Dashboard when it opened.

const kept = new WeakMap<object, readonly string[]>();

/** Records the engine's column types (Arrow type names: Float64, Int64, Utf8, …) of a table's rows, in column order. */
export function noteColumnTypes(rows: object, types: readonly string[]): void {
  kept.set(rows, types);
}

/** The engine's column types of a table's rows, if it was read from the engine. */
export function columnTypesOf(rows: object | undefined | null): readonly string[] | undefined {
  return rows ? kept.get(rows) : undefined;
}

/** An engine type whose every value is a number (or empty): integers, floating point and decimals. */
export function isNumericEngineType(type: string | undefined): boolean {
  return !!type && /^(Float|Int|Uint|Decimal|DOUBLE|FLOAT|REAL|BIGINT|INTEGER|SMALLINT|TINYINT|HUGEINT|UBIGINT|UINTEGER|USMALLINT|UTINYINT|DECIMAL)/i.test(type);
}
