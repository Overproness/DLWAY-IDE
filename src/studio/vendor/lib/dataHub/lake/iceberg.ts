// Apache Iceberg, as a folder: `metadata/` holds JSON files (one for each version of the table's definition, newest named by `version-hint.text` or by the highest number), each listing snapshots; a snapshot points to a manifest
// list (Avro), which points to manifests (Avro), whose entries name the Parquet data files. The table at a snapshot is the data files its manifests list as live. This reads that chain (no row of the data is read).
// A table with row-level deletes (delete files, written by merge-on-read engines) is refused: its rows could not be given faithfully without applying them.
import { joinPath } from "./folder";
import { LakeUnsupportedError, type LakeColumn, type LakeCommit, type LakeFile, type LakeFolder, type LakeTable, type ReadLakeOptions } from "./types";

type Json = Record<string, unknown>;

const METADATA_FILE = /^(?:v)?(\d+)(?:-[0-9a-f-]+)?\.(?:gz\.)?metadata\.json$/i;

/** The roots of the Iceberg tables in a folder's paths. */
export function icebergRoots(paths: readonly string[]): string[] {
  const roots = new Set<string>();
  for (const p of paths) {
    const m = /(^|\/)metadata\/([^/]+)$/.exec(p);
    if (m && METADATA_FILE.test(m[2])) roots.add(p.slice(0, p.length - m[0].length));
  }
  return [...roots].sort();
}

export function isIcebergRoot(paths: readonly string[], root: string): boolean {
  return icebergRoots(paths).includes(root);
}

/** Avro records of a container file (a manifest or a manifest list). */
export async function readAvroRecords(bytes: Uint8Array): Promise<Json[]> {
  // the Avro reader is large: it is fetched when an Iceberg table is read, not with the page
  const avro = (await import("avsc")).default;
  return new Promise((resolve, reject) => {
    const records: Json[] = [];
    const decoder = new avro.streams.BlockDecoder();
    decoder.on("data", (r: Json) => records.push(r));
    decoder.on("end", () => resolve(records));
    decoder.on("error", (e: Error) => reject(e));
    decoder.end(bytes);
  });
}

