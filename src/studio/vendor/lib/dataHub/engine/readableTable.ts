import Papa from "papaparse";
import { getFormat } from "../formats/registry";
import type { DataHubCell } from "../types";
import { quoteLiteral } from "./sql";
import type { DatasetAsset } from "../model/types";
import { getBlobByHash } from "../storage/opfs";

/** Migrated assets contain the imported table payload, rather than raw file
 * bytes. Keep their headers and rows readable by every table consumer. A migrated
 * asset with a row index is the exception: a large CSV/TSV keeps its raw bytes. */
export async function resolveAssetFile(projectId: string, asset: DatasetAsset): Promise<{ file: Blob; formatId: string } | null> {
  const ref = asset.parquet ?? asset.parsedTable ?? asset.blob;
  if (!ref) return null;
  const file = await getBlobByHash(projectId, ref.hash);
  if (!file) return null;
  const savedRows = asset.parsedTable || (ref.hash.startsWith("legacy-") && !asset.rowIndex);
  if (!asset.parquet && savedRows) return { file, formatId: "parsed-table" };
  return { file, formatId: asset.parquet ? "parquet" : asset.formatId };
}

// Non-native parsers buffer the source; SQL-native tables retain their ranged reads.
export const PARSED_TABLE_MAX_BYTES = 16 * 1024 * 1024;
export const PARSED_TABLE_MAX_ROWS = 200_000;

export async function parseNonNativeTable(file: Blob, formatId: string): Promise<{ headers: string[]; rows: DataHubCell[][] } | null> {
  if (formatId === "parsed-table") {
    const payload = JSON.parse(await file.text()) as { headers: string[]; rows: DataHubCell[][] };
    if (!Array.isArray(payload.headers) || !Array.isArray(payload.rows)) throw new Error("The saved table has invalid headers or rows.");
    return payload;
  }
  const format = getFormat(formatId);
  if (!format || format.duckdbReader || !format.capabilities.fullParse || format.parserLocation !== "worker") return null;
  if (file.size > PARSED_TABLE_MAX_BYTES) throw new Error("This format requires parsing in memory. Convert files larger than 16 MB to Parquet before profiling or transforming.");
  const result = ["xlsx", "arrow", "avro", "sqlite", "parquet", "pdf", "docx", "hdf5", "netcdf", "spss", "npy", "npz", "safetensors", "onnx", "ply", "obj", "stl", "gltf", "glb"].includes(formatId)
    ? await (await import("../workers/binaryDispatch")).dispatchBinaryParse(formatId, await file.arrayBuffer(), { rowLimit: PARSED_TABLE_MAX_ROWS + 1 })
    : (await import("../workers/tabularDispatch")).dispatchTabularParse(formatId, await file.text());
  if (result.truncated || result.rows.length > PARSED_TABLE_MAX_ROWS) throw new Error("This format supports up to 200,000 rows in memory. Convert it to Parquet to use the complete table.");
  return result;
}

/** Uses the same parser as import for formats DuckDB cannot read itself. */
export async function readableTable(file: Blob, formatId: string): Promise<{ file: Blob; reader: (name: string) => string } | null> {
  const reader = getFormat(formatId)?.duckdbReader;
  if (reader) return { file, reader };
  const parsed = await parseNonNativeTable(file, formatId);
  if (!parsed?.headers.length) return null;
  const csv = Papa.unparse({ fields: parsed.headers, data: parsed.rows });
  const columns = parsed.headers.map((header, i) => {
    const present = parsed.rows.map(row => row[i]).filter(cell => cell !== null && cell !== "" && cell !== undefined);
    const type = present.length && present.every(cell => typeof cell === "number") ? "DOUBLE" : present.length && present.every(cell => typeof cell === "boolean") ? "BOOLEAN" : "VARCHAR";
    return `${quoteLiteral(header)}: ${quoteLiteral(type)}`;
  }).join(", ");
  return { file: new Blob([csv], { type: "text/csv" }), reader: name => `read_csv(${quoteLiteral(name)}, header=true, columns={${columns}})` };
}
