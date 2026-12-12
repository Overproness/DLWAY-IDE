// A table the data engine holds (more rows than the page does), written as the one data file a code export carries beside its script: `data.parquet` for the Keras and scikit-learn
// script, `data.csv` for the Node script. The engine writes the file (`COPY ... TO`) over every row of the columns the script may read, in the table's own order and types, and only the
// file's bytes come to the page, once; the rows are never turned into JavaScript objects. It is what `datasetCsv` (lib/export/keras.ts) is for a table the page holds.
//
// What is not the same: the Parquet file is DuckDB's (zstd, its own row groups) and a date is a Parquet timestamp, where the page's CSV writes the number the page holds; and the
// bytes pass through the page, so there is a ceiling on the size (`maxCells`), lower for a CSV that a Node script reads whole into JavaScript objects. Above it a Parquet file is
// written by the engine to the browser's disk where there is one to write to (`engine.diskFile`) and comes back as a Blob, to be streamed into the zip: the ceiling is then the
// zip's (`maxBytes`), not the page's memory. A CSV never goes that way (the Node script reads it whole, so its own ceiling is the one that matters).

import { quoteIdent, quoteLiteral } from "@/lib/dataHub/engine/sql";
import { ENGINE_EXPORT_MAX_CELLS, type WholeTable } from "@/lib/portable/data/exportFromEngine";

/** Values (rows × columns) a Node script can read from a CSV: it reads the whole text and makes an object of every row, in a process whose default heap is a few gigabytes. */
export const NODE_EXPORT_MAX_CELLS = 5_000_000;
/** Values a Keras or scikit-learn script's Parquet file can carry through the page: the same ceiling as the portable project's data file. */
export const SCRIPT_EXPORT_MAX_CELLS = ENGINE_EXPORT_MAX_CELLS;

export interface TableFile {
  /** The file's bytes; empty when `blob` holds it. */
  bytes: Uint8Array;
  rows: number;
  /** Set when the engine wrote the file to the browser's disk: read it as a stream. */
  blob?: Blob;
  /** Deletes the file `blob` is read from; call it once the file is in the archive, or given up. */
  release?: () => Promise<void>;
}

export interface TableFileInput {
  /** The table's name, for the messages. */
  name: string;
  /** The columns to write, in order. */
  columns: string[];
  format: "parquet" | "csv";
  maxCells: number;
  /** What a file written to the browser's disk may weigh (the zip it goes into); above `maxCells` a file larger than this is refused after it is written. Unset: no disk file is made. */
  maxBytes?: number;
  /** What the file is for, to finish the sentence "more than the N a … can carry". */
  what: string;
  onStage?: (label: string) => void;
}

export async function writeTableFile(table: WholeTable, input: TableFileInput): Promise<TableFile> {
  const { engine, reader } = table;
  if (input.columns.length === 0) throw new Error(`${input.name} has no columns to write.`);
  const total = Number((await engine.query(`SELECT count(*) FROM ${reader}`)).rows[0]?.[0] ?? 0);
  if (total === 0) throw new Error(`${input.name} has no rows, so there is nothing to export.`);
  const cells = total * input.columns.length;
  const select = `SELECT ${input.columns.map(quoteIdent).join(", ")} FROM ${reader}`;
  if (cells > input.maxCells && input.format === "parquet" && input.maxBytes !== undefined && engine.diskFile) {
    const disk = await engine.diskFile("parquet");
    if (disk) {
      try {
        input.onStage?.("Writing the Parquet file to the browser's disk");
        await engine.query(`COPY (${select}) TO ${quoteLiteral(disk.sqlName)} (FORMAT PARQUET, COMPRESSION ZSTD)`);
        const blob = await disk.blob();
        if (blob.size > input.maxBytes) {
          throw new Error(
            `${input.name} has ${total.toLocaleString("en-US")} rows of ${input.columns.length} columns, and its data file is ${(blob.size / 1024 ** 3).toFixed(1)} GB, more than the ${(input.maxBytes / 1024 ** 3).toFixed(0)} GB a zip carries. ` +
              `Keep fewer rows or columns (a filter or a sample in PrepFlow), or use the desktop app, which writes the file into the project's folder.`,
          );
        }
        return { bytes: new Uint8Array(0), rows: total, blob, release: () => disk.release() };
      } catch (error) {
        await disk.release().catch(() => undefined);
        throw error;
      }
    }
  }
  if (cells > input.maxCells) {
    throw new Error(
      `${input.name} has ${total.toLocaleString("en-US")} rows of ${input.columns.length} columns: ${cells.toLocaleString("en-US")} values, more than the ${input.maxCells.toLocaleString("en-US")} ${input.what} can carry. ` +
        `Keep fewer rows or columns (a filter or a sample in PrepFlow), or export the PyTorch project, which the data engine writes without the page reading it.`,
    );
  }
  const file = `export-table-${crypto.randomUUID()}.${input.format}`;
  const options = input.format === "parquet" ? "FORMAT PARQUET, COMPRESSION ZSTD" : "FORMAT CSV, HEADER";
  try {
    input.onStage?.(`Writing ${input.format === "parquet" ? "the Parquet" : "the CSV"} file in the engine`);
    await engine.query(`COPY (${select}) TO ${quoteLiteral(file)} (${options})`);
    input.onStage?.("Reading the data file");
    return { bytes: await engine.readFile(file), rows: total };
  } finally {
    await engine.dropFile(file).catch(() => undefined);
  }
}
