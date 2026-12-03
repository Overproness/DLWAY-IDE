// Refreshes a table from a file in a cloud bucket and publishes it as the next version of a dataset — a source that follows the bucket. Each run lists
// the object and reads its ETag; when that is the ETag the last SUCCESSFUL run delivered, nothing is downloaded and the step ends without an output (or hands on what it delivered then).
// Otherwise it reads the file in ranged parts and publishes it when its content differs from what was delivered.
//
// The step names a connection by its id (Data Hub → cloud storage), never its key: the key stays in this browser, is read when the step runs, and is sent to the store and nowhere else.
// An exported or shared pipeline carries no key and no connection. Honest limits: one table file (CSV, JSON, Parquet, Excel…) up to 100 MB; the bucket has to allow this site (CORS) unless
// it is Google's JSON interface; it runs in the browser, so nothing is refreshed while Studio is closed.

import { hashBlob } from "@/lib/dataHub/storage/hash";
import { deliverFile, deliverUnchanged } from "../data/deliverFile";
import { lastCommittedWatermark } from "../runs/watermark";
import { refreshBucketAdapterConfigSchema } from "../schemas";
import type { DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import { MAX_FETCH_BYTES } from "./fetchUrlAdapter";

export interface RefreshBucketAdapterConfig {
  projectId: string;
  /** The bucket connection this browser holds. Its key is never part of the step. */
  connectionId: string;
  /** Shown on the step (the connection itself may be on another device). */
  connectionName?: string;
  /** The object's key in the bucket: "exports/daily/sales.csv". */
  key: string;
  /** What to do when the file is the one the last successful run delivered: end without an output (the default), or hand on that version. */
  whenUnchanged?: "skip" | "pass";
  /** Raised by "refresh again": a different number is a different reading, so the next run publishes even if nothing changed. */
  restartToken?: number;
  output?: DatasetOutputPolicy;
}

/** What makes two runs' settings the same: the connection, the object and "refresh again". */
export const bucketSignature = (config: Pick<RefreshBucketAdapterConfig, "connectionId" | "key" | "restartToken">) =>
  JSON.stringify({ bucket: config.connectionId, key: config.key.trim(), restart: config.restartToken ?? 0 });

/** A key that is a file, not a folder. */
export function bucketKeyProblem(key: string): string | null {
  const k = key.trim();
  if (!k) return "Enter the file's key in the bucket, for example exports/daily/sales.csv.";
  if (k.endsWith("/")) return "That is a folder. Name one file in it.";
  if (k.startsWith("/")) return "A key does not start with a slash.";
  return null;
}

export const refreshBucketAdapter: OperationAdapter<RefreshBucketAdapterConfig> = {
  operationId: "data.refreshBucket",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  control: { role: "optional" },
  capabilities: { cancellation: true, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: RefreshBucketAdapterConfig): Promise<ValidateResult> {
    const parsed = refreshBucketAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    const problem = bucketKeyProblem(parsed.data.key);
    if (problem) return { ok: false, issues: [{ severity: "error", message: problem }] };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<RefreshBucketAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const problem = bucketKeyProblem(config.key);
    if (problem) return fail(problem);
    const key = config.key.trim();

    const [{ requestForConnection }, client, { openRangedStream }, { ObjectStoreError }] = await Promise.all([
      import("@/lib/objectStore/connections"),
      import("@/lib/objectStore/client"),
      import("@/lib/objectStore/rangedReader"),
      import("@/lib/objectStore/types"),
    ]);
    let request;
    try {
      request = await requestForConnection(config.connectionId, { signal: ctx.cancellationSignal, fetchImpl: ctx.runtimeServices?.objectStoreFetch as typeof fetch | undefined });
    } catch (error) {
      return fail(`${error instanceof Error ? error.message : String(error)} Connections are kept on the device that made them and are not part of a pipeline.`);
    }
    const source = `${request.connection.name} (${request.connection.bucket})`;

    try {
      ctx.onProgress?.(null, `Looking at ${key} in ${source}…`);
      const page = await client.listObjects(request, { prefix: key, maxKeys: 5 });
      const entry = page.objects.find((o) => o.key === key);
      if (!entry) return fail(`${key} is not in ${source}. Check the key (it is case-sensitive).`);
      if (entry.size > MAX_FETCH_BYTES) return fail(`${key} is ${(entry.size / (1024 * 1024)).toFixed(1)} MB, more than the ${MAX_FETCH_BYTES / (1024 * 1024)} MB a pipeline step reads. Import it in Data Hub instead.`);
      const etag = entry.etag ?? `${entry.size}-${entry.lastModified ?? ""}`;
      const signature = bucketSignature(config);
      const mark = await lastCommittedWatermark(config.projectId, ctx.definitionId, ctx.nodeId, ctx.runId);
      const sameSettings = !!mark && mark.signature === signature;
      // the same object as last time: nothing to download
      if (mark && sameSettings && mark.upstream?.commit === etag) return deliverUnchanged(ctx, { operationId: "data.refreshBucket", source, mark });

      ctx.onProgress?.(null, `Reading ${key} from ${source}…`);
      const parts: Uint8Array[] = [];
      const reader = openRangedStream(request, { entry, signal: ctx.cancellationSignal }).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
      }
      const bytes = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
      let at = 0;
      for (const p of parts) {
        bytes.set(p, at);
        at += p.byteLength;
      }
      if (bytes.length === 0) return fail(`${key} is empty.`);
      const fileName = key.split("/").pop() || key;
      const contentHash = await hashBlob(new Blob([bytes as BlobPart]));
      const upstream = { version: null, lastUpdated: entry.lastModified, commit: etag };
      // a new ETag with the same bytes (rewritten unchanged): still nothing new
      if (mark && sameSettings && mark.contentHash === contentHash) return deliverUnchanged(ctx, { operationId: "data.refreshBucket", source, mark: { ...mark, upstream }, bytes: bytes.length });

      return await deliverFile(ctx, {
        operationId: "data.refreshBucket",
        source,
        versionLabel: `From ${request.connection.bucket}/${key}`,
        file: { bytes, fileName, contentType: "" },
        why: !mark ? "First refresh" : !sameSettings ? "Settings changed" : "The file changed in the bucket",
        watermark: { signature, contentHash, upstream },
      });
    } catch (error) {
      if (ctx.cancellationSignal?.aborted) return fail("Cancelled.");
      if (error instanceof ObjectStoreError) return fail(error.message);
      throw error;
    }
  },
};
