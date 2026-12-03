// Reads a table of one of your saved database connections and publishes it as the next version of a dataset — a snapshot that
// refreshes itself. It asks DLWAY's own server (which holds the connection's password; it never reaches the browser) for the
// rows, a page at a time, and compares the rows' content with what the last SUCCESSFUL run delivered: unchanged rows add no
// version and, by default, end the step without an output so what depends on it is skipped.
//
// Two ways to read, chosen in the step's settings:
//   · Whole table (the default): every run reads every row, up to the row limit.
//   · Only what changed: the step remembers the highest value of a growing column (an updated-at, an id) among the rows it read, and the
//     next run asks the database only for rows from a little before that (the "overlap" window, for rows that arrive late). The position moves
//     only when the whole run succeeds, so a run that is interrupted leaves it where it was and the next run reads those rows again — at
//     least once, never lost. Put Upsert rows after it to merge the rows read twice.
//
// Pages are read IN KEY ORDER (the table's primary key, or key columns chosen in the settings): each page starts exactly after the last row
// of the one before, and stops at the highest key there was when the reading began. A row added, or deleted, while the table is being read
// can no longer shift the pages and be missed or read twice. A table with no key falls back to paging by position, and the run says so.
//
// Honest limits: you have to be signed in to DLWAY with the connection saved under your account (the same connections Data Hub uses); it
// reads up to the row limit and REFUSES a table with more rows than the limit rather than publishing part of it; values arrive as text and
// numbers, so dates and decimals are text; a row UPDATED while it is being read can come through as it was before or after the change (key
// order protects against rows coming and going, not against edits); only Postgres, MySQL, SQL Server and MongoDB read in key order or incrementally;
// rows whose growing column is empty are read the first time only; deletions are never passed on; it runs in the browser, so nothing runs
// while Studio is closed. Checked against a real Postgres (PGlite over its wire protocol); the MySQL and SQL Server queries are tested as
// text only.

