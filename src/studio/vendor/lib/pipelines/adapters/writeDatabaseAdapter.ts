// Writes the connected rows into a table of one of your saved database connections. The only step that changes something OUTSIDE this project, so it is built around not doing that by
// accident:
//
//  - It asks DLWAY's server, which holds the connection's password (the browser never does) and which decides whether the connection allows pipeline writes at all, to which tables, how
//    many rows, and what the write has to be approved with. Writing is OFF on every connection until you turn it on (Data Hub → Database connections → Pipeline writes), in one of
//    five modes: off, ask each time, type the table's name, dry run first, or auto for listed tables.
//  - The server answers "this needs a click / the table's name / a dry run" and this step gets it from you — a dialog while you are here — and sends the write again with it. A run
//    that nobody started by hand (a schedule) can't be asked, so against a connection that asks it fails and says why; only "auto" writes unattended.
//  - A write is ONE transaction: every row or none. A dry run does the same and rolls it back, so what it reports is what applying will do — and the server only applies exactly those
//    rows afterwards.
//  - The write carries the run and step as its id. If the reply is lost, the server's record says whether it landed; a write that was started and never reported is NOT repeated.
//  - It is never retried automatically, and never reused from a cache: running it again writes again.
//
// What it passes on is the connected dataset, unchanged, so steps after it (refresh a dashboard) wait for the write. Honest limits: Postgres, MySQL and SQL Server only; the table has to
// exist (it is never created) and its columns are matched by name; an upsert's key has to be a primary key or unique index; up to the connection's row limit (20,000 by default, 200,000
// at most) in one write; checked against real Postgres 16 and MySQL 8.4 (SQL Server's statements are tested as text only).

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { MAX_WRITE_CELLS, type WriteApproval, type WriteRequirement } from "@/lib/database/write/policy";
import type { WriteCounts } from "@/lib/database/write/log";
import { loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { describeWrite, frameToWriteRows, writeIdFor, writeSettingsProblem, writeTableLabel, type WriteTableRef } from "../data/databaseWrite";
import { getRun } from "../runs/store";
import { getWriteApprovalHandler, type WriteApprovalHandler } from "../runtime/writeApprovals";
import { writeDatabaseAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import type { WriteKind } from "@/lib/database/write/policy";

export interface WriteDatabaseAdapterConfig {
  projectId: string;
  /** The saved connection to write to. */
  connectionId: string;
  /** Its name, for showing — the id is what identifies it. */
  connectionName?: string;
  table: WriteTableRef;
  kind: WriteKind;
  /** For an upsert: the columns that say which rows are the same row. */
  keyColumns?: string[];
}

export interface WriteReply {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
}
/** Sends a write to the server. A seam so tests can stand in for it; the default talks to /api/studio/database/connections/<id>/write. */
export type DatabaseWriter = (connectionId: string, body: unknown) => Promise<WriteReply>;
/** Asks the server what became of a write id. Null: the server has no record of it. */
export type WriteStatusReader = (connectionId: string, writeId: string) => Promise<{ status: string; counts?: WriteCounts } | null>;

async function defaultToken(): Promise<string | null> {
  const { useAccountStore } = await import("@/lib/account-store");
  return useAccountStore.getState().getValidToken();
}

function defaultWriter(token: string): DatabaseWriter {
  return async (connectionId, body) => {
    const res = await fetch(`/api/studio/database/connections/${encodeURIComponent(connectionId)}/write`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { ok: res.ok, status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  };
}

function defaultStatusReader(token: string): WriteStatusReader {
  return async (connectionId, writeId) => {
    const res = await fetch(`/api/studio/database/connections/${encodeURIComponent(connectionId)}/writes?writeId=${encodeURIComponent(writeId)}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`the server answered ${res.status}`);
    const body = (await res.json().catch(() => ({}))) as { write?: { status?: string; counts?: WriteCounts } | null };
    return body.write?.status ? { status: body.write.status, counts: body.write.counts } : null;
  };
}

/** Whether somebody started this run by hand and is there to be asked: not a scheduled or triggered run, nor one nested inside one. */
export async function isRunAttended(runId: string, depth = 0): Promise<boolean> {
  if (depth > 10) return false;
  const run = await getRun(runId);
  const trigger = run?.triggerContext as { kind?: unknown; scheduled?: unknown; parentRunId?: unknown } | undefined;
  if (!trigger) return true;
  if (trigger.scheduled === true) return false;
  if (trigger.kind === "nested" && typeof trigger.parentRunId === "string") return isRunAttended(trigger.parentRunId, depth + 1);
  return true;
}

const message = (body: Record<string, unknown>, fallback: string): string => (typeof body.error === "string" && body.error ? body.error : fallback);

export const writeDatabaseAdapter: OperationAdapter<WriteDatabaseAdapterConfig> = {
  operationId: "data.writeDatabase",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [{ name: "data", kind: "Dataset", required: true }],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "external-write",
  // The rows are read through the engine (the dataset is a file); the write itself is the server's.
  usesEngine: true,
  capabilities: {
    // A write already sent can't be taken back by stopping the run; waiting for an answer can (the signal is passed to the question).
    cancellation: false,
    resume: false,
    batching: false,
    // Never repeated automatically: running it again writes again.
    retries: false,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: WriteDatabaseAdapterConfig): Promise<ValidateResult> {
    const parsed = writeDatabaseAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<WriteDatabaseAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const problem = writeSettingsProblem(config);
    if (problem) return fail(problem);
    const services = ctx.runtimeServices ?? {};
    const engine = services.engine as EngineHandle | undefined;
    if (!engine) return fail("The data engine isn't available, so the rows can't be read.");

    const token = await ((services.getAccountToken as (() => Promise<string | null>) | undefined) ?? defaultToken)();
    if (!token) return fail("Sign in to DLWAY to write to a database. It uses the connection saved under your account.");
    const send = (services.databaseWrite as DatabaseWriter | undefined) ?? defaultWriter(token);
    const readStatus = (services.databaseWriteStatus as WriteStatusReader | undefined) ?? defaultStatusReader(token);

    const loaded = await loadVersionFrame({ projectId: config.projectId, ref: ctx.inputs.data, engine, tableName: `pipe-dbwrite-${ctx.runId}-${ctx.nodeId}`, label: 'The "data" input' });
    if (!loaded.ok) return fail(loaded.message);
    const { df } = loaded;
    const table = writeTableLabel(config.table);
    const where = `${config.connectionName?.trim() || "The database"}: ${table}`;
    const passOn = (note: string, replaced = false): ExecuteResult => {
      const input = ctx.inputs.data;
      return {
        ok: true,
        outputs: { output: { ...input, producedByOperationId: "data.writeDatabase", label: replaced ? `${input.label ?? ""} (written)`.trim() : (input.label ?? "") } satisfies ArtifactReference },
        diagnostics: [note],
        note,
      };
    };

    if (df.rowCount === 0) {
      // Replacing a table with nothing would empty it — not something a step that found no rows should do by itself.
      if (config.kind === "replace") return fail(`There are no rows to write, and replacing ${table} with nothing would empty it. If you want the table emptied, do it in the database.`);
      return passOn(`No rows to write to ${where}, nothing was sent.`);
    }
    if (df.rowCount > ML_MAX_ROWS) return fail(`The ${df.rowCount.toLocaleString()} rows are more than a write can carry (${ML_MAX_ROWS.toLocaleString()}).`);

    if (df.rowCount * df.columns.length > MAX_WRITE_CELLS) {
      return fail(
        `The dataset has ${(df.rowCount * df.columns.length).toLocaleString()} values (${df.rowCount.toLocaleString()} rows × ${df.columns.length.toLocaleString()} columns); one write can carry up to ${MAX_WRITE_CELLS.toLocaleString()}. Write fewer columns (select them in an earlier step) or fewer rows.`,
      );
    }
    const { columns, rows } = frameToWriteRows(df);
    const writeId = writeIdFor(ctx.runId, ctx.nodeId);
    const body = {
      table: { ...(config.table.schema ? { schema: config.table.schema } : {}), name: config.table.name },
      kind: config.kind,
      ...(config.kind === "upsert" ? { keyColumns: (config.keyColumns ?? []).map((c) => c.trim()).filter(Boolean) } : {}),
      columns,
      rows,
      writeId,
    };

    let approval: WriteApproval | undefined;
    // The write, with whatever approval it has gathered so far. If the reply is lost, the server's record says whether it landed.
    const attempt = async (patch: Record<string, unknown>): Promise<WriteReply | { lost: string }> => {
      try {
        return await send(config.connectionId, { ...body, dryRun: false, ...patch, ...(approval ? { approval } : {}) });
      } catch (err) {
        return { lost: err instanceof Error ? err.message : String(err) };
      }
    };

    for (let round = 0; round < 4; round++) {
      const reply = await attempt({});
      if ("lost" in reply) {
        let known: Awaited<ReturnType<WriteStatusReader>> | "unreachable";
        try {
          known = await readStatus(config.connectionId, writeId);
        } catch {
          known = "unreachable";
        }
        if (known && known !== "unreachable" && known.status === "applied" && known.counts)
          return passOn(`${describeWrite(config.kind, known.counts, where)} (the reply was lost, but the server's record shows it landed)`);
        if (known === null) return fail(`The connection dropped before the server answered (${reply.lost}), and the server has no record of this write. Nothing was written. Run the pipeline again.`);
        if (known !== "unreachable")
          return fail(
            `The connection dropped before the server answered (${reply.lost}), and the server's record shows the write as "${known.status}" rather than finished, so it isn't known whether the rows landed. Look at ${table} before running again. This write is not repeated automatically.`,
          );
        return fail(
          `The connection dropped before the server answered (${reply.lost}), and it couldn't be checked whether the rows landed. Look at ${table} before running again. This write is not repeated automatically.`,
        );
      }
      if (reply.ok) {
        const result = reply.body.result as { status?: string; counts?: WriteCounts; replayed?: boolean } | undefined;
        if (!result?.counts) return fail("The server's answer to the write wasn't understood. Look at the table before running again.");
        const note = `${describeWrite(config.kind, result.counts, where)} All in one transaction.${result.replayed ? " (This run had already written these rows.)" : ""}`;
        return passOn(note, true);
      }

      const needs = reply.status === 409 ? (reply.body.needs as WriteRequirement | undefined) : undefined;
      if (!needs) return fail(message(reply.body, `The server answered ${reply.status}.`));

      // The server wants evidence. Somebody has to be there to give it.
      const ask: WriteApprovalHandler | null = (services.requestWriteApproval as WriteApprovalHandler | undefined) ?? getWriteApprovalHandler();
      if (!ask || !(await isRunAttended(ctx.runId))) {
        return fail(
          `${where} needs your approval before a pipeline writes to it (${needs === "dryrun" ? "a dry run first" : needs === "typed" ? "typing the table's name" : "a click"}), and nobody is here to give it, a scheduled run can't be asked. Run it by hand, or set the connection's write mode to Auto for this table.`,
        );
      }
      const confirmationText = typeof reply.body.confirmationText === "string" ? reply.body.confirmationText : table;
      let preview: WriteCounts | undefined;
      if (needs === "dryrun") {
        const previewReply = await attempt({ dryRun: true });
        if ("lost" in previewReply) return fail(`The preview couldn't be made: ${previewReply.lost}`);
        const previewResult = previewReply.body.result as { counts?: WriteCounts; fingerprint?: string } | undefined;
        if (!previewReply.ok || !previewResult?.counts || !previewResult.fingerprint) return fail(message(previewReply.body, "The preview couldn't be made."));
        preview = previewResult.counts;
        approval = { kind: "dryrun", fingerprint: previewResult.fingerprint };
      }
      const answer = await ask(
        {
          requirement: needs,
          connectionName: config.connectionName?.trim() || "database",
          table: confirmationText,
          kind: config.kind,
          rows: rows.length,
          confirmationText,
          ...(preview ? { preview } : {}),
        },
        ctx.cancellationSignal,
      );
      if (!answer.approved) return fail(`The write to ${where} wasn't approved, so nothing was written.`);
      if (needs === "typed") approval = { kind: "typed", typed: answer.typed ?? "" };
      else if (needs === "ask") approval = { kind: "ask" };
    }
    return fail(`The server kept asking for approval of the write to ${where}, so it was stopped. Nothing was written.`);
  },
};
