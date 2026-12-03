// Refreshes a table from a Kaggle dataset and publishes it as the next version of a dataset — a source that follows Kaggle. It
// asks Kaggle (through DLWAY's own server, with the Kaggle key saved in the signed-in account) for the dataset's version; when
// that is the version the last SUCCESSFUL run delivered, nothing is downloaded and the step ends without an output (or hands on
// what it delivered then). Otherwise it downloads the archive, takes one table file out of it, and publishes that when its
// content differs from what was delivered before.
//
// Honest limits: it needs you to be signed in to DLWAY with a Kaggle key saved under your account (the same as importing from
// Kaggle in Data Hub); Kaggle's own terms and the 150 MB download limit of that route apply; the dataset must have a table file
// (CSV, JSON, Parquet, Excel…) to read; it runs in the browser, so nothing runs while Studio is closed. It was checked against
// a stand-in for the server routes, not against Kaggle itself.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { checkKaggleUpdate } from "@/lib/dataHub/kaggleSync";
import { downloadKaggleDataset } from "@/lib/kaggle/downloadDataset";
import { deliverFile, deliverUnchanged } from "../data/deliverFile";
import { chooseTableFile, kaggleDatasetProblem, kaggleSignature, MAX_KAGGLE_FILE_BYTES, parseKaggleDataset } from "../data/kaggleRef";
import { extractZipFile, listZipEntries } from "../data/zipFile";
import { lastCommittedWatermark } from "../runs/watermark";
import { refreshKaggleAdapterConfigSchema } from "../schemas";
import type { DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface RefreshKaggleAdapterConfig {
  projectId: string;
  /** The dataset as it is written on kaggle.com: owner/dataset. */
  dataset: string;
  /** Which file of the download to read; may be left out when it holds exactly one table file. */
  fileName?: string;
  /** What to do when Kaggle has nothing newer than the last successful run delivered: end without an output (the default), or hand on that version. */
  whenUnchanged?: "skip" | "pass";
  /** Raised by "refresh again": a different number is a different reading, so the next run publishes even if nothing changed upstream. */
  restartToken?: number;
  /** Where the data goes; defaults to a dedicated dataset for this step. */
  output?: DatasetOutputPolicy;
}

async function defaultToken(): Promise<string | null> {
  const { useAccountStore } = await import("@/lib/account-store");
  return useAccountStore.getState().getValidToken();
}

export const refreshKaggleAdapter: OperationAdapter<RefreshKaggleAdapterConfig> = {
  operationId: "data.refreshKaggle",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  control: { role: "optional" },
  capabilities: {
    cancellation: true,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    // What it returns depends on what Kaggle holds right now.
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: RefreshKaggleAdapterConfig): Promise<ValidateResult> {
    const parsed = refreshKaggleAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const problem = kaggleDatasetProblem(parsed.data.dataset);
    if (problem) return { ok: false, issues: [{ severity: "error", message: problem }] };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<RefreshKaggleAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("refreshKaggleAdapter requires ctx.runtimeServices.engine (an EngineHandle).");
    const ref = parseKaggleDataset(config.dataset);
    if (!ref) return fail(kaggleDatasetProblem(config.dataset)!);
    const source = `Kaggle ${ref.ownerSlug}/${ref.datasetSlug}`;
    const getToken = (ctx.runtimeServices?.getAccountToken as (() => Promise<string | null>) | undefined) ?? defaultToken;
    const signal = ctx.cancellationSignal;

    const token = await getToken();
    if (!token) return fail("Sign in to DLWAY to refresh from Kaggle. It uses the Kaggle key saved under your account.");
    const signature = kaggleSignature(config);
    const mark = await lastCommittedWatermark(config.projectId, ctx.definitionId, ctx.nodeId, ctx.runId);
    const sameSettings = !!mark && mark.signature === signature;

    // Ask Kaggle first: when its version is the one delivered last time there is nothing to download.
    if (mark && sameSettings && mark.upstream) {
      ctx.onProgress?.(null, `Checking ${source} for a newer version…`);
      const status = await checkKaggleUpdate({ ownerSlug: ref.ownerSlug, datasetSlug: ref.datasetSlug, versionNumber: mark.upstream.version, upstreamLastUpdated: mark.upstream.lastUpdated }, token);
      if (status.state === "up-to-date") return deliverUnchanged(ctx, { operationId: "data.refreshKaggle", source, mark });
      if (status.state === "unknown") ctx.onLog?.("warn", `Couldn't tell whether ${source} has a newer version (${status.reason}), downloading it to compare.`);
    }

    // Download the archive.
    let download;
    try {
      ctx.onProgress?.(null, `Downloading ${source}…`);
      download = await downloadKaggleDataset(ref.ownerSlug, ref.datasetSlug, async () => token, signal, (bytes, total) => {
        ctx.onProgress?.(total ? Math.min(0.9, bytes / total) : null, `Downloading ${source}: ${(bytes / (1024 * 1024)).toFixed(1)} MB${total ? ` of ${(total / (1024 * 1024)).toFixed(1)} MB` : ""}`);
      });
    } catch (err) {
      if (signal?.aborted) return fail("Cancelled.");
      return fail(`Couldn't download ${source}: ${err instanceof Error ? err.message : String(err)}`);
    }

    // Take the table file out of it.
    ctx.onProgress?.(0.92, "Opening the download…");
    const archive = new Uint8Array(await download.file.arrayBuffer());
    // The archive is in memory now; the partial files it was fetched into are not needed any more.
    await download.release?.().catch(() => {});
    let names: string[];
    try {
      names = listZipEntries(archive);
    } catch (err) {
      return fail(`The download from ${source} isn't a readable archive: ${err instanceof Error ? err.message : String(err)}`);
    }
    const chosen = chooseTableFile(names, config.fileName);
    if (!chosen.ok) return fail(chosen.message);
    // The sizes an archive declares can't be trusted (Kaggle's say 4 GB for every file), so the file is read up to a limit instead.
    const extracted = extractZipFile(archive, chosen.name, MAX_KAGGLE_FILE_BYTES);
    if (!extracted.ok) return fail(`"${chosen.name}" in the download ${extracted.message}${extracted.reason === "too-large" ? `, which is more than a pipeline step reads (${MAX_KAGGLE_FILE_BYTES / (1024 * 1024)} MB)` : ""}.`);
    const bytes = extracted.bytes;
    if (bytes.length === 0) return fail(`"${chosen.name}" in the download is empty.`);

    const upstream = { version: download.versionNumber ?? null, lastUpdated: download.upstreamLastUpdated ?? null };
    const contentHash = await hashBlob(new Blob([bytes as BlobPart]));
    // The same file as the last delivery: Kaggle re-published without changing this table, or the version check was unavailable.
    if (mark && sameSettings && mark.contentHash === contentHash) {
      return deliverUnchanged(ctx, { operationId: "data.refreshKaggle", source, mark: { ...mark, upstream }, bytes: bytes.length });
    }

    const baseName = chosen.name.split("/").pop() ?? chosen.name;
    return deliverFile(ctx, {
      operationId: "data.refreshKaggle",
      source,
      versionLabel: `From ${source}${upstream.version != null ? ` v${upstream.version}` : ""} (${baseName})`,
      file: { bytes, fileName: baseName, contentType: "" },
      why: !mark ? "First refresh" : !sameSettings ? "Settings changed" : "Kaggle has newer data",
      watermark: { signature, contentHash, upstream },
    });
  },
};
