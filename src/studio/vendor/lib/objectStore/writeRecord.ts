// Writing to a bucket from a pipeline or an export, so that a write is reconciled, not repeated (W8; the pipelines plan's rule for external writes, §9.4). With no server in the
// way there is no one else to remember what was sent, so two things do:
//  - the object itself: each one is written with metadata naming the write (`dlway-write`: the run and the step, or the export), the writer across runs (`dlway-step`), the run,
//    and a hash of its bytes (`dlway-sha256`);
//  - the project: a record of every write, kept in this browser by project (IndexedDB `kv`), made before the bytes are sent and marked done once the bucket holds them at the size sent.
//
// Before a file is sent, both are asked whether this same step (or export) already put these same bytes there: an earlier run that stopped part-way, a run started again from the
// failed step, a scheduled run whose output did not change. If so the file is left as it is and the step says so, instead of sending it again, numbering a copy, or stopping on a
// name it took itself. A file someone else wrote, or with other bytes, still meets the step's own rule (number it, replace it, or stop).

import { hashBlob } from "@/lib/dataHub/storage/hash";
import { get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { numberedName } from "@/lib/pipelines/portability/folderPath";
import { headObject, putObject } from "./write";
import { ObjectStoreError, type HeadResult, type ObjectStoreRequest } from "./types";

/** Who wrote: a step of a pipeline run, or an export from the library. */
export type WriteSource = { kind: "pipeline"; definitionId: string; nodeId: string; runId: string } | { kind: "export"; jobId: string };

export interface BucketWrite {
  /** `<run>:<step>` for a pipeline, `export:<job>` for an export: the same id the object carries as `dlway-write`. */
  writeId: string;
  projectId: string;
  source: WriteSource;
  connectionId: string;
  connectionName: string;
  bucket: string;
  /** The name the file was meant to have; `key` is where it went (a numbered name when that one was taken). */
  intendedKey: string;
  key: string;
  size: number;
  /** A hash of the bytes (the Data Hub's content hash), the same as the object's `dlway-sha256`. */
  hash: string;
  etag: string | null;
  /** "sending" until the bucket holds it at the size that was sent; a "sending" entry left behind is a write that was cut off. */
  status: "sending" | "written";
  at: number;
}

/** How many writes a project keeps a record of (the oldest go first). */
export const WRITE_RECORD_LIMIT = 5000;
const recordKey = (projectId: string) => `objectStore.writes.${projectId}`;

export const writeIdOf = (source: WriteSource) => (source.kind === "pipeline" ? `${source.runId}:${source.nodeId}` : `export:${source.jobId}`);
/** Who writes, across runs: a pipeline's step (definition and node), or "export". The object carries it as `dlway-step`, so a file another step wrote is not taken for this one's. */
export const writerOf = (source: WriteSource) => (source.kind === "pipeline" ? `${source.definitionId}/${source.nodeId}` : "export");

/** The record of writes of a project, newest last. */
export async function listWrites(projectId: string): Promise<BucketWrite[]> {
  try {
    const row = await idbGet<{ key: string; value: BucketWrite[] }>(await openStudioDb(), "kv", recordKey(projectId));
    return Array.isArray(row?.value) ? row.value : [];
  } catch {
    return [];
  }
}

// writes to the record are made one at a time, so two files of one step cannot lose each other's entry
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

async function saveWrite(entry: BucketWrite): Promise<void> {
  await serial(async () => {
    const list = await listWrites(entry.projectId);
    const at = list.findIndex((w) => w.writeId === entry.writeId && w.key === entry.key);
    const next = at >= 0 ? list.map((w, i) => (i === at ? entry : w)) : [...list, entry];
    await idbPut(await openStudioDb(), "kv", { key: recordKey(entry.projectId), value: next.slice(-WRITE_RECORD_LIMIT) });
  });
}

/** The writes of one pipeline step in one run (what recovery names when the run was cut off). */
export async function writesOfStep(projectId: string, runId: string, nodeId: string): Promise<BucketWrite[]> {
  return (await listWrites(projectId)).filter((w) => w.source.kind === "pipeline" && w.source.runId === runId && w.source.nodeId === nodeId);
}

const sameWriter = (a: WriteSource, b: WriteSource) => (a.kind === "pipeline" && b.kind === "pipeline" ? a.definitionId === b.definitionId && a.nodeId === b.nodeId : a.kind === "export" && b.kind === "export");

export interface SendPlan {
  projectId: string;
  source: WriteSource;
  connectionName: string;
  /** The name the file should have. */
  key: string;
  body: Blob;
  contentType?: string;
  /** A name that is taken by something this writer did not put there: number the new file, replace the old one, or stop. */
  onExisting: "rename" | "replace" | "fail";
  onProgress?: (sent: number, total: number) => void;
}

export interface SendOutcome {
  key: string;
  bytes: number;
  /** "reconciled": the bucket already held these bytes from this same step or export, so nothing was sent. */
  outcome: "written" | "replaced" | "renamed" | "reconciled";
  /** For a reconciled file: which earlier write put it there. */
  earlier?: string;
}

/** Whether the object at a key is the one this writer already put there with these bytes. */
function isOurs(there: HeadResult | null, size: number, hash: string, writer: string, recorded: BucketWrite | undefined): boolean {
  if (!there || there.size !== size) return false;
  const meta = there.metadata ?? {};
  // the object says so itself (its metadata is readable: Azure, Google, and S3 when its CORS rule exposes it)
  if (meta["dlway-sha256"]) return meta["dlway-sha256"] === hash && meta["dlway-step"] === writer;
  // otherwise the project's record does, and the object is still the one recorded
  return !!recorded && (recorded.etag === null || there.etag === null || recorded.etag === there.etag);
}

/**
 * Whether this writer already put these same bytes in the bucket under this name (or the numbered name it went to): where the record says it went, or under the name itself.
 * Null when it did not. A "sending" entry whose object turns out to be whole is marked written.
 */
export async function sentBefore(
  request: ObjectStoreRequest,
  plan: Pick<SendPlan, "projectId" | "source" | "key" | "body" | "onExisting">,
  hash?: string,
  heads: Map<string, HeadResult | null> = new Map(),
): Promise<SendOutcome | null> {
  const { connection } = request;
  const digest = hash ?? (await hashBlob(plan.body));
  const earlier = (await listWrites(plan.projectId))
    .filter((w) => w.connectionId === connection.id && w.bucket === connection.bucket && w.intendedKey === plan.key && w.hash === digest && sameWriter(w.source, plan.source))
    .reverse();
  // a writer that numbers its files may have put these bytes under a numbered name; one that replaces or stops only ever writes the name itself
  const candidates = plan.onExisting === "rename" ? [...new Set([...earlier.map((w) => w.key), plan.key])] : [plan.key];
  for (const candidate of candidates) {
    if (!heads.has(candidate)) heads.set(candidate, await headObject(request, candidate));
    const there = heads.get(candidate) ?? null;
    const recorded = earlier.find((w) => w.key === candidate);
    if (isOurs(there, plan.body.size, digest, writerOf(plan.source), recorded)) {
      if (recorded?.status === "sending") await saveWrite({ ...recorded, status: "written", etag: there?.etag ?? recorded.etag });
      return { key: candidate, bytes: plan.body.size, outcome: "reconciled", earlier: there?.metadata?.["dlway-write"] ?? recorded?.writeId };
    }
  }
  return null;
}

/** Sends one file, reconciling it with what this writer already put in the bucket. Throws an ObjectStoreError ("exists") when the name is taken and the rule is to stop. */
export async function sendFile(request: ObjectStoreRequest, plan: SendPlan): Promise<SendOutcome> {
  const { connection } = request;
  const hash = await hashBlob(plan.body);
  const writeId = writeIdOf(plan.source);

  // 1. the same bytes, already there from this writer (each name is asked about once)
  const heads = new Map<string, HeadResult | null>();
  const already = await sentBefore(request, plan, hash, heads);
  if (already) return already;

  // 2. a name that is taken by something else: the step's own rule
  let key = plan.key;
  let outcome: SendOutcome["outcome"] = "written";
  const taken = heads.has(key) ? heads.get(key) : await headObject(request, key);
  if (taken) {
    if (plan.onExisting === "fail") throw new ObjectStoreError("exists", `${key} is already in “${plan.connectionName}”.`);
    if (plan.onExisting === "replace") outcome = "replaced";
    else {
      outcome = "renamed";
      const slash = key.lastIndexOf("/");
      for (let n = 2; ; n++) {
        key = `${plan.key.slice(0, slash + 1)}${numberedName(plan.key.slice(slash + 1), n)}`;
        if (!(await headObject(request, key))) break;
        if (n > 999) throw new ObjectStoreError("other", `Could not find a free name for ${plan.key} in “${plan.connectionName}”.`);
      }
    }
  }

  // 3. recorded before it is sent (so a run cut off mid-send leaves a trace), sent with its metadata, checked, recorded as done
  const entry: BucketWrite = { writeId, projectId: plan.projectId, source: plan.source, connectionId: connection.id, connectionName: plan.connectionName, bucket: connection.bucket, intendedKey: plan.key, key, size: plan.body.size, hash, etag: null, status: "sending", at: Date.now() };
  await saveWrite(entry);
  const metadata: Record<string, string> = { "dlway-write": writeId, "dlway-step": writerOf(plan.source), "dlway-sha256": hash, ...(plan.source.kind === "pipeline" ? { "dlway-run": plan.source.runId } : {}) };
  const sent = await putObject(request, key, plan.body, { contentType: plan.contentType, createOnly: outcome !== "replaced", metadata, onProgress: plan.onProgress });
  const there = await headObject(request, key);
  if (!there) throw new ObjectStoreError("other", `${key} was sent but the bucket does not list it afterwards.`);
  if (there.size !== sent.size) throw new ObjectStoreError("other", `${key} was sent as ${sent.size.toLocaleString()} bytes but the bucket holds ${there.size.toLocaleString()}.`);
  await saveWrite({ ...entry, status: "written", etag: there.etag ?? sent.etag, at: Date.now() });
  return { key, bytes: sent.size, outcome };
}
