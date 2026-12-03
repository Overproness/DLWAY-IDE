// Heavy-import-free — takes an already-instantiated EngineHandle rather than importing duckdb.ts
// itself, so this stays safe to import from anywhere.

import { quoteLiteral } from "./sql";
import type { EngineHandle } from "./types";

/** copyFileToBuffer() materializes the whole output file — above this, converting in-browser
 *  risks exhausting available memory. Callers should fall back to the existing row-index cursor
 *  path and surface "Convert to Parquet to enable sort/filter" instead of attempting it. */
export const PARQUET_CONVERT_MAX_SOURCE_BYTES = 512 * 1024 * 1024;

export interface ConvertToParquetOptions {
  /** Name the source file was registered under via engine.registerFile(). */
  registeredFileName: string;
  /** The source format's FormatDescriptor.duckdbReader. */
  duckdbReader: (registeredFileName: string) => string;
  /** The original source file's byte size, for the guardrail check below. */
  sourceBytes: number;
}

export type ConvertToParquetResult =
  | { ok: true; bytes: Uint8Array; rowCount: number }
  | { ok: false; reason: "too-large"; maxBytes: number };

/** Converts a registered SQL-native source (CSV/TSV/PSV/JSON/JSONL/Parquet) to a standalone
 *  Parquet buffer via `COPY (SELECT * FROM <reader>) TO ... (FORMAT PARQUET)`. Out-of-core on the
 *  DuckDB side — the guardrail here is specifically about copyFileToBuffer's own materialization
 *  of the *output*, not the conversion itself. */
export async function convertToParquet(
  engine: EngineHandle,
  options: ConvertToParquetOptions,
): Promise<ConvertToParquetResult> {
  if (options.sourceBytes > PARQUET_CONVERT_MAX_SOURCE_BYTES) {
    return { ok: false, reason: "too-large", maxBytes: PARQUET_CONVERT_MAX_SOURCE_BYTES };
  }

  const outName = `convert-${crypto.randomUUID()}.parquet`;
  const sourceSql = options.duckdbReader(options.registeredFileName);
  try {
    const countResult = await engine.query(`SELECT count(*) AS n FROM ${sourceSql}`);
    const rowCount = Number(countResult.rows[0]?.[0] ?? 0);

    await engine.query(
      `COPY (SELECT * FROM ${sourceSql}) TO ${quoteLiteral(outName)} (FORMAT PARQUET, COMPRESSION ZSTD)`,
    );
    const bytes = await engine.readFile(outName);
    return { ok: true, bytes, rowCount };
  } finally {
    await engine.dropFile(outName).catch(() => {});
  }
}

/** Same COPY-to-Parquet mechanics as convertToParquet, but for an already-complete SELECT
 *  statement (e.g. compileSteps()'s folded pipeline SQL) rather than a bare duckdbReader() table
 *  reference — the two aren't interchangeable inputs: a bare table function is valid directly in
 *  FROM but not re-wrapped in parens, while a full SELECT is the opposite (see compileSteps'
 *  own comment on this). No size guardrail here — the whole point of the folded-SQL path is
 *  being out-of-core regardless of row count; callers executing the JS fallback instead are the
 *  ones that need a row-count guardrail (see applyRecipe's TRANSFORM_JS_MAX_ROWS). */
export async function copySelectToParquet(
  engine: EngineHandle,
  selectSql: string,
): Promise<{ bytes: Uint8Array; rowCount: number }> {
  const outName = `apply-${crypto.randomUUID()}.parquet`;
  try {
    const countResult = await engine.query(`SELECT count(*) AS n FROM (${selectSql}) __apply_count`);
    const rowCount = Number(countResult.rows[0]?.[0] ?? 0);
    await engine.query(`COPY (${selectSql}) TO ${quoteLiteral(outName)} (FORMAT PARQUET, COMPRESSION ZSTD)`);
    const bytes = await engine.readFile(outName);
    return { bytes, rowCount };
  } finally {
    await engine.dropFile(outName).catch(() => {});
  }
}
