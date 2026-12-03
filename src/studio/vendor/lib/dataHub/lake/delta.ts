// Delta Lake: a folder of Parquet files and a `_delta_log` of JSON commits (and, now and then, a Parquet checkpoint that sums up everything before it). Each commit lists the files it added and removed, so the table at any version is the files
// added and not since removed. This works that out (no row of the data is read), with the partition values of each file, the schema at that version, and the history of what each commit did. Time travel is reading an older version.
import { joinPath } from "./folder";
import { LakeUnsupportedError, type LakeColumn, type LakeCommit, type LakeFile, type LakeFolder, type LakeTable, type ReadLakeOptions } from "./types";

const LOG = "_delta_log";
const COMMIT = /^(\d{20})\.json$/;
const CHECKPOINT = /^(\d{20})\.checkpoint(?:\.(\d{10})\.(\d{10}))?\.parquet$/;
const HISTORY_LIMIT = 200;

type Json = Record<string, unknown>;

const asRecord = (value: unknown): Record<string, string | null> => {
  if (!value) return {};
  if (value instanceof Map) return Object.fromEntries([...value].map(([k, v]) => [String(k), v === null || v === undefined ? null : String(v)]));
  if (Array.isArray(value)) return Object.fromEntries((value as { key: unknown; value: unknown }[]).map((e) => [String(e.key), e.value === null || e.value === undefined ? null : String(e.value)]));
  if (typeof value === "object") return Object.fromEntries(Object.entries(value as Json).map(([k, v]) => [k, v === null || v === undefined ? null : String(v)]));
  return {};
};

/** Whether the folder holds a Delta table at this root. */
export function isDeltaRoot(paths: readonly string[], root: string): boolean {
  const prefix = joinPath(root, `${LOG}/`);
  return paths.some((p) => p.startsWith(prefix) && (COMMIT.test(p.slice(prefix.length)) || CHECKPOINT.test(p.slice(prefix.length))));
}

/** The roots of the Delta tables in a folder's paths. */
export function deltaRoots(paths: readonly string[]): string[] {
  const roots = new Set<string>();
  for (const p of paths) {
    const at = p.indexOf(`${LOG}/`);
    if (at < 0 || (at > 0 && p[at - 1] !== "/")) continue;
    const file = p.slice(at + LOG.length + 1);
    if (COMMIT.test(file) || CHECKPOINT.test(file)) roots.add(p.slice(0, Math.max(0, at - 1)));
  }
  return [...roots].sort();
}

