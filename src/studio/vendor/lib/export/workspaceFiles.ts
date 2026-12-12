// An export's files as text files for the project (the Code editor and an attached kernel work with text). A Parquet data file is written as CSV, which the exported scripts read too;
// binary weights cannot go in, and are named as left out.

import { toCsvText } from "@/lib/ml/csvText";

export interface ExportFile {
  path: string;
  /** Empty when `blob` holds the file. */
  bytes: Uint8Array;
  /** The file's bytes, for one on the browser's disk that the page does not hold (a table's data file too big for its memory): a download streams it into the zip. It cannot be added to the project's text files. */
  blob?: Blob;
}

async function parquetCsv(bytes: Uint8Array): Promise<string> {
  const { parquetReadObjects } = await import("hyparquet");
  const { compressors } = await import("hyparquet-compressors");
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const rows = (await parquetReadObjects({ file: { byteLength: buffer.byteLength, slice: (start: number, end?: number) => buffer.slice(start, end) }, compressors })) as Record<string, unknown>[];
  const headers = Object.keys(rows[0] ?? {});
  return toCsvText(headers, rows.map((row) => headers.map((header) => (typeof row[header] === "bigint" ? Number(row[header]) : row[header]))));
}

const BINARY = /\.(safetensors|bin|pt|onnx|npz|png|jpe?g|gif|webp|bmp|tiff?)$/i;

/** The files under `folder`, as the project holds them. */
export async function asWorkspaceFiles(files: readonly ExportFile[], folder: string): Promise<{ files: Record<string, string>; leftOut: string[] }> {
  const out: Record<string, string> = {};
  const leftOut: string[] = [];
  const converted = files.some((file) => file.path.endsWith("data.parquet"));
  for (const file of files) {
    if (file.blob || BINARY.test(file.path)) {
      leftOut.push(file.path);
      continue;
    }
    if (file.path.endsWith(".parquet")) {
      out[`${folder}/${file.path.replace(/\.parquet$/, ".csv")}`] = await parquetCsv(file.bytes);
      continue;
    }
    let text = new TextDecoder().decode(file.bytes);
    // The script and its README look for the data beside them; here it is the CSV.
    if (converted) text = text.replace(/data\.parquet/g, "data.csv");
    out[`${folder}/${file.path}`] = text;
  }
  return { files: out, leftOut };
}
