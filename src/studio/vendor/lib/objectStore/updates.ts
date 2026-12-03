// Keeping a bucket dataset current (W7). "Check" lists the bucket again and compares it with what the dataset recorded at import (each object's key, size and ETag): which files were
// added under a folder that was taken whole, which changed, which were removed. Nothing polls; the person asks. "Pull" makes the next version of the dataset: objects whose key, size and
// ETag are unchanged keep the bytes already stored, so only what changed crosses the network.
//
// A dataset made of one file gets the new file as its new version, read with the settings detected for it (the parse options chosen at the first import are not kept with a version).

import { createByteReporter } from "@/lib/jobs/throughput";
import type { JobContext } from "@/lib/jobs/types";
import { detectFileFormat } from "@/lib/dataHub/formats/detectFile";
import type { BucketObjectRef, BucketRef } from "@/lib/dataHub/model/types";
import { addSyncedVersion } from "@/lib/dataHub/remoteSync";
import { getBlobByHash, putBlob, releaseBlob } from "@/lib/dataHub/storage/opfs";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { listAll, listObjects } from "./client";
import { requestForConnection } from "./connections";
import { pageThrough } from "./http";
import { pathWithin } from "./importJob";
import { openRangedStream } from "./rangedReader";
import { ObjectStoreError, type ObjectEntry, type ObjectStoreRequest } from "./types";

export interface BucketDiff {
  /** New files under a folder that was taken whole. */
  added: (ObjectEntry & { path: string })[];
  /** Files whose size or ETag is not what was recorded. */
  changed: (ObjectEntry & { path: string })[];
  /** Files recorded at import that are no longer in the bucket. */
  removed: BucketObjectRef[];
  unchanged: BucketObjectRef[];
  /** What a pull would download. */
  bytesToFetch: number;
}

const differs = (recorded: BucketObjectRef, listed: ObjectEntry) => recorded.size !== listed.size || (!!recorded.etag && !!listed.etag && recorded.etag !== listed.etag);

