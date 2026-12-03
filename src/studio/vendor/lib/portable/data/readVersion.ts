// A dataset version's table, read back out of the project folder: the rows a run trained and was held out on, with the split it used.
//
// The export writes the split into the data (`__split`: train, validation, test or excluded), computed by the same code the browser trains with, and the
// runner reads it from there. So the folder is the one place that says which rows were the run's training rows and which were held out, and scoring an
// imported run on them scores it on the rows it was really held out on, without the Data Hub's copy of the data being in this browser at all.
//
// Read as the runner reads it: the manifest must be valid, the data file must be the one it lists and hash to what it says, and the version must still be the
// data the run hashed. A table that fails any of that is not read; the note says which.

import { canonicalJson, sha256 } from "../hash";
import type { ProjectFiles } from "../read";
import { datasetManifestSchema, type Ir } from "../schema";

export type TableRow = Record<string, string | number>;

export type VersionRead = { ok: true; headers: string[]; records: TableRow[]; classes: string[] } | { ok: false; note: string };

/** The Studio's own names for the parts of a split (its "split" column says "val"); a row kept out of every part says "excluded". */
const SPLIT_NAMES: Record<string, string> = { train: "train", validation: "val", test: "test", excluded: "excluded" };

export interface VersionRef {
  path: string;
  storage: "folder" | "external";
}

/**
 * The rows of a tabular dataset version, with a `split` column in the Studio's names. Only a table of numeric feature columns can be read this way:
 * a version of pictures has none, and is scored by an Evaluate step.
 */
export async function readTabularVersion(files: ProjectFiles, version: VersionRef, ir: Pick<Ir, "data">, dataContentHash: string): Promise<VersionRead> {
  if (!Array.isArray(ir.data.features)) return { ok: false, note: "the model reads pictures, which are scored with an Evaluate step in a pipeline" };
  if (version.storage === "external") return { ok: false, note: "the data was too large to copy into the project folder" };
  const manifestBytes = await files.bytes(`${version.path}/manifest.json`);
  if (!manifestBytes) return { ok: false, note: `${version.path}/manifest.json is not in the folder` };
  let manifest;
  try {
    manifest = datasetManifestSchema.parse(JSON.parse(new TextDecoder().decode(manifestBytes)));
  } catch {
    return { ok: false, note: `${version.path}/manifest.json is not a valid dataset manifest` };
  }
  if (manifest.contentHash !== dataContentHash) return { ok: false, note: "the data in the folder is not the data this run was trained on (the version was exported again)" };
  const entry = manifest.files.find((file) => file.path.endsWith("/data.parquet") && file.path.startsWith(`${version.path}/`));
  if (!entry) return { ok: false, note: "the dataset version has no data.parquet" };
  const bytes = await files.bytes(entry.path);
  if (!bytes) return { ok: false, note: `${entry.path} is not in the folder` };
  if (`sha256:${await sha256(bytes)}` !== entry.sha256) return { ok: false, note: `${entry.path} is not the file its manifest hashed: it was changed or damaged` };
  // The files' own hashes are what the version's contentHash is made of; a manifest whose list was edited does not add up.
  if (`sha256:${await sha256(canonicalJson([...manifest.files].map((f) => [f.path, f.sha256]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))}` !== manifest.contentHash) {
    return { ok: false, note: `${version.path}/manifest.json does not add up to its own contentHash` };
  }

  const { parquetReadObjects } = await import("hyparquet");
  const { compressors } = await import("hyparquet-compressors");
  let rows: Record<string, unknown>[];
  try {
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    rows = (await parquetReadObjects({ file: { byteLength: buffer.byteLength, slice: (start: number, end?: number) => buffer.slice(start, end) }, compressors })) as Record<string, unknown>[];
  } catch (error) {
    return { ok: false, note: `${entry.path} could not be read as Parquet: ${error instanceof Error ? error.message : String(error)}` };
  }
  const columns = [...ir.data.features, ir.data.target, "__split"];
  const present = new Set(Object.keys(rows[0] ?? {}));
  const missing = columns.filter((name) => !present.has(name));
  if (rows.length > 0 && missing.length > 0) return { ok: false, note: `${entry.path} has no ${missing.map((m) => `“${m}”`).join(", ")} column` };
  const headers = [...ir.data.features, ir.data.target, "split"];
  const records = rows.map((row) => {
    const record: TableRow = {};
    for (const name of ir.data.features as string[]) record[name] = Number(row[name]);
    record[ir.data.target] = typeof row[ir.data.target] === "number" ? (row[ir.data.target] as number) : String(row[ir.data.target]);
    record.split = SPLIT_NAMES[String(row.__split)] ?? "excluded";
    return record;
  });
  return { ok: true, headers, records, classes: ir.data.classes };
}