/** Where a path the log wrote is in the folder: relative to the table, or an absolute location of the table's old home, found by the end of it. */
function locate(root: string, written: string, all: ReadonlySet<string>): string {
  let decoded = written;
  try {
    decoded = decodeURIComponent(written);
  } catch {
    // keep as written
  }
  const direct = joinPath(root, decoded);
  if (all.has(direct)) return direct;
  const tail = decoded.replace(/^[a-z][a-z0-9+.-]*:\/*/i, "").split("/").filter(Boolean);
  for (let i = 0; i < tail.length; i++) {
    const candidate = joinPath(root, tail.slice(i).join("/"));
    if (all.has(candidate)) return candidate;
  }
  return direct;
}

interface Replay {
  files: Map<string, Json>;
  metaData: Json | null;
  protocol: Json | null;
}

function apply(state: Replay, action: Json): void {
  if (action.add) {
    const add = action.add as Json;
    if (add.deletionVector) throw new LakeUnsupportedError("This Delta table uses deletion vectors (rows deleted without rewriting the file), which are not applied by this reader. Run OPTIMIZE or VACUUM in Delta to rewrite the files, then add the table again.");
    state.files.set(String(add.path), add);
  } else if (action.remove) {
    state.files.delete(String((action.remove as Json).path));
  } else if (action.metaData) state.metaData = action.metaData as Json;
  else if (action.protocol) state.protocol = action.protocol as Json;
  else if (action.sidecar) throw new LakeUnsupportedError("This Delta table keeps its checkpoint in sidecar files (a v2 checkpoint), which this reader does not read.");
}

function fieldType(type: unknown): string {
  if (typeof type === "string") return type;
  if (type && typeof type === "object") return String((type as Json).type ?? "struct");
  return "string";
}

export async function readDeltaTable(folder: LakeFolder, root: string, options: ReadLakeOptions = {}): Promise<LakeTable> {
  const all = new Set(folder.paths());
  const prefix = joinPath(root, `${LOG}/`);
  const commits = new Map<number, string>();
  const checkpointParts = new Map<number, { path: string; part: number; of: number }[]>();
  for (const p of all) {
    if (!p.startsWith(prefix)) continue;
    const name = p.slice(prefix.length);
    const c = COMMIT.exec(name);
    if (c) commits.set(Number(c[1]), p);
    const k = CHECKPOINT.exec(name);
    if (k) {
      const version = Number(k[1]);
      const list = checkpointParts.get(version) ?? [];
      list.push({ path: p, part: k[2] ? Number(k[2]) : 1, of: k[3] ? Number(k[3]) : 1 });
      checkpointParts.set(version, list);
    }
  }
  const complete = [...checkpointParts].filter(([, parts]) => parts.length === parts[0].of).map(([version]) => version);
  const latest = Math.max(-1, ...commits.keys(), ...complete);
  if (latest < 0) throw new LakeUnsupportedError("There is no Delta log in this folder.");

  const readCommit = async (version: number): Promise<Json[]> => {
    const path = commits.get(version);
    if (!path) throw new LakeUnsupportedError(`The Delta log has no commit ${version}: the folder is missing part of the log.`);
    const text = new TextDecoder().decode(await folder.read(path));
    return text.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l) as Json);
  };
  const commitCache = new Map<number, Json[]>();
  const commit = async (version: number): Promise<Json[]> => {
    let actions = commitCache.get(version);
    if (!actions) {
      actions = await readCommit(version);
      commitCache.set(version, actions);
    }
    return actions;
  };
  const timestampOf = async (version: number): Promise<number | null> => {
    if (!commits.has(version)) return null;
    const info = (await commit(version)).find((a) => a.commitInfo)?.commitInfo as Json | undefined;
    return typeof info?.timestamp === "number" ? info.timestamp : null;
  };

  // which version
  let target = latest;
  if (options.version !== undefined) {
    if (!Number.isInteger(options.version) || options.version < 0 || options.version > latest) throw new LakeUnsupportedError(`This Delta table has versions 0 to ${latest}, not ${options.version}.`);
    target = options.version;
  } else if (options.asOf !== undefined) {
    const at = typeof options.asOf === "number" ? options.asOf : Date.parse(options.asOf);
    if (Number.isNaN(at)) throw new LakeUnsupportedError(`“${options.asOf}” is not a date and time.`);
    target = -1;
    for (let v = 0; v <= latest; v++) {
      const ts = await timestampOf(v);
      if (ts !== null && ts <= at) target = v;
      else if (ts !== null && ts > at) break;
    }
    if (target < 0) throw new LakeUnsupportedError("The Delta table did not exist yet at that time.");
  }

  // replay from the newest complete checkpoint at or before the target
  const state: Replay = { files: new Map(), metaData: null, protocol: null };
  const start = Math.max(-1, ...complete.filter((v) => v <= target));
  let from = 0;
  // the checkpoint is used when there is a reader for it, or when the commits before it are gone
  const logIntact = Array.from({ length: target + 1 }, (_, v) => v).every((v) => commits.has(v));
  if (start >= 0 && (options.parquetRows || !logIntact)) {
    if (!options.parquetRows) throw new LakeUnsupportedError("This Delta table has a checkpoint, which needs a Parquet reader.");
    for (const part of [...checkpointParts.get(start)!].sort((a, b) => a.part - b.part)) {
      for (const row of await options.parquetRows(await folder.read(part.path))) {
        for (const key of ["metaData", "protocol", "add", "remove", "sidecar"] as const) if (row[key]) apply(state, { [key]: normalize(row[key]) });
      }
    }
    from = start + 1;
  }
  for (let v = from; v <= target; v++) for (const action of await commit(v)) apply(state, action);
  if (!state.metaData) throw new LakeUnsupportedError("The Delta log has no table definition (metaData) up to that version.");
  if (state.protocol && Number(state.protocol.minReaderVersion ?? 1) > 3) throw new LakeUnsupportedError(`This Delta table needs a reader of version ${state.protocol.minReaderVersion}, which is newer than this one reads.`);

  // schema
  const meta = state.metaData;
  const schema = JSON.parse(String(meta.schemaString ?? '{"fields":[]}')) as { fields?: Json[] };
  const partitionColumns = (meta.partitionColumns as string[] | undefined) ?? [];
  const configuration = asRecord(meta.configuration);
  const mapping = configuration["delta.columnMapping.mode"];
  const columns: LakeColumn[] = (schema.fields ?? []).map((f) => {
    const physical = mapping && mapping !== "none" ? String(((f.metadata as Json | undefined) ?? {})["delta.columnMapping.physicalName"] ?? f.name) : undefined;
    return { name: String(f.name), type: fieldType(f.type), ...(physical && physical !== f.name ? { physicalName: physical } : {}), ...(partitionColumns.includes(String(f.name)) ? { partition: true } : {}) };
  });

  // files
  let rows: number | null = 0;
  const files: LakeFile[] = [...state.files.values()].map((add) => {
    let count: number | null = null;
    try {
      const stats = add.stats ? (JSON.parse(String(add.stats)) as Json) : null;
      if (stats && typeof stats.numRecords === "number") count = stats.numRecords;
    } catch {
      // statistics are optional
    }
    rows = rows !== null && count !== null ? rows + count : null;
    return { path: locate(root, String(add.path), all), partition: asRecord(add.partitionValues), ...(typeof add.size === "number" ? { size: add.size } : {}), ...(count !== null ? { rows: count } : {}) };
  });

  // history, newest last, from the commits the folder still has
  const history: LakeCommit[] = [];
  for (let v = Math.max(0, target - HISTORY_LIMIT + 1); v <= target; v++) {
    if (!commits.has(v)) continue;
    const info = (await commit(v)).find((a) => a.commitInfo)?.commitInfo as Json | undefined;
    history.push({
      version: v,
      timestamp: typeof info?.timestamp === "number" ? info.timestamp : null,
      operation: String(info?.operation ?? "UNKNOWN"),
      ...(info?.operationParameters ? { summary: info.operationParameters as Json } : {}),
    });
  }
  const notes: string[] = [];
  if (mapping && mapping !== "none") notes.push(`Columns are mapped by ${mapping}.`);
  if (target < latest) notes.push(`This is version ${target} of ${latest}.`);
  return { format: "delta", root, version: target, latestVersion: latest, columns, partitionColumns, files, history, rowCount: rows, notes };
}

/** A checkpoint row's action as a plain object (a reader may give a Map or a list of entries for the partition values). */
function normalize(value: unknown): Json {
  const o = { ...(value as Json) };
  if (o.partitionValues !== undefined) o.partitionValues = asRecord(o.partitionValues);
  if (o.configuration !== undefined) o.configuration = asRecord(o.configuration);
  if (typeof o.stats !== "string" && o.stats) o.stats = JSON.stringify(o.stats, (_k, v) => (typeof v === "bigint" ? Number(v) : v));
  for (const k of ["size", "modificationTime", "deletionTimestamp"]) if (typeof o[k] === "bigint") o[k] = Number(o[k]);
  return o;
}

/** The newest version of the table, from its log listing alone (no file is read): a cheap check for whether a copy of the table is out of date. */
export function deltaLatestVersion(paths: readonly string[], root: string): number | null {
  const prefix = joinPath(root, `${LOG}/`);
  let latest = -1;
  for (const p of paths) {
    if (!p.startsWith(prefix)) continue;
    const name = p.slice(prefix.length);
    const c = COMMIT.exec(name) ?? CHECKPOINT.exec(name);
    if (c) latest = Math.max(latest, Number(c[1]));
  }
  return latest < 0 ? null : latest;
}
