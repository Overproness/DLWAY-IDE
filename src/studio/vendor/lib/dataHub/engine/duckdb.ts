// Heavy module — never import this directly outside lib/dataHub/engine/. Use index.ts's
// createEngine(), which loads this via a dynamic import so @duckdb/duckdb-wasm never lands in a
// shared/eagerly-loaded bundle (enforced by scripts/check-bundle-discipline.mjs).
//
// Self-hosted, single bundle: duckdb.getJsDelivrBundles() is a CDN fetch and breaks offline —
// fatal for a local-first product (see scripts/postinstall-duckdb.mjs). Deliberately the "eh"
// (exception-handling, single-threaded) bundle only, not "coi": the threaded bundle needs
// COOP: same-origin / COEP: require-corp response headers, which would break the Firebase auth
// popup flow. That means no cross-origin isolation and no wasm threads in M1 — a real ceiling on
// throughput for very large sources, accepted deliberately rather than rediscovered later.

import * as duckdb from "@duckdb/duckdb-wasm";
import type { ArrowPage, ColumnVector, DiskFile, EngineColumn, EngineHandle, EngineQueryResult } from "./types";

// Derived from AsyncDuckDBConnection.query()'s own return type rather than imported from the
// top-level "apache-arrow" package: duckdb-wasm bundles its own nested apache-arrow dependency,
// which TS treats as a structurally distinct (if identical-looking) Table type from the
// workspace's top-level one — importing the wrong one here breaks assignability at the call site.
type QueryResultTable = Awaited<ReturnType<duckdb.AsyncDuckDBConnection["query"]>>;

const ASSET_ROOT = process.env.NEXT_PUBLIC_DUCKDB_BUNDLE ? `/duckdb/${process.env.NEXT_PUBLIC_DUCKDB_BUNDLE}` : "/duckdb";
const BUNDLE: duckdb.DuckDBBundle = {
  mainModule: `${ASSET_ROOT}/duckdb-eh.wasm`,
  mainWorker: `${ASSET_ROOT}/duckdb-browser-eh.worker.js`,
  pthreadWorker: null,
};

let dbPromise: Promise<duckdb.AsyncDuckDB> | null = null;

/**
 * How the engine reads a file it was given by address (a Hugging Face file, a bucket object, a public link). This DuckDB-WASM's defaults read every such file in full, whatever the
 * query (measured 29 Nov 2026: `count(*)` over a 175 MiB public Parquet file moved 175 MiB; a 21 MiB Hugging Face file, 20 MiB). Turning full reads off makes it read the byte ranges a
 * query needs (0.16 MiB and 0.1 MiB for the same queries), still falling back to a full read for a server that does not do ranges. Head requests are treated as unreliable because
 * Azure answers a HEAD that carries a Range with a 200, not a 206, which otherwise sends the engine to a full read too. Measured with scripts/remote-range-check.mjs.
 */
export const REMOTE_READ_SETTINGS = { forceFullHTTPReads: false, allowFullHTTPReads: true, reliableHeadRequests: false } as const;

