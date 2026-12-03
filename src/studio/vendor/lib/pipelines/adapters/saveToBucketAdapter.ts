// Saves what a pipeline made — a dataset (as stored, or as CSV, JSON, Excel, Parquet-free table formats…), exported files, a model, metrics — into a CLOUD BUCKET: Amazon S3 or any store that
// speaks its protocol (Cloudflare R2, MinIO, Backblaze B2, Wasabi, DigitalOcean Spaces, Google Cloud Storage's S3 interface), an Azure Blob container (with a SAS that may create and write),
// or Google Cloud Storage with an access token. It is Save Files with somewhere else to put the files: the
// same inputs, the same formats and options, the same files (lib/pipelines/adapters/saveFilesAdapter.ts builds them), sent from this browser straight to the bucket.
//
//  - The browser talks to the bucket; nothing goes through DLWAY's server. Each request is signed here with the connection's key, which is kept on this device only (lib/objectStore/connections.ts) and
//    is not part of the pipeline: a step names a connection by its id, and an exported or shared pipeline carries no key and no connection.
//  - A connection must say it may be written to, and may limit writes to one folder of the bucket. A connection made to read is not a licence to write.
//  - It reaches outside the project, so like the other steps that do it, it is never retried by itself and never reused from a cache: running it again saves again.
//  - A file already there is kept (the new one is numbered), replaced, or the reason to stop. An object cannot be added to, so "add to" is not offered.
//  - Each file is checked after it is put: the bucket is asked how big it is, and it has to be the size that was sent.
//  - Only an https store, or one on this computer. The bucket has to allow this site (CORS); when it does not, the step says so and what to set.

