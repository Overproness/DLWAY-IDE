// A dataset version written the way exportVersion.ts writes it (`data.parquet`: the feature columns as doubles, the target, `__split`), for a table too big for the
// page: one the data engine reads (`engineRead`, more rows than `LEGACY_INLINE_MAX_ROWS`). The rows are never turned into JavaScript objects.
//
//   - The engine does what the browser's generated code does to a cell (`Number(value) || 0` for a feature, `String(value)` for a class) in SQL, and writes the file
//     (`COPY ... TO`); only the file's bytes come to the page, once, because the project is written from bytes (lib/portable/write.ts).
//   - The hold-out split is the page's own (split.ts, one implementation): what the engine gives it is two small columns, the `split` column's part and each row's class as
//     a number, and what it gives back is each row's part as one byte, which the engine reads as a one-column file and joins to the rows by position.
//
// What is not the same as the page's export, and why: the file is written by DuckDB (zstd, its own row groups), so it holds the same rows as the page's file but not
// the same bytes, and its hash changes with the engine's version; a text column among the features stops the export with the column named (the page's export writes
// zeros and the dialog warns), because a whole table cannot be looked through by eye; a date or a list among the features stops it too; and there is a ceiling on the
// size (`ENGINE_EXPORT_MAX_CELLS`), because the bytes pass through the page.

import { quoteIdent, quoteLiteral } from "@/lib/dataHub/engine/sql";
import type { DiskFile, EngineHandle } from "@/lib/dataHub/engine/types";
import { collectOutputHeads } from "@/components/studio/builder/tfCodeGenerator";
import type { BuilderNodeData, SharedDataset } from "@/components/studio/builder/types";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import type { Ir } from "../schema";
import { sha256Blob } from "../sha256Stream";
import { finishVersion, versionFolder, type DatasetRows, type ExportedDataset, type ExportedFile } from "./exportVersion";
import { assignSplitCodes, SPLIT_LABELS, type SplitLabel } from "./split";

/** A table the data engine holds, as the export reads it. */
export interface WholeTable {
  engine: EngineHandle;
  /** What follows `FROM`: the query or file reader that gives the table's rows in their order (`registerDatasetVersionTable` returns one). */
  reader: string;
  /** Puts a file the engine wrote (by the name it knows it by) where the project is written from, while hashing it, without its bytes coming to the page: the desktop's native engine has
   *  Rust copy it into the project's store (lib/dataHub/engine/engineFileSource.ts). `mediaRef` is what the writer looks the file up by. Null when it cannot, and the page reads the file. */
  keep?: (name: string) => Promise<{ sha256: string; size: number; mediaRef: string } | null>;
}

/** Cells (rows x columns written) the export will carry when the file's bytes pass through the page, which holds a few copies of them while it hashes and writes them. A table
 *  whose file is kept by `keep`, or written by the engine to the browser's disk (`engine.diskFile`), is not held to this: the file is then bounded by what a zip carries. */
export const ENGINE_EXPORT_MAX_CELLS = 25_000_000;
/** Rows an export can take at all: the page holds a few bytes for each (the part and the class of every row, to draw the hold-out, and the part written back), about 20 each. */
export const ENGINE_EXPORT_MAX_ROWS = 20_000_000;
/** A classification target with more distinct values than this is an identifier, not a class (the same bound as the pipelines' training step). */
export const MAX_CLASSES = 1000;