function instantiateDb(): Promise<duckdb.AsyncDuckDB> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const worker = new Worker(BUNDLE.mainWorker!);
      const logger = new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING);
      const db = new duckdb.AsyncDuckDB(logger, worker);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onError: (event: ErrorEvent) => void = () => {};
      const failed = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Data engine startup timed out. Check your connection and retry.")), 45_000);
        onError = () => reject(new Error("The data engine could not start. Please retry."));
        worker.addEventListener("error", onError);
      });
      try {
        await Promise.race([db.instantiate(BUNDLE.mainModule, BUNDLE.pthreadWorker), failed]);
        await db.open({ filesystem: { ...REMOTE_READ_SETTINGS } });
        return db;
      } catch (error) {
        void db.terminate().catch(() => {});
        worker.terminate();
        throw error;
      } finally {
        clearTimeout(timer);
        worker.removeEventListener("error", onError);
      }
    })().catch((err: unknown) => {
      // Don't cache a permanent failure — a transient issue (e.g. offline on first load before
      // the wasm asset is cached) shouldn't wedge every future call.
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

// arrow.Table rows come back as bigint for integer columns (DuckDB's BIGINT) and can't be
// structurally cloned/JSON-serialized as-is; downgrade to number where it's lossless, else a
// string so at least nothing throws.
//
// DuckDB HUGEINT / DECIMAL (e.g. the result of sum() on a BIGINT column) come back from
// duckdb-wasm's bundled Arrow as a `DecimalBigNum` object — array-indexed 128-bit storage whose
// own toJSON() returns a *pre-quoted* string (`'"300"'`), so JSON.stringify / structuredClone
// mangle it. Its String()/Number()/valueOf() are all clean, so it's downgraded the same way as a
// bigint: an exact number when it round-trips losslessly, otherwise the decimal string.
export function coerceCell(value: unknown): unknown {
  if (typeof value === "bigint") {
    return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
  }
  if (value !== null && typeof value === "object" && (value as { constructor?: { name?: string } }).constructor?.name === "DecimalBigNum") {
    const s = String(value);
    const n = Number(s);
    return Number.isFinite(n) && String(n) === s ? n : s;
  }
  return value;
}

// A DECIMAL(p, s) column arrives as the UNSCALED integer: Arrow JS gives 1.5 in a DECIMAL(10,1) as 15,
// 12.345 in a DECIMAL(10,3) as 12345 and 100.00 in a DECIMAL(10,2) as 10000 — it never applies the type's
// scale. coerceCell can't know the scale (it sees one value), so the column's type is read here and the
// value is scaled back. Anything that multiplies by a decimal literal (`price * 1.1`) or sums one produces
// such a column, and a Parquet file written by another tool may hold them.
export function decimalScaleOf(type: unknown): number {
  if (!String(type).startsWith("Decimal")) return 0;
  const scale = Number((type as { scale?: unknown }).scale);
  return Number.isInteger(scale) && scale > 0 ? scale : 0;
}

/** One value of a DECIMAL column of the given scale, as an exact number or, when a double would round it, its decimal text. */
export function coerceDecimal(value: unknown, scale: number): unknown {
  if (scale <= 0 || value === null || value === undefined) return coerceCell(value);
  const raw = String(value);
  // a value that isn't an unscaled integer (already a fraction, say) is left to coerceCell rather than scaled twice
  if (!/^-?\d+$/.test(raw)) return coerceCell(value);
  const negative = raw.startsWith("-");
  const digits = (negative ? raw.slice(1) : raw).padStart(scale + 1, "0");
  const fraction = digits.slice(digits.length - scale).replace(/0+$/, "");
  const text = `${negative ? "-" : ""}${digits.slice(0, digits.length - scale)}${fraction ? `.${fraction}` : ""}`;
  const number = Number(text);
  return Number.isFinite(number) && String(number) === text ? number : text;
}

/** A query result as row-major JS cells, every column coerced by its own type (the shape of EngineQueryResult.rows). */
export function tableRows(table: {
  schema: { fields: { type: unknown }[] };
  numRows?: number;
  getChildAt?: (index: number) => Iterable<unknown> | null;
  [Symbol.iterator](): Iterator<{ toArray(): unknown[] }>;
}): unknown[][] {
  const scales = table.schema.fields.map((field) => decimalScaleOf(field.type));
  // Column by column: each column's own iterator (null where a cell is empty) is far quicker than making an object of every row,
  // which froze the page for seconds on a table of a few million cells (48,842 rows × 108 columns after one-hot encoding).
  const count = table.numRows;
  const vectors = typeof table.getChildAt === "function" && typeof count === "number" ? scales.map((_, i) => table.getChildAt!(i)) : null;
  if (vectors && count !== undefined && vectors.every(Boolean)) {
    const width = scales.length;
    const columnar: unknown[][] = new Array(count);
    for (let r = 0; r < count; r++) columnar[r] = new Array(width);
    for (let c = 0; c < width; c++) {
      const scale = scales[c];
      let r = 0;
      for (const value of vectors[c] as Iterable<unknown>) {
        if (r >= count) break;
        columnar[r++][c] = scale > 0 ? coerceDecimal(value, scale) : coerceCell(value);
      }
      for (; r < count; r++) columnar[r][c] = null;
    }
    return columnar;
  }
  const rows: unknown[][] = [];
  // row is a StructRowProxy — numeric indexing isn't defined on it, only name access and toArray()/toJSON();
  // toArray() preserves column order, matching the schema's.
  for (const row of table) rows.push((row.toArray() as unknown[]).map((value, i) => (scales[i] > 0 ? coerceDecimal(value, scales[i]) : coerceCell(value))));
  return rows;
}

// Wraps one arrow.Table column as the light ColumnVector interface — apache-arrow's own Vector
// type never crosses back out of this function.
function wrapColumn(table: QueryResultTable, index: number): ColumnVector {
  const field = table.schema.fields[index];
  const scale = decimalScaleOf(field.type);
  const vector = table.getChildAt(index);
  if (!vector) {
    return { name: field.name, type: String(field.type), length: table.numRows, get: () => null, isNull: () => true };
  }
  return {
    name: field.name,
    type: String(field.type),
    length: table.numRows,
    get(row: number): unknown {
      return scale > 0 ? coerceDecimal(vector.get(row), scale) : coerceCell(vector.get(row));
    },
    isNull(row: number): boolean {
      return !vector.isValid(row);
    },
  };
}

/** Where an output too big for the engine's heap goes: the browser's origin-private file system. DuckDB writes it from its worker through a synchronous access handle, which Chrome,
 *  Edge, Safari (15.2) and Firefox (111) give a worker but not the page, so the page cannot tell from its own scope whether it works; this writes a one-row file once and looks.
 *  Where it does not (an old browser, a private window with no such storage) the answer is no and the output stays in the engine's memory. Only a yes is remembered. */
let opfsProbe: Promise<boolean> | null = null;
function opfsWorks(db: duckdb.AsyncDuckDB, conn: duckdb.AsyncDuckDBConnection): Promise<boolean> {
  opfsProbe ??= (async () => {
    if (typeof navigator === "undefined" || typeof navigator.storage?.getDirectory !== "function") return false;
    const name = `${DISK_PREFIX}probe-${crypto.randomUUID()}.parquet`;
    let root: FileSystemDirectoryHandle | null = null;
    try {
      root = await navigator.storage.getDirectory();
      await db.registerOPFSFileName(`opfs://${name}`);
      await conn.query(`COPY (SELECT 1 AS a) TO 'opfs://${name}' (FORMAT PARQUET)`);
      return (await (await root.getFileHandle(name)).getFile()).size > 0;
    } catch {
      return false;
    } finally {
      await db.dropFile(`opfs://${name}`).catch(() => undefined);
      await root?.removeEntry(name).catch(() => undefined);
    }
  })().then((ok) => {
    if (!ok) opfsProbe = null;
    return ok;
  });
  return opfsProbe;
}

const DISK_PREFIX = "dlway-export-";
/** A leftover of an export that was closed or crashed mid-way is taken away after this long; one still being written (a big zip takes minutes) is younger. */
const DISK_FILE_STALE_MS = 60 * 60 * 1000;

async function sweepStaleDiskFiles(root: FileSystemDirectoryHandle): Promise<void> {
  const entries = (root as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries();
  for await (const [name, handle] of entries) {
    if (!name.startsWith(DISK_PREFIX) || handle.kind !== "file") continue;
    const modified = (await (handle as FileSystemFileHandle).getFile().catch(() => null))?.lastModified ?? 0;
    if (modified < Date.now() - DISK_FILE_STALE_MS) await root.removeEntry(name).catch(() => undefined);
  }
}

/** Opens a new connection against the shared (lazily-instantiated, then memoized) engine
 *  instance. Instantiation compiles a ~36MB wasm module, so callers should hold onto and reuse
 *  the returned handle rather than creating one per query. */
export async function createEngine(): Promise<EngineHandle> {
  const db = await instantiateDb();
  const conn = await db.connect();

  return {
    async query(sql: string): Promise<EngineQueryResult> {
      const table = await conn.query(sql);
      const columns: EngineColumn[] = table.schema.fields.map((f) => ({
        name: f.name,
        type: String(f.type),
      }));
      return { columns, rowCount: table.numRows, rows: tableRows(table) };
    },
    async queryArrow(sql: string): Promise<ArrowPage> {
      const table = await conn.query(sql);
      const columns = table.schema.fields.map((_field, i) => wrapColumn(table, i));
      return { columns, rowCount: table.numRows };
    },
    async registerFile(name: string, file: File | Blob): Promise<void> {
      await db.registerFileHandle(name, file, duckdb.DuckDBDataProtocol.BROWSER_FILEREADER, true);
    },
    async registerFileURL(name: string, url: string): Promise<void> {
      await db.registerFileURL(name, url, duckdb.DuckDBDataProtocol.HTTP, false);
    },
    async readFile(name: string): Promise<Uint8Array> {
      return db.copyFileToBuffer(name);
    },
    async dropFile(name: string): Promise<void> {
      await db.dropFile(name);
    },
    async diskFile(extension: string): Promise<DiskFile | null> {
      if (!(await opfsWorks(db, conn))) return null;
      try {
        const root = await navigator.storage.getDirectory();
        await sweepStaleDiskFiles(root).catch(() => undefined);
        const name = `${DISK_PREFIX}${crypto.randomUUID()}.${extension.replace(/[^a-z0-9]/gi, "") || "bin"}`;
        await db.registerOPFSFileName(`opfs://${name}`);
        let released = false;
        return {
          sqlName: `opfs://${name}`,
          async blob() {
            return (await root.getFileHandle(name)).getFile();
          },
          async release() {
            if (released) return;
            released = true;
            await db.dropFile(`opfs://${name}`).catch(() => undefined);
            await root.removeEntry(name).catch(() => undefined);
          },
        };
      } catch {
        return null;
      }
    },
    async close(): Promise<void> {
      await conn.close();
    },
  };
}