import { recordActivity } from "@/lib/governance/activity";
import { getConnection, getSecret } from "@/lib/objectStore/connections";
import { checkEndpoint } from "@/lib/objectStore/s3Client";
import { sendFile } from "@/lib/objectStore/writeRecord";
import { ObjectStoreError, type ObjectStoreRequest } from "@/lib/objectStore/types";
import { numberedName } from "../portability/folderPath";
import { saveToBucketAdapterConfigSchema } from "../schemas";
import type { ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import { buildSaveItems, DEFAULT_SAVE_FILES_CONFIG, type SaveFilesAdapterConfig } from "./saveFilesAdapter";

export interface SaveToBucketAdapterConfig extends Omit<SaveFilesAdapterConfig, "folder" | "onExisting"> {
  /** The saved bucket connection (Data Hub → cloud storage; kept in this browser). */
  connectionId: string;
  /** A folder of the bucket the files go under ("exports/weekly"), "" for the top. */
  prefix: string;
  /** A file already there is kept (the new one is numbered), replaced, or the reason to stop. */
  onExisting: "rename" | "replace" | "fail";
}

export const DEFAULT_SAVE_TO_BUCKET_CONFIG = { prefix: "pipeline-output", onExisting: "rename" as const, dataFormat: DEFAULT_SAVE_FILES_CONFIG.dataFormat };

/** Folders and a file name, as the bucket's key: no dot segments, no leading slash, no empty parts. */
export function bucketKey(prefix: string, subfolder: string | undefined, name: string): string {
  const parts = [...prefix.split("/"), ...(subfolder ? subfolder.split("/") : []), name].map((part) => part.trim()).filter((part) => part !== "" && part !== "." && part !== "..");
  return parts.join("/");
}

const fail = (reason: string, diagnostics: string[] = []): ExecuteResult => ({ ok: false, outputs: {}, diagnostics, reason });

export const saveToBucketAdapter: OperationAdapter<SaveToBucketAdapterConfig> = {
  operationId: "files.saveToBucket",
  operationVersion: 1,
  owningModule: "files",
  inputPorts: [
    { name: "data", kind: "Dataset", required: false },
    { name: "files", kind: "FileSet", required: false },
    { name: "model", kind: "ModelArtifact", required: false },
    { name: "metrics", kind: "MetricSet", required: false },
  ],
  outputPorts: [],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "external-write",
  // Only converting a dataset to another format needs a query engine.
  usesEngine: (config) => ((config as SaveToBucketAdapterConfig | undefined)?.dataFormat ?? "original") !== "original",
  capabilities: { cancellation: false, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: SaveToBucketAdapterConfig, context): Promise<ValidateResult> {
    const parsed = saveToBucketAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    if (context && context.connectedInputPorts.length === 0) return { ok: false, issues: [{ severity: "error", message: "Connect something to save: a dataset, files, a model or metrics." }] };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<SaveToBucketAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;

    // ── The bucket: a connection that may be written to, with a key this device has ──
    const connection = await getConnection(config.connectionId);
    if (!connection) return fail("The bucket connection this step names is not in this browser. Connections are kept on the device that made them, and are not part of a pipeline: add it again here, or choose another.");
    if (!connection.allowWrites) return fail(`"${connection.name}" is not set to allow writing. Open its settings and turn writing on if a pipeline should put files there; nothing was saved.`);
    const endpointProblem = connection.endpoint ? checkEndpoint(connection.endpoint) : null;
    if (endpointProblem) return fail(`"${connection.name}": ${endpointProblem}`);
    const secret = await getSecret(connection.id);
    if (!secret) return fail(`This browser does not hold the access key for "${connection.name}" (it was kept for one session only, or it was removed). Enter the key again in the connection's settings, and tick "remember on this device" if a scheduled run should use it.`);
    const prefix = config.prefix
      .split("/")
      .map((p) => p.trim())
      .filter(Boolean)
      .join("/");
    const allowed = (connection.writePrefix ?? "").split("/").filter(Boolean).join("/");
    if (allowed && prefix !== allowed && !prefix.startsWith(`${allowed}/`)) return fail(`"${connection.name}" only lets pipelines write under "${allowed}/", and this step saves under "${prefix || "(the top of the bucket)"}". Nothing was saved.`);

    const request: ObjectStoreRequest = { connection, secret, signal: ctx.cancellationSignal, fetchImpl: ctx.runtimeServices?.objectStoreFetch as typeof fetch | undefined };

    // ── The files ──
    const built = await buildSaveItems(ctx as unknown as ExecuteContext<Omit<SaveFilesAdapterConfig, "folder">>);
    if (!built.ok) return fail(built.message); // nothing has been sent yet
    const items = built.items;
    for (const item of items) {
      if (item.combine) return fail("A file in a bucket cannot be added to; choose to keep, replace, or stop at a file that is already there.");
    }
    // Two files with the same name in one run would replace each other whatever the setting says.
    const taken = new Set<string>();
    for (const item of items) {
      let name = item.name;
      for (let n = 2; taken.has(bucketKey(prefix, item.subfolder, name).toLowerCase()); n++) name = numberedName(item.name, n);
      item.name = name;
      taken.add(bucketKey(prefix, item.subfolder, name).toLowerCase());
    }

    // ── Sent one by one: one that fails says which, and what was already there. A file this step already put there with the same bytes (an earlier run that stopped
    // part-way, a run started again from this step, an output that did not change) is reconciled, not sent again (lib/objectStore/writeRecord.ts). ──
    const sent: { key: string; bytes: number; replaced: boolean; renamed: boolean; reconciled?: string }[] = [];
    const source = { kind: "pipeline" as const, definitionId: ctx.definitionId, nodeId: ctx.nodeId, runId: ctx.runId };
    const send = (key: string, body: Blob, onExisting: SaveToBucketAdapterConfig["onExisting"]) => sendFile(request, { projectId: config.projectId, source, connectionName: connection.name, key, body, onExisting });
    const toBlob = (data: unknown): Blob => (data instanceof Blob ? data : new Blob([data as BlobPart]));
    try {
      for (const item of items) {
        ctx.onProgress?.(sent.length / items.length, `Saving ${item.name}…`);
        let result: Awaited<ReturnType<typeof send>>;
        try {
          result = await send(bucketKey(prefix, item.subfolder, item.name), toBlob(item.data), config.onExisting);
        } catch (error) {
          if (error instanceof ObjectStoreError && error.kind === "exists" && config.onExisting === "fail") {
            return fail(`${bucketKey(prefix, item.subfolder, item.name)} is already in "${connection.name}", and this step is set to stop rather than replace or number a file. ${sent.length > 0 ? `${sent.length} file${sent.length === 1 ? " was" : "s were"} saved before it stopped: ${sent.map((s) => s.key).join(", ")}.` : "Nothing was saved."}`);
          }
          throw error;
        }
        sent.push({ key: result.key, bytes: result.bytes, replaced: result.outcome === "replaced", renamed: result.outcome === "renamed", ...(result.outcome === "reconciled" ? { reconciled: result.earlier ?? "an earlier run" } : {}) });
        if (result.outcome !== "reconciled") void recordActivity(config.projectId, { kind: "export", action: `Saved ${result.key} to ${connection.name}`, target: "Save to bucket", detail: `${result.bytes.toLocaleString("en-US")} bytes` });
        if (item.sidecar) {
          // a label file follows its file: same name with .label.txt, replaced along with it
          const side = await send(`${result.key}.label.txt`, new Blob([item.sidecar], { type: "text/plain" }), "replace");
          sent.push({ key: side.key, bytes: side.bytes, replaced: false, renamed: false, ...(side.outcome === "reconciled" ? { reconciled: side.earlier ?? "an earlier run" } : {}) });
        }
      }
    } catch (error) {
      const done = sent.length > 0 ? ` ${sent.length} of ${items.length} file${items.length === 1 ? " was" : "s were"} saved before it stopped: ${sent.map((s) => s.key).join(", ")}. Running it again does not send them again.` : "";
      if (ctx.cancellationSignal?.aborted) return fail(`Cancelled.${done}`, sent.map((s) => s.key));
      return fail(`${error instanceof Error ? error.message : String(error)}${done}`, sent.map((s) => s.key));
    }

    const describe = (s: (typeof sent)[number]) => `${connection.bucket}/${s.key}${s.reconciled ? " (already there from this step, not sent again)" : s.replaced ? " (replaced the existing file)" : s.renamed ? " (an existing file was kept)" : ""}`;
    const replacedCount = sent.filter((s) => s.replaced).length;
    const fresh = sent.filter((s) => !s.reconciled);
    const kept = sent.length - fresh.length;
    const names = (list: typeof sent) => list.map((s) => s.key.slice(prefix ? prefix.length + 1 : 0)).join(", ");
    const note =
      fresh.length === 0
        ? `Nothing new to save: ${kept} file${kept === 1 ? " was" : "s were"} already in ${connection.name} (${connection.bucket}) with the same content, from this step: ${names(sent)}.`
        : `Saved ${fresh.length} file${fresh.length === 1 ? "" : "s"} to ${connection.name} (${connection.bucket}): ${names(fresh)}.${kept > 0 ? ` ${kept} already there from this step with the same content, not sent again.` : ""}${replacedCount > 0 ? ` Overwrote ${replacedCount} existing file${replacedCount === 1 ? "" : "s"}.` : ""}`;
    return { ok: true, outputs: {}, diagnostics: sent.map(describe), note };
  },
};