/** Compares what a listing found with what the dataset recorded. Pure. */
export function diffBucket(ref: Pick<BucketRef, "objects" | "prefix" | "folders">, listed: ObjectEntry[]): BucketDiff {
  const found = new Map(listed.map((o) => [o.key, o]));
  const tracked = new Set(ref.objects.map((o) => o.key));
  const watched = ref.folders ?? [];
  const changed: BucketDiff["changed"] = [];
  const removed: BucketObjectRef[] = [];
  const unchanged: BucketObjectRef[] = [];
  for (const recorded of ref.objects) {
    const now = found.get(recorded.key);
    if (!now) removed.push(recorded);
    else if (differs(recorded, now)) changed.push({ ...now, path: recorded.path });
    else unchanged.push(recorded);
  }
  const added = listed
    .filter((o) => !tracked.has(o.key) && watched.some((folder) => o.key.startsWith(folder)))
    .map((o) => ({ ...o, path: pathWithin(o.key, ref.prefix) }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const bytesToFetch = [...added, ...changed].reduce((sum, o) => sum + o.size, 0);
  return { added, changed, removed, unchanged, bytesToFetch };
}

/** Whether a check found anything to pull. */
export const hasChanges = (diff: BucketDiff) => diff.added.length + diff.changed.length + diff.removed.length > 0;

/**
 * Lists what the dataset depends on, as few requests as it takes: each folder taken whole (everything under it), and for files picked one by one, the folders they sit in (one level).
 */
export async function listForCheck(request: ObjectStoreRequest, ref: Pick<BucketRef, "objects" | "folders">): Promise<ObjectEntry[]> {
  const watched = ref.folders ?? [];
  const found = new Map<string, ObjectEntry>();
  for (const folder of watched) for (const entry of (await listAll(request, folder)).objects) found.set(entry.key, entry);
  const loose = ref.objects.filter((o) => !watched.some((folder) => o.key.startsWith(folder)));
  const parents = [...new Set(loose.map((o) => o.key.slice(0, o.key.lastIndexOf("/") + 1)))];
  for (const parent of parents) {
    const page = await pageThrough((token) => listObjects(request, { prefix: parent, delimiter: "/", continuationToken: token, maxKeys: 1000 }).then((p) => ({ objects: p.objects, nextToken: p.nextToken })));
    for (const entry of page.objects) found.set(entry.key, entry);
  }
  return [...found.values()];
}

/** Checks a dataset's bucket for changes since its current version was made. */
export async function checkBucket(ref: BucketRef, options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<BucketDiff> {
  const request = await requestForConnection(ref.connectionId, options);
  if (request.connection.bucket !== ref.bucket) throw new ObjectStoreError("other", `The connection “${request.connection.name}” now points at ${request.connection.bucket}, not ${ref.bucket}, where this dataset came from.`);
  return diffBucket(ref, await listForCheck(request, ref));
}

export interface PullInput {
  bucketPull: true;
  datasetId: string;
  /** The version the check was made against: a pull onto a dataset that has moved on since is refused rather than mixed. */
  versionId: string;
}

export interface PullDeps {
  projectId: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * The next version of a bucket dataset, with what changed in the bucket. Runs as a job (it downloads). Unchanged files keep the blob already stored; changed and added ones are read
 * in ranged parts into browser storage; removed ones are left out. The version is marked `sync`, and records the bucket as it is now.
 */
export async function runBucketPull(ctx: JobContext, input: PullInput, deps: PullDeps): Promise<{ datasetId: string; versionId: string; diff: BucketDiff }> {
  const store = useDatasetStore.getState();
  const dataset = store.datasets[input.datasetId];
  if (!dataset) throw new Error("The dataset is no longer here.");
  if (dataset.currentVersionId !== input.versionId) throw new Error("The dataset has a newer version than the one that was checked. Check for updates again.");
  const version = store.versions[dataset.currentVersionId];
  const ref = version?.bucketRef;
  if (!version || !ref) throw new Error("This dataset did not come from a bucket.");
  const request = await requestForConnection(ref.connectionId, { signal: ctx.signal, fetchImpl: deps.fetchImpl });

  ctx.report({ unit: "steps", done: 0, total: 1, stage: "Listing the bucket" });
  const diff = diffBucket(ref, await listForCheck(request, ref));
  if (!hasChanges(diff)) {
    ctx.log("info", "Nothing has changed in the bucket since this version was made.");
    return { datasetId: dataset.id, versionId: version.id, diff };
  }
  const singleFile = version.primaryAssetPath !== null;
  if (singleFile && diff.removed.length > 0) throw new ObjectStoreError("not-found", `${diff.removed[0].key} is no longer in the bucket, so there is no new version to make.`);

  const fetchList = [...diff.changed, ...diff.added];
  const report = createByteReporter(ctx.report, { total: fetchList.reduce((s, o) => s + o.size, 0), stage: `Downloading ${fetchList.length.toLocaleString()} file${fetchList.length === 1 ? "" : "s"}…` });
  const stored = new Map<string, { hash: string; size: number; formatId: string; contentType?: string }>();
  let bytesDone = 0;
  try {
    for (const object of fetchList) {
      ctx.signal.throwIfAborted();
      const name = object.path.split("/").pop() || object.path;
      // the listing just came through, so a "blocked" read is a dropped connection, not a missing CORS rule
      const stream = openRangedStream(request, { entry: object, signal: ctx.signal, sleep: deps.sleep, storeKnownReachable: () => true });
      const blob = await putBlob(deps.projectId, { stream: () => stream }, { signal: ctx.signal, onProgress: (bytes) => report(bytesDone + bytes) });
      stored.set(object.key, { hash: blob.hash, size: blob.size, formatId: "binary" });
      if (blob.size !== object.size) throw new ObjectStoreError("changed", `${object.key} came back with ${blob.size.toLocaleString()} bytes and was ${object.size.toLocaleString()} when it was listed. Check again.`);
      bytesDone += object.size;
      report(bytesDone);
      const file = await getBlobByHash(deps.projectId, blob.hash);
      const detection = file ? await detectFileFormat(new File([file], name)) : { formatId: "binary" };
      stored.set(object.key, { hash: blob.hash, size: blob.size, formatId: detection.formatId });
    }

    const now = Date.now();
    const parts = [diff.changed.length && `${diff.changed.length} changed`, diff.added.length && `${diff.added.length} added`, diff.removed.length && `${diff.removed.length} removed`].filter(Boolean).join(", ");
    const next = await addSyncedVersion({
      datasetId: dataset.id,
      version,
      removedPaths: new Set(diff.removed.map((o) => o.path)),
      replaced: new Map(diff.changed.map((o) => [o.path, stored.get(o.key)!])),
      added: diff.added.map((o) => ({ path: o.path, ...stored.get(o.key)! })),
      label: `pulled from ${ref.bucket}: ${parts}`,
    });

    const after = new Map<string, BucketObjectRef>();
    for (const o of diff.unchanged) after.set(o.key, o);
    for (const o of fetchList) {
      const blob = stored.get(o.key)!;
      after.set(o.key, { key: o.key, size: o.size, etag: o.etag, lastModified: o.lastModified, path: o.path, hash: blob.hash });
    }
    await useDatasetStore.getState().setDatasetBucketOrigin(dataset.id, { ...ref, objects: [...after.values()].sort((a, b) => a.key.localeCompare(b.key)), importedAt: now });
    ctx.log("info", `Pulled ${parts} from ${ref.bucket}: downloaded ${fetchList.length.toLocaleString()} file${fetchList.length === 1 ? "" : "s"}, kept ${diff.unchanged.length.toLocaleString()} as stored.`);
    return { datasetId: dataset.id, versionId: next.id, diff };
  } catch (error) {
    // nothing was made: the downloads' references are dropped, and their bytes left to the storage sweep. (On success the new version keeps them, as an import does.)
    for (const blob of stored.values()) await releaseBlob(deps.projectId, blob.hash).catch(() => undefined);
    throw error;
  }
}

/** What a check found, in a sentence. */
export function describeDiff(diff: BucketDiff): string {
  if (!hasChanges(diff)) return "Up to date with the bucket.";
  const parts = [diff.changed.length && `${diff.changed.length.toLocaleString()} changed`, diff.added.length && `${diff.added.length.toLocaleString()} new`, diff.removed.length && `${diff.removed.length.toLocaleString()} removed`].filter(Boolean);
  return `${parts.join(", ")} in the bucket since this version.`;
}