const baseType = (type: string) => type.replace(/\(.*$/, "").trim().toUpperCase();
const INTEGERS = new Set(["TINYINT", "SMALLINT", "INTEGER", "BIGINT", "HUGEINT", "UTINYINT", "USMALLINT", "UINTEGER", "UBIGINT", "UHUGEINT"]);
const FLOATS = new Set(["FLOAT", "DOUBLE", "REAL", "DECIMAL"]);

/** `Number(value) || 0`: a number, with a blank, a NaN and text that is not a number read as 0. Null for a type this cannot read (a date, a list, ...). */
export function numberExpression(column: string, type: string): string | null {
  const id = quoteIdent(column);
  const t = baseType(type);
  if (INTEGERS.has(t)) return `COALESCE(CAST(${id} AS DOUBLE), 0.0)`;
  if (FLOATS.has(t)) return `COALESCE(CASE WHEN isnan(CAST(${id} AS DOUBLE)) THEN 0.0 ELSE CAST(${id} AS DOUBLE) END, 0.0)`;
  if (t === "BOOLEAN") return `CASE WHEN ${id} THEN 1.0 ELSE 0.0 END`;
  if (t === "VARCHAR") {
    const value = `TRY_CAST(${id} AS DOUBLE)`;
    return `COALESCE(CASE WHEN isfinite(${value}) THEN ${value} END, 0.0)`;
  }
  return null;
}

/** `String(value)`: the text of a cell as the browser names a class. A null is "null", as it is in the page. Null for a type this cannot name. */
export function textExpression(column: string, type: string): string | null {
  const id = quoteIdent(column);
  const t = baseType(type);
  if (t === "VARCHAR" || t === "BOOLEAN" || INTEGERS.has(t)) return `COALESCE(CAST(${id} AS VARCHAR), 'null')`;
  if (FLOATS.has(t)) {
    // JavaScript prints 1 where SQL prints 1.0.
    const value = `CAST(${id} AS DOUBLE)`;
    return `COALESCE(CASE WHEN isfinite(${value}) AND ${value} = floor(${value}) AND abs(${value}) < 1e15 THEN CAST(CAST(${value} AS BIGINT) AS VARCHAR) ELSE CAST(${value} AS VARCHAR) END, 'null')`;
  }
  return null;
}

async function columnTypes(table: WholeTable): Promise<Map<string, string>> {
  const described = await table.engine.query(`DESCRIBE SELECT * FROM ${table.reader}`);
  return new Map(described.rows.map((row) => [String(row[0]), String(row[1])]));
}

function typeOf(types: Map<string, string>, column: string, table: string): string {
  const type = types.get(column);
  if (!type) throw new Error(`${table} has no column “${column}”.`);
  return type;
}

/** The sorted distinct values of a classification target, as the browser names them (`String(value)`), read by the engine. */
export async function engineClasses(table: WholeTable, column: string, name = "the table"): Promise<string[]> {
  const types = await columnTypes(table);
  const text = textExpression(column, typeOf(types, column, name));
  if (!text) throw new Error(`“${column}” is a ${typeOf(types, column, name)} column, which cannot be a class. Convert it to text or a number in PrepFlow first.`);
  const distinct = await table.engine.query(`SELECT DISTINCT ${text} FROM ${table.reader} LIMIT ${MAX_CLASSES + 1}`);
  const labels = distinct.rows.map((row) => String(row[0])).sort();
  if (labels.length > MAX_CLASSES) throw new Error(`“${column}” has more than ${MAX_CLASSES} distinct values: it looks like an identifier rather than a class.`);
  return labels;
}

/** The classes of every classification target of a design, by column: what `computeLabelValues` reads from the rows of a table the page holds. */
export async function engineLabelValues(table: WholeTable, nodes: BuilderNodeData[], name?: string): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const head of collectOutputHeads(nodes)) if (head.taskType !== "regression") out[head.targetColumn] = await engineClasses(table, head.targetColumn, name);
  return out;
}

/** What stands for a table the page does not hold wherever a dataset is asked for (the export's check, the code generator, the Builder's validation): its name and columns, the
 *  Schema Editor's roles and the classes the engine counted, with no rows. */
export function wholeTableStandIn(input: { name: string; headers: string[]; mlSchema?: DatasetMLSchema; labelValues: Record<string, string[]>; totalRows?: number }): SharedDataset {
  return { name: input.name, headers: input.headers, rows: [], records: [], ...(input.mlSchema ? { mlSchema: input.mlSchema } : {}), labelValues: input.labelValues, ...(input.totalRows !== undefined ? { totalRows: input.totalRows } : {}) };
}

export interface EngineExportInput {
  ir: Ir;
  /** The dataset's name, headers and ids; its rows are not read (`records` is empty). */
  dataset: DatasetRows;
  table: WholeTable;
  slug: string;
  /** The Builder's seed (Training settings), which picks the rows held out for validation. 42 when unset. */
  holdOutSeed?: number;
  /** Called with what the export is doing, for a progress display. */
  onStage?: (label: string) => void;
}

