import type { ParseBinaryOptions, ParsedTableResult } from "./protocol";

/**
 * Pure dispatch table for binary tabular formats — the worker entry is just a thin
 * postMessage wrapper around this. Each branch dynamic-imports its parser library so
 * xlsx/hyparquet/avsc/sql.js only ever land in a lazily-fetched worker chunk.
 */
export async function dispatchBinaryParse(
  formatId: string,
  buffer: ArrayBuffer,
  options?: ParseBinaryOptions,
): Promise<ParsedTableResult> {
  if (formatId === "xlsx") {
    const { parseXlsx } = await import("../parse/xlsx");
    let book = buffer;
    // A workbook locked with a password: opened with the one given, or the person is told it is needed (or wrong).
    const { isEncryptedOfficeFile, decryptOfficeFile } = await import("../parse/officeCrypto");
    if (isEncryptedOfficeFile(new Uint8Array(buffer))) {
      const opened = await decryptOfficeFile(new Uint8Array(buffer), options?.password);
      book = opened.buffer.slice(opened.byteOffset, opened.byteOffset + opened.byteLength) as ArrayBuffer;
    }
    const result = parseXlsx(book, options?.sheetName);
    return {
      kind: "tabular",
      headers: result.headers,
      rows: result.rows,
      sheetNames: result.sheetNames,
    };
  }
  if (formatId === "parquet") {
    const { parseParquet } = await import("../parse/parquet");
    const result = await parseParquet(buffer, options?.rowLimit);
    return { kind: "tabular", headers: result.headers, rows: result.rows, truncated: result.truncated };
  }
  if (formatId === "arrow") {
    const { parseArrow } = await import("../parse/arrow");
    const result = parseArrow(buffer, options?.rowLimit);
    return { kind: "tabular", headers: result.headers, rows: result.rows, truncated: result.truncated };
  }
  if (formatId === "avro") {
    const { parseAvro } = await import("../parse/avro");
    const result = await parseAvro(buffer, options?.rowLimit);
    return { kind: "tabular", headers: result.headers, rows: result.rows, truncated: result.truncated };
  }
  if (formatId === "sqlite") {
    const { parseSqlite } = await import("../parse/sqlite");
    const result = await parseSqlite(buffer, {
      tableName: options?.tableName,
      query: options?.query,
      rowLimit: options?.rowLimit,
    });
    return {
      kind: "tabular",
      headers: result.headers,
      rows: result.rows,
      tableNames: result.tableNames,
    };
  }
  if (formatId === "spss") {
    const { readSpss } = await import("../parse/spss");
    const result = readSpss(buffer, { rowLimit: options?.rowLimit });
    return {
      kind: "tabular",
      headers: result.df.columns.map((c) => c.name),
      rows: Array.from({ length: result.df.rowCount }, (_, r) => result.df.columns.map((c) => c.values[r] ?? "")),
    };
  }
  if (formatId === "pdf") {
    const { parsePdf } = await import("../parse/pdf");
    const result = await parsePdf(buffer, options?.fileName ?? "document.pdf");
    return { kind: "tabular", headers: result.headers, rows: result.rows };
  }
  if (formatId === "docx") {
    const { parseDocx } = await import("../parse/docx");
    const result = await parseDocx(buffer, options?.fileName ?? "document.docx");
    return { kind: "tabular", headers: result.headers, rows: result.rows };
  }
  if (formatId === "hdf5") {
    const { readHdf5 } = await import("../parse/hdf5");
    const result = await readHdf5(buffer, options?.fileName ?? "data.h5");
    return { kind: "tabular", headers: result.headers, rows: result.rows };
  }
  if (formatId === "netcdf") {
    const { readNetcdf } = await import("../parse/netcdf");
    const result = await readNetcdf(buffer);
    return { kind: "tabular", headers: result.headers, rows: result.rows };
  }
  if (formatId === "npy") {
    const { parseNpy } = await import("../parse/npy");
    const result = parseNpy(buffer, options?.fileName ?? "value.npy", options?.rowLimit);
    return { kind: "tabular", headers: result.headers, rows: result.rows, truncated: result.truncated };
  }
  if (formatId === "npz") {
    const { parseNpz } = await import("../parse/npz");
    const result = parseNpz(buffer, options?.rowLimit);
    return { kind: "tabular", headers: result.headers, rows: result.rows, truncated: result.truncated };
  }
  if (formatId === "safetensors") {
    const { parseSafetensors } = await import("../parse/safetensors");
    const result = parseSafetensors(buffer);
    return { kind: "tabular", headers: result.headers, rows: result.rows };
  }
  if (formatId === "onnx") {
    const { parseOnnxMetadata } = await import("../parse/onnx");
    const result = parseOnnxMetadata(buffer);
    return { kind: "tabular", headers: result.headers, rows: result.rows };
  }
  if (formatId === "ply") {
    const { parsePlyMeta } = await import("../parse/mesh");
    const result = parsePlyMeta(buffer);
    return { kind: "tabular", headers: result.headers, rows: result.rows };
  }
  if (formatId === "obj") {
    const { parseObjMeta } = await import("../parse/mesh");
    const result = parseObjMeta(new TextDecoder("utf-8").decode(buffer));
    return { kind: "tabular", headers: result.headers, rows: result.rows };
  }
  if (formatId === "stl") {
    const { parseStlMeta } = await import("../parse/mesh");
    const result = parseStlMeta(buffer);
    return { kind: "tabular", headers: result.headers, rows: result.rows };
  }
  if (formatId === "gltf") {
    const { parseGltfMeta } = await import("../parse/mesh");
    const result = parseGltfMeta(new TextDecoder("utf-8").decode(buffer));
    return { kind: "tabular", headers: result.headers, rows: result.rows };
  }
  if (formatId === "glb") {
    const { parseGlbMeta } = await import("../parse/mesh");
    const result = parseGlbMeta(buffer);
    return { kind: "tabular", headers: result.headers, rows: result.rows };
  }
  throw new Error(`Unsupported format for binary worker: "${formatId}"`);
}
