// Refreshes a table from a file in Google Drive, OneDrive or Dropbox and publishes it as the next version of a dataset — a source that follows the file. Each run looks at the file's revision; when
// that is the revision the last SUCCESSFUL run delivered, nothing is downloaded and the step ends without an output (or hands on what it delivered then). Otherwise it reads the file and
// publishes it when its content differs from what was delivered.
//
// The step names the account by its id, never a token: the sign-in is kept in this browser, is read when the step runs, and is sent to the drive and nowhere else. An exported or shared
// pipeline carries no account. Honest limits: one table file (a Google Sheet comes as an Excel workbook or CSV) up to 100 MB; it runs in the browser, so nothing is refreshed while Studio is
// closed; a Google sign-in lasts about an hour and a Microsoft one 24, after which a run stops until the person signs in again (nothing signs in by itself); a Dropbox one renews itself with its
// refresh token until it is 30 days unused.

import { hashBlob } from "@/lib/dataHub/storage/hash";
import { deliverFile, deliverUnchanged } from "../data/deliverFile";
import { lastCommittedWatermark } from "../runs/watermark";
import { refreshDriveAdapterConfigSchema } from "../schemas";
import type { DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import { MAX_FETCH_BYTES } from "./fetchUrlAdapter";

export interface RefreshDriveAdapterConfig {
  projectId: string;
  provider: "google" | "microsoft" | "dropbox";
  /** The signed-in account this browser holds. Never a token. */
  accountId: string;
  /** Shown on the step (the account itself may be on another device). */
  accountLabel?: string;
  fileId: string;
  driveId?: string;
  fileName: string;
  /** A Google-native file: the format it is exported as. */
  exportAs?: string;
  /** Reached through a share link or a shortcut. */
  shared?: boolean;
  /** What to do when the file is the one the last successful run delivered: end without an output (the default), or hand on that version. */
  whenUnchanged?: "skip" | "pass";
  /** Raised by "refresh again": a different number is a different reading, so the next run publishes even if nothing changed. */
  restartToken?: number;
  output?: DatasetOutputPolicy;
}

/** What makes two runs' settings the same: the file, the account, the export format and "refresh again". */
export const driveSignature = (config: Pick<RefreshDriveAdapterConfig, "provider" | "accountId" | "fileId" | "exportAs" | "restartToken">) =>
  JSON.stringify({ drive: config.provider, account: config.accountId, file: config.fileId, as: config.exportAs ?? "", restart: config.restartToken ?? 0 });

export const refreshDriveAdapter: OperationAdapter<RefreshDriveAdapterConfig> = {
  operationId: "data.refreshDrive",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  control: { role: "optional" },
  capabilities: { cancellation: true, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: RefreshDriveAdapterConfig): Promise<ValidateResult> {
    const parsed = refreshDriveAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<RefreshDriveAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    if (!config.fileId) return fail("Choose the file to follow.");

    const [{ driveProvider }, { DriveError, PROVIDER_NAME }, { importName }] = await Promise.all([import("@/lib/cloudDrive/provider"), import("@/lib/cloudDrive/types"), import("@/lib/cloudDrive/selection")]);
    const name = PROVIDER_NAME[config.provider];
    const provider = (ctx.runtimeServices?.driveProvider as Awaited<ReturnType<typeof driveProvider>> | undefined) ?? (await driveProvider(config.provider));
    const handle = { id: config.fileId, ...(config.driveId ? { driveId: config.driveId } : {}), ...(config.shared ? { shared: true } : {}) };
    const source = `${config.fileName || "the file"} in ${name}`;

    try {
      await provider.ensureSignedIn(config.accountId, { shared: config.shared });
    } catch (error) {
      return fail(`${error instanceof Error ? error.message : String(error)} Sign in to ${name} in Data Hub (Add data → ${name}), then run the step again. A sign-in is kept on the device that made it and is not part of a pipeline.`);
    }

    try {
      ctx.onProgress?.(null, `Looking at ${source}…`);
      const item = await provider.describe(config.accountId, handle, ctx.cancellationSignal);
      if (item.canDownload === false) return fail(`The owner of ${source} turned off downloading for viewers.`);
      if (item.size > MAX_FETCH_BYTES) return fail(`${source} is ${(item.size / (1024 * 1024)).toFixed(1)} MB, more than the ${MAX_FETCH_BYTES / (1024 * 1024)} MB a pipeline step reads. Import it in Data Hub instead.`);
      const revision = item.revision ?? `${item.size}-${item.modifiedTime ?? ""}`;
      const signature = driveSignature(config);
      const mark = await lastCommittedWatermark(config.projectId, ctx.definitionId, ctx.nodeId, ctx.runId);
      const sameSettings = !!mark && mark.signature === signature;
      if (mark && sameSettings && mark.upstream?.commit === revision) return deliverUnchanged(ctx, { operationId: "data.refreshDrive", source, mark });

      ctx.onProgress?.(null, `Reading ${source}…`);
      const plan = provider.readPlan(config.accountId, item, { exportAs: config.exportAs });
      const response = await plan.fetch(plan.url, { signal: ctx.cancellationSignal });
      if (!response.ok) return fail(plan.failure(`The server refused the download (${response.status}).`, response.status).message);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length === 0) return fail(`${source} is empty.`);
      if (bytes.length > MAX_FETCH_BYTES) return fail(`${source} is more than the ${MAX_FETCH_BYTES / (1024 * 1024)} MB a pipeline step reads. Import it in Data Hub instead.`);

      const fileName = importName(item, config.exportAs);
      const contentHash = await hashBlob(new Blob([bytes as BlobPart]));
      const upstream = { version: null, lastUpdated: item.modifiedTime, commit: revision };
      // a new revision with the same bytes (saved again unchanged): still nothing new
      if (mark && sameSettings && mark.contentHash === contentHash) return deliverUnchanged(ctx, { operationId: "data.refreshDrive", source, mark: { ...mark, upstream }, bytes: bytes.length });

      return await deliverFile(ctx, {
        operationId: "data.refreshDrive",
        source,
        versionLabel: `From ${name}: ${fileName}`,
        file: { bytes, fileName, contentType: "" },
        why: !mark ? "First refresh" : !sameSettings ? "Settings changed" : `The file changed in ${name}`,
        watermark: { signature, contentHash, upstream },
      });
    } catch (error) {
      if (ctx.cancellationSignal?.aborted) return fail("Cancelled.");
      if (error instanceof DriveError) return fail(error.message);
      throw error;
    }
  },
};