export async function exportDatasetVersionFromEngine(input: EngineExportInput): Promise<ExportedDataset> {
  const { ir, dataset, table, slug } = input;
  const { engine, reader } = table;
  const data = ir.data;
  if (!Array.isArray(data.features)) throw new Error(`${dataset.name} holds pictures, which are exported from the picture files, not from a table in the data engine.`);
  const features = data.features;
  const stage = (label: string) => input.onStage?.(label);

  stage("Reading the table's columns");
  const types = await columnTypes(table);
  const missing = features.filter((name) => !types.has(name));
  if (missing.length > 0) throw new Error(`${dataset.name} has no column ${missing.map((m) => `“${m}”`).join(", ")}, which the model reads.`);
  const featureSql = features.map((name) => {
    const sql = numberExpression(name, typeOf(types, name, dataset.name));
    if (!sql) throw new Error(`“${name}” is a ${typeOf(types, name, dataset.name)} column. A model reads numbers: convert it in PrepFlow (a date to a number of days, a list to its columns) or leave it out.`);
    return sql;
  });
  const regression = data.task === "regression";
  const targetType = typeOf(types, data.target, dataset.name);
  const targetSql = regression ? numberExpression(data.target, targetType) : textExpression(data.target, targetType);
  if (!targetSql) throw new Error(`“${data.target}” is a ${targetType} column, which cannot be the target. Convert it in PrepFlow first.`);

  const total = Number((await engine.query(`SELECT count(*) FROM ${reader}`)).rows[0]?.[0] ?? 0);
  if (total === 0) throw new Error(`${dataset.name} has no rows, so there is nothing to export.`);
  const cells = total * (features.length + 2);
  const tooWide = () =>
    new Error(
      `${dataset.name} has ${total.toLocaleString("en-US")} rows of ${features.length + 2} columns: ${cells.toLocaleString("en-US")} values, more than the ${ENGINE_EXPORT_MAX_CELLS.toLocaleString("en-US")} a project file can carry through the page. ` +
        `Keep fewer rows or columns (a filter or a sample in PrepFlow), or train it in a pipeline, which reads the table a page at a time.`,
    );
  if (total > ENGINE_EXPORT_MAX_ROWS) {
    throw new Error(`${dataset.name} has ${total.toLocaleString("en-US")} rows, more than the ${ENGINE_EXPORT_MAX_ROWS.toLocaleString("en-US")} a project can be written from (the page decides which rows train, one byte each). Keep fewer rows (a filter or a sample in PrepFlow).`);
  }
  // Where the file's bytes cannot go to the project's store without the page, they pass through it, and that is what the ceiling is for. A browser that can give the engine a file on its
  // disk lifts it: the engine writes there, and the bytes are only read as a stream, to hash them and to put them in the zip.
  if (cells > ENGINE_EXPORT_MAX_CELLS && !table.keep && !engine.diskFile) throw tooWide();

  // A text column would be written as zeros. The page's export does that too, behind a warning the dialog shows; for a table nobody can look through, it stops.
  const texty = features.filter((name) => baseType(typeOf(types, name, dataset.name)) === "VARCHAR");
  if (texty.length > 0) {
    const counts = await engine.query(
      `SELECT ${texty.map((name) => `count(*) FILTER (WHERE ${quoteIdent(name)} IS NOT NULL AND trim(${quoteIdent(name)}) <> '' AND NOT isfinite(COALESCE(TRY_CAST(${quoteIdent(name)} AS DOUBLE), 'NaN'::DOUBLE)))`).join(", ")} FROM ${reader}`,
    );
    const at = counts.rows[0]?.findIndex((count) => Number(count) > 0) ?? -1;
    if (at >= 0) {
      const id = quoteIdent(texty[at]);
      const example = (await engine.query(`SELECT ${id} FROM ${reader} WHERE ${id} IS NOT NULL AND trim(${id}) <> '' AND NOT isfinite(COALESCE(TRY_CAST(${id} AS DOUBLE), 'NaN'::DOUBLE)) LIMIT 1`)).rows[0]?.[0];
      throw new Error(`“${texty[at]}” is text (it holds “${String(example)}”), so the model would read it as 0 in every row. Encode it in PrepFlow first, or leave it out of the model's inputs.`);
    }
  }

  // The split: what decides it, as two numbers a row.
  stage("Deciding which rows train, validate and test");
  const hasSplit = types.has("split");
  const classes = data.classes;
  const splitSql = hasSplit ? `CASE CAST("split" AS VARCHAR) WHEN 'train' THEN 0 WHEN 'val' THEN 1 WHEN 'test' THEN 2 ELSE 3 END` : "0";
  const keySql = regression ? "0" : `CAST(COALESCE(list_position([${classes.map(quoteLiteral).join(", ")}], ${textExpression(data.target, targetType)}), 0) - 1 AS INTEGER)`;
  const deciding = await engine.queryArrow(`SELECT ${splitSql}, ${keySql} FROM ${reader}`);
  const [partColumn, keyColumn] = deciding.columns;
  if (deciding.rowCount !== total) throw new Error(`The table gave ${deciding.rowCount.toLocaleString("en-US")} rows to the split and ${total.toLocaleString("en-US")} to the count: it changed while it was being exported. Try again.`);
  const PARTS = ["train", "val", "test", "other"];
  const splitValues: string[] = new Array(total);
  const keys = new Int32Array(total);
  for (let row = 0; row < total; row++) {
    splitValues[row] = PARTS[Number(partColumn.get(row))];
    keys[row] = Number(keyColumn.get(row));
  }
  const codes = assignSplitCodes({ count: total, splitValues: hasSplit ? splitValues : null, keys: regression ? null : keys, image: false, seed: input.holdOutSeed });
  const splits: Record<SplitLabel, number> = { train: 0, validation: 0, test: 0, excluded: 0 };
  for (let row = 0; row < total; row++) splits[SPLIT_LABELS[codes[row]]]++;
  if (splits.train === 0) throw new Error(`No row of ${dataset.name} is marked "train", so there is nothing to train on.`);

  // Written as one byte and one line break a row, and read back by the engine as a column joined to the rows by position.
  const partsName = `export-parts-${crypto.randomUUID()}.csv`;
  const outName = `export-data-${crypto.randomUUID()}.parquet`;
  const lines = new Uint8Array(total * 2);
  for (let row = 0; row < total; row++) {
    lines[row * 2] = 48 + codes[row];
    lines[row * 2 + 1] = 10;
  }
  // Asked for here, after the checks above, so that nothing is left on the disk by an export that stops before it writes.
  let disk: DiskFile | null = null;
  if (cells > ENGINE_EXPORT_MAX_CELLS && !table.keep) {
    disk = (await engine.diskFile?.("parquet")) ?? null;
    if (!disk) throw tooWide();
  }
  let handedOver = false;
  try {
    await engine.registerFile(partsName, new File([lines], partsName));
    stage("Writing the data file in the engine");
    const part = "__dlway_split_code";
    const select = [
      ...features.map((name, i) => `${featureSql[i]} AS ${quoteIdent(name)}`),
      `${targetSql} AS ${quoteIdent(data.target)}`,
      `CASE s.${quoteIdent(part)} WHEN 0 THEN 'train' WHEN 1 THEN 'validation' WHEN 2 THEN 'test' ELSE 'excluded' END AS "__split"`,
    ].join(", ");
    await engine.query(
      `COPY (SELECT ${select} FROM ${reader} AS t POSITIONAL JOIN read_csv(${quoteLiteral(partsName)}, header = false, auto_detect = false, columns = {${quoteLiteral(part)}: 'TINYINT'}) AS s) TO ${quoteLiteral(disk?.sqlName ?? outName)} (FORMAT PARQUET, COMPRESSION ZSTD)`,
    );
    const path = `${versionFolder(slug, dataset.versionNumber)}/data.parquet`;
    if (disk) {
      // The file is on the browser's disk: hashed as a stream, and left there for the zip writer to stream into the archive.
      const handle: DiskFile = disk;
      const blob = await handle.blob();
      let shown = -1;
      const sha = await sha256Blob(blob, (done, size) => {
        const percent = Math.floor((done / Math.max(1, size)) * 100);
        if (percent !== shown) stage(`Hashing the data file: ${(shown = percent)}%`);
      });
      handedOver = true;
      return await finishVersion({ ir, dataset, slug, files: [], references: [{ path, sha256: sha, size: blob.size, mediaRef: `disk:${path}`, blob, release: () => handle.release() }], rows: total, splits });
    }
    stage("Storing the data file");
    const kept = (await table.keep?.(outName)) ?? null;
    if (kept) return await finishVersion({ ir, dataset, slug, files: [], references: [{ path, sha256: kept.sha256, size: kept.size, mediaRef: kept.mediaRef }], rows: total, splits });
    if (cells > ENGINE_EXPORT_MAX_CELLS) throw tooWide();
    stage("Reading the data file");
    const bytes = await engine.readFile(outName);
    const files: ExportedFile[] = [{ path, bytes }];
    stage("Hashing the data file");
    return await finishVersion({ ir, dataset, slug, files, references: [], rows: total, splits });
  } finally {
    await engine.dropFile(partsName).catch(() => undefined);
    await engine.dropFile(outName).catch(() => undefined);
    if (disk && !handedOver) await disk.release().catch(() => undefined);
  }
}