/** Where a path the metadata wrote is in the folder: the table's old absolute location is found by the end of it. */
function locate(root: string, written: string, all: ReadonlySet<string>): string {
  const clean = written.replace(/^[a-z][a-z0-9+.-]*:\/*/i, "/");
  const parts = clean.split("/").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const candidate = joinPath(root, parts.slice(i).join("/"));
    if (all.has(candidate)) return candidate;
  }
  throw new LakeUnsupportedError(`The Iceberg metadata names ${written}, which is not in the folder.`);
}

function typeName(type: unknown): string {
  if (typeof type === "string") return type;
  if (type && typeof type === "object") return String((type as Json).type ?? "struct");
  return "string";
}

export async function readIcebergTable(folder: LakeFolder, root: string, options: ReadLakeOptions = {}): Promise<LakeTable> {
  const all = new Set(folder.paths());
  const dir = joinPath(root, "metadata/");
  const candidates = [...all]
    .filter((p) => p.startsWith(dir) && !p.slice(dir.length).includes("/"))
    .map((p) => ({ path: p, match: METADATA_FILE.exec(p.slice(dir.length)) }))
    .filter((c): c is { path: string; match: RegExpExecArray } => !!c.match);
  if (candidates.length === 0) throw new LakeUnsupportedError("There is no Iceberg metadata in this folder.");
  let chosen = candidates.reduce((best, c) => (Number(c.match[1]) > Number(best.match[1]) ? c : best));
  const hint = joinPath(root, "metadata/version-hint.text");
  if (all.has(hint)) {
    const n = new TextDecoder().decode(await folder.read(hint)).trim();
    const hinted = candidates.find((c) => Number(c.match[1]) === Number(n));
    if (hinted) chosen = hinted;
  }
  if (chosen.path.endsWith(".gz.metadata.json")) throw new LakeUnsupportedError("This Iceberg metadata is compressed, which this reader does not read.");
  const meta = JSON.parse(new TextDecoder().decode(await folder.read(chosen.path))) as Json;
  const formatVersion = Number(meta["format-version"] ?? 1);
  if (formatVersion > 2) throw new LakeUnsupportedError(`This Iceberg table is format version ${formatVersion}, which is newer than this reader reads (1 and 2).`);

  // the schema
  const schemas = (meta.schemas as Json[] | undefined) ?? (meta.schema ? [meta.schema as Json] : []);
  const schema = schemas.find((s) => s["schema-id"] === meta["current-schema-id"]) ?? schemas[schemas.length - 1];
  const columns: LakeColumn[] = ((schema?.fields as Json[] | undefined) ?? []).map((f) => ({ name: String(f.name), type: typeName(f.type) }));

  // the snapshots
  const snapshots = ((meta.snapshots as Json[] | undefined) ?? []).slice().sort((a, b) => Number(a["timestamp-ms"] ?? 0) - Number(b["timestamp-ms"] ?? 0));
  const currentId = Number(meta["current-snapshot-id"] ?? -1);
  const latest = snapshots.find((s) => Number(s["snapshot-id"]) === currentId) ?? snapshots[snapshots.length - 1];
  let snapshot: Json | undefined = latest;
  if (options.version !== undefined) {
    snapshot = snapshots.find((s) => Number(s["snapshot-id"]) === options.version);
    if (!snapshot) throw new LakeUnsupportedError(`This Iceberg table has no snapshot ${options.version}.`);
  } else if (options.asOf !== undefined) {
    const at = typeof options.asOf === "number" ? options.asOf : Date.parse(options.asOf);
    if (Number.isNaN(at)) throw new LakeUnsupportedError(`“${options.asOf}” is not a date and time.`);
    snapshot = [...snapshots].reverse().find((s) => Number(s["timestamp-ms"]) <= at);
    if (!snapshot) throw new LakeUnsupportedError("The Iceberg table did not exist yet at that time.");
  }
  const history: LakeCommit[] = snapshots.map((s, i) => ({
    version: Number(s["snapshot-id"]),
    timestamp: typeof s["timestamp-ms"] === "number" ? (s["timestamp-ms"] as number) : null,
    operation: String(((s.summary as Json | undefined) ?? {}).operation ?? `snapshot ${i + 1}`),
    ...(s.summary ? { summary: s.summary as Json } : {}),
  }));
  if (!snapshot) return { format: "iceberg", root, version: -1, latestVersion: -1, columns, partitionColumns: [], files: [], history, rowCount: 0, notes: ["The table has no snapshot yet: it is empty."] };

  // the manifests of the snapshot
  const manifestPaths: string[] = [];
  if (snapshot["manifest-list"]) {
    const list = await readAvroRecords(await folder.read(locate(root, String(snapshot["manifest-list"]), all)));
    for (const entry of list) {
      if (Number(entry.content ?? 0) === 1) throw new LakeUnsupportedError("This Iceberg table has delete files (row-level deletes), which this reader does not apply. Compact the table so the deletes are rewritten into the data files, then add it again.");
      manifestPaths.push(String(entry.manifest_path));
    }
  } else if (Array.isArray(snapshot.manifests)) manifestPaths.push(...(snapshot.manifests as string[]));

  const files = new Map<string, LakeFile>();
  let rows: number | null = 0;
  for (const manifest of manifestPaths) {
    for (const entry of await readAvroRecords(await folder.read(locate(root, manifest, all)))) {
      if (Number(entry.status) === 2) continue; // deleted from the snapshot
      const data = entry.data_file as Json;
      if (Number(data.content ?? 0) !== 0) throw new LakeUnsupportedError("This Iceberg table has delete files (row-level deletes), which this reader does not apply. Compact the table so the deletes are rewritten into the data files, then add it again.");
      const format = String(data.file_format ?? "PARQUET").toUpperCase();
      if (format !== "PARQUET") throw new LakeUnsupportedError(`This Iceberg table keeps some data in ${format} files; only Parquet is read.`);
      const path = locate(root, String(data.file_path), all);
      const count = data.record_count === undefined ? null : Number(data.record_count);
      rows = rows !== null && count !== null ? rows + count : null;
      const partition = Object.fromEntries(Object.entries((data.partition as Json | undefined) ?? {}).map(([k, v]) => [k, v === null || v === undefined ? null : String(v)]));
      files.set(path, { path, partition, ...(data.file_size_in_bytes !== undefined ? { size: Number(data.file_size_in_bytes) } : {}), ...(count !== null ? { rows: count } : {}) });
    }
  }
  const notes: string[] = [];
  if (latest && Number(snapshot["snapshot-id"]) !== Number(latest["snapshot-id"])) notes.push("This is an earlier snapshot than the newest.");
  return { format: "iceberg", root, version: Number(snapshot["snapshot-id"]), latestVersion: Number(latest?.["snapshot-id"] ?? -1), columns, partitionColumns: [], files: [...files.values()], history, rowCount: rows, notes };
}
