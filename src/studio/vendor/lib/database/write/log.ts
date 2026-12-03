// The record of what pipelines did to a database. Three jobs, none of which a transaction alone can do:
//
//  - Audit. Every attempt — previewed, applied, failed — is written down with who, where, what kind of write, how many rows and which approval it came with.
//  - Replays. A write carries an id (the run and the step). If the browser loses the connection mid-request and asks again with the same id, the answer is what happened, not
//    a second write. A write that was started and never reported back is NOT replayed: nobody knows whether it landed, so it says so and refuses.
//  - Dry runs. The server remembers that exactly these rows were previewed, so "apply what I saw" can be checked rather than trusted.

import type { WriteApproval, WriteKind, WriteMode } from "./policy";

export interface WriteCounts {
  rows: number;
  inserted: number;
  updated: number;
  deleted: number;
  /** Rows dropped before writing because another row in the same write had the same key (the later one wins). */
  duplicatesDropped: number;
}

export type WriteLogStatus = "started" | "applied" | "dryrun" | "failed";

export interface WriteLogEntry {
  userId: string;
  connectionId: string;
  /** Null for a dry run: previews aren't replayed. */
  writeId: string | null;
  dryRun: boolean;
  /** schema.table, as it was named. */
  table: string;
  kind: WriteKind;
  /** The connection's write mode when this happened. */
  mode: WriteMode;
  approval: WriteApproval["kind"] | "none";
  fingerprint: string;
  rows: number;
  status: WriteLogStatus;
  counts?: WriteCounts;
  error?: string;
  createdAt: number;
  finishedAt?: number;
}

export interface WriteLogStore {
  /** The write with this id that was started (applied, failed or unfinished), if any. Dry runs are not found by id. */
  findWrite(connectionId: string, writeId: string): Promise<WriteLogEntry | null>;
  /** Records that a write is starting. False when another attempt with the same id is already applied or unfinished; a failed one is replaced. */
  start(entry: WriteLogEntry): Promise<boolean>;
  finish(connectionId: string, writeId: string, patch: Pick<WriteLogEntry, "status" | "counts" | "error" | "finishedAt">): Promise<void>;
  recordDryRun(entry: WriteLogEntry): Promise<void>;
  /** A dry run of exactly this write, made by this user on this connection since `sinceMs`. */
  findDryRun(userId: string, connectionId: string, fingerprint: string, sinceMs: number): Promise<WriteLogEntry | null>;
  recent(userId: string, connectionId: string, limit: number): Promise<WriteLogEntry[]>;
}

/** A log held in memory: for tests, and the reference for what the real one does. */
export function createMemoryWriteLog(): WriteLogStore & { entries: WriteLogEntry[] } {
  const entries: WriteLogEntry[] = [];
  return {
    entries,
    async findWrite(connectionId, writeId) {
      return entries.find((e) => !e.dryRun && e.connectionId === connectionId && e.writeId === writeId) ?? null;
    },
    async start(entry) {
      const existing = entries.findIndex((e) => !e.dryRun && e.connectionId === entry.connectionId && e.writeId === entry.writeId);
      if (existing >= 0) {
        if (entries[existing].status !== "failed") return false;
        entries[existing] = { ...entry };
        return true;
      }
      entries.push({ ...entry });
      return true;
    },
    async finish(connectionId, writeId, patch) {
      const entry = entries.find((e) => !e.dryRun && e.connectionId === connectionId && e.writeId === writeId);
      if (entry) Object.assign(entry, patch);
    },
    async recordDryRun(entry) {
      entries.push({ ...entry });
    },
    async findDryRun(userId, connectionId, fingerprint, sinceMs) {
      return entries.find((e) => e.dryRun && e.status === "dryrun" && e.userId === userId && e.connectionId === connectionId && e.fingerprint === fingerprint && e.createdAt >= sinceMs) ?? null;
    },
    async recent(userId, connectionId, limit) {
      return entries
        .filter((e) => e.userId === userId && e.connectionId === connectionId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit);
    },
  };
}