import { hashBlob } from "@/lib/dataHub/storage/hash";
import { dfFromRecords } from "@/lib/ml/preprocessing/types";
import { deliverFrame, deliverUnchanged } from "../data/deliverFile";
import { DATABASE_PAGE_ROWS, DEFAULT_DATABASE_ROWS, MAX_DATABASE_ROWS, databaseSettingsProblem, databaseSignature, tableLabel, type DatabaseIncremental, type DatabaseTableRef } from "../data/databaseRef";
import { compareWatermark, maxWatermark, shiftWatermark, type WatermarkValue } from "../data/databaseWatermark";
import { lastCommittedWatermark } from "../runs/watermark";
import { refreshDatabaseAdapterConfigSchema } from "../schemas";
import type { DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface RefreshDatabaseAdapterConfig {
  projectId: string;
  /** The saved connection to read from. */
  connectionId: string;
  /** Its name, for showing — the id is what identifies it. */
  connectionName?: string;
  table: DatabaseTableRef;
  /** The most rows to read; a table with more fails the step. Defaults to 100,000. */
  maxRows?: number;
  /** What to do when the rows are the same as the last successful run delivered: end without an output (the default), or hand on that version. */
  whenUnchanged?: "skip" | "pass";
  /** Raised by "refresh again": a different number is a different reading, so the next run publishes even if the rows are the same. */
  restartToken?: number;
  /** The columns that identify a row, to read in order by. Omitted: the table's primary key. */
  keyColumns?: string[];
  /** Read only the rows past where the last successful run got to. Omitted: the whole table, every run. */
  incremental?: DatabaseIncremental;
  /** Where the data goes; defaults to a dedicated dataset for this step. */
  output?: DatasetOutputPolicy;
}

/** The engines whose server reads in key order and by a growing column (see the batch route). */
const KEY_ORDER_ENGINES = new Set(["postgres", "redshift", "mysql", "mssql", "mongodb"]);

async function defaultToken(): Promise<string | null> {
  const { useAccountStore } = await import("@/lib/account-store");
  return useAccountStore.getState().getValidToken();
}

interface BatchBody {
  records?: Record<string, unknown>[];
  nextOffset?: number | null;
  error?: string;
  paging?: { consistency?: "key" | "offset"; keyColumns?: string[]; nextAfter?: (string | number)[] | null; upTo?: (string | number)[] | null } | null;
}

export const refreshDatabaseAdapter: OperationAdapter<RefreshDatabaseAdapterConfig> = {
  operationId: "data.refreshDatabase",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  // The rows come from the server and are published as they are: nothing here needs DuckDB.
  usesEngine: false,
  control: { role: "optional" },
  capabilities: {
    cancellation: true,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    // What it returns depends on what the table holds right now.
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: RefreshDatabaseAdapterConfig): Promise<ValidateResult> {
    const parsed = refreshDatabaseAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<RefreshDatabaseAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const problem = databaseSettingsProblem(config);
    if (problem) return fail(problem);
    const signal = ctx.cancellationSignal;
    const getToken = (ctx.runtimeServices?.getAccountToken as (() => Promise<string | null>) | undefined) ?? defaultToken;
    const account = await getToken();
    if (!account) return fail("Sign in to DLWAY to read from a database. It uses the connection saved under your account.");

    const label = tableLabel(config.table);
    const source = `${config.connectionName?.trim() || "The database"}: ${label}`;
    const maxRows = Math.min(config.maxRows ?? DEFAULT_DATABASE_ROWS, MAX_DATABASE_ROWS);
    const incremental = config.incremental;
    const keyColumns = config.keyColumns?.length ? config.keyColumns : undefined;

    // Where the last successful run got to; an incremental read starts from it, less the overlap window.
    const signature = databaseSignature(config);
    const mark = await lastCommittedWatermark(config.projectId, ctx.definitionId, ctx.nodeId, ctx.runId);
    const sameSettings = !!mark && mark.signature === signature;
    let since: WatermarkValue | undefined;
    if (incremental && sameSettings && mark?.position && mark.position.column === incremental.column) since = shiftWatermark(mark.position.value, incremental.overlap ?? 0);

    const post = async (url: string, body: unknown, bearer?: string): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> => {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body), signal });
      return { ok: res.ok, status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
    };

    // A short-lived key for reading this table, issued to the signed-in account.
    const { engine, kind, database, schema, name, displayName } = config.table;
    const issue = async (): Promise<{ ok: true; token: string } | { ok: false; message: string }> => {
      const res = await post("/api/studio/database/datasets/token", { connectionId: config.connectionId, tableRef: { engine, kind, database, schema, name, displayName }, previewLimit: 1 }, account);
      const token = res.body.token;
      if (!res.ok || typeof token !== "string") return { ok: false, message: `Couldn't open ${label}: ${typeof res.body.error === "string" ? res.body.error : `the server answered ${res.status}`}` };
      return { ok: true, token };
    };

    const records: Record<string, unknown>[] = [];
    let consistency: "key" | "offset" = "offset";
    let keyUsed: string[] = [];
    try {
      let issued = await issue();
      if (!issued.ok) return fail(issued.message);
      let token = issued.token;
      let reissued = false;
      let offset = 0;
      let after: (string | number)[] | undefined;
      let upTo: (string | number)[] | undefined;
      for (;;) {
        if (signal?.aborted) return fail("Cancelled.");
        // One row more than allowed, so a table over the limit is noticed rather than clipped.
        const limit = Math.min(DATABASE_PAGE_ROWS, maxRows + 1 - records.length);
        const res = await post("/api/studio/database/datasets/batch", {
          token,
          limit,
          offset,
          format: "json",
          // Always asked for in key order; a table with no key (or an engine that can't) answers by position, and the answer says which.
          keyset: { ...(keyColumns ? { columns: keyColumns } : {}), ...(after ? { after } : {}), ...(upTo ? { upTo } : {}) },
          ...(incremental ? { incremental: { column: incremental.column, ...(since !== undefined ? { since } : {}) } } : {}),
        });
        if (res.status === 401 && !reissued) {
          // The key expired mid-read (they last a few minutes): get a fresh one and carry on from the same place.
          reissued = true;
          issued = await issue();
          if (!issued.ok) return fail(issued.message);
          token = issued.token;
          continue;
        }
        const body = res.body as BatchBody;
        if (!res.ok || !Array.isArray(body.records)) return fail(`Couldn't read ${label} after ${records.length.toLocaleString()} row(s): ${body.error ?? `the server answered ${res.status}`}`);
        records.push(...body.records);
        if (records.length > maxRows) {
          return fail(
            `${incremental && since !== undefined ? `More than ${maxRows.toLocaleString()} rows of ${label} changed since the last run` : `${label} has more than ${maxRows.toLocaleString()} rows`}, so it was not read (a partial copy would look complete). Raise the row limit (up to 500,000)${incremental ? "" : " or read a smaller table or view"}.`,
          );
        }
        ctx.onProgress?.(null, `Reading ${label}: ${records.length.toLocaleString()} row(s)…`);
        if (body.paging?.consistency === "key") {
          consistency = "key";
          keyUsed = body.paging.keyColumns ?? keyUsed;
          upTo = body.paging.upTo ?? upTo;
          if (!body.paging.nextAfter) break;
          after = body.paging.nextAfter;
        } else {
          if (body.nextOffset === null || body.nextOffset === undefined) break;
          offset = body.nextOffset;
        }
      }
    } catch (err) {
      if (signal?.aborted) return fail("Cancelled.");
      return fail(`Couldn't read ${label}: ${err instanceof Error ? err.message : String(err)}`);
    }

    // How the rows were read. A table read by position can have lost or repeated rows while it was being read: that is a warning, so the run ends
    // "succeeded with warnings" and the person sees it, rather than a line in a log.
    const readNote = consistency === "key" ? `Read in key order (${keyUsed.join(", ")}), up to the highest key there was when the reading began.` : null;
    const warnings: string[] = [];
    if (consistency === "offset") {
      const canReadInOrder = KEY_ORDER_ENGINES.has(config.table.engine);
      warnings.push(
        canReadInOrder
          ? `${label} was read by position: it has no primary key. Rows written while it was being read can be missed or read twice${keyColumns ? "" : ", choose key columns in this step's settings to read in order"}.`
          : `${label} was read by position, which is all a ${config.table.engine} connection offers here. Rows written while it was being read can be missed or read twice.`,
      );
    }
    /** What the step hands back, with how it read the rows added to it. */
    const finished = (result: ExecuteResult, own?: { note?: string }): ExecuteResult => ({
      ...result,
      ...(own?.note ?? result.note ? { note: [own?.note ?? result.note, readNote].filter(Boolean).join(" ") } : {}),
      ...(warnings.length > 0 ? { warnings: [...(result.warnings ?? []), ...warnings] } : {}),
    });

    if (records.length === 0) {
      if (incremental && mark && sameSettings) {
        const quiet = await deliverUnchanged(ctx, { operationId: "data.refreshDatabase", source, mark });
        return finished(quiet, { note: `Nothing in ${label} is newer than the last run${since !== undefined ? ` (read from ${String(since)})` : ""}.` });
      }
      return fail(`${label} has no rows.`);
    }

    // The new position: the highest value of the growing column among the rows read.
    let position: { column: string; value: WatermarkValue } | undefined;
    const notes = readNote ? [readNote] : [];
    if (incremental) {
      const reading = maxWatermark(records, incremental.column);
      if (!reading.ok) return fail(reading.message);
      const value = reading.value ?? (mark?.position?.column === incremental.column ? mark.position.value : undefined);
      if (value === undefined) return fail(`Every row of ${label} has an empty “${incremental.column}”, so there is no position to read on from.`);
      position = { column: incremental.column, value };
      if (reading.skipped > 0) warnings.push(`${reading.skipped.toLocaleString()} row(s) have an empty “${incremental.column}” and are only read when the whole table is, never as new rows.`);
    }

    // The same rows as the last delivery, in whatever order the server sent them.
    const hashOf = (rows: Record<string, unknown>[]) => hashBlob(new Blob([rows.map((r) => JSON.stringify(r)).sort().join("\n")]));
    const rowsHash = await hashOf(records);
    if (mark && sameSettings && mark.contentHash === rowsHash) return finished(await deliverUnchanged(ctx, { operationId: "data.refreshDatabase", source, mark }));
    // An incremental step remembers the rows the NEXT read will start with again (those from its overlap window on): if nothing new arrives, that is
    // exactly what it reads, and it is the same as this.
    let contentHash = rowsHash;
    if (position && incremental) {
      const from = shiftWatermark(position.value, incremental.overlap ?? 0);
      contentHash = await hashOf(records.filter((r) => { const v = r[incremental.column]; return (typeof v === "number" || typeof v === "string") && v !== "" && compareWatermark(v, from) >= 0; }));
    }

    const result = await deliverFrame(ctx, {
      operationId: "data.refreshDatabase",
      source,
      versionLabel: incremental ? `Changed rows from ${source}` : `From ${source}`,
      df: dfFromRecords(records),
      defaultName: config.table.name,
      why: !mark ? "First refresh" : !sameSettings ? "Settings changed" : incremental ? "New and changed rows" : "The table changed",
      watermark: { signature, contentHash, ...(position ? { position } : {}) },
      diagnostics: notes,
      // Only the rows past the position are not the table: nothing downstream may treat a missing row as a deleted one.
      completeness: incremental ? "unknown" : "full",
    });
    return finished(result);
  },
};
