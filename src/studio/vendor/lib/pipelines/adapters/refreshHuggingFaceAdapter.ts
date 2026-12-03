// Refreshes a table from a Hugging Face dataset and publishes it as the next version of a dataset — a source that follows the
// Hub. Each run asks the Hub for the dataset's latest commit; when that is the commit the last SUCCESSFUL run delivered, nothing is
// downloaded and the step ends without an output (or hands on what it delivered then). Otherwise it downloads one table file at that
// exact commit (so the check and the download can't disagree) and publishes it when its content differs from what was delivered.
//
// A private or gated dataset is read with the Hugging Face token already saved in this browser (Data Hub → Add data → Hugging Face), when the
// step is set to use it. The token goes to huggingface.co as an Authorization header and nowhere else: it is never kept in the step, the saved
// pipeline, an export, a run record or a log — only the choice to use it is.
//
// Honest limits: one table file (CSV, JSON, Parquet, Excel…) up to 100 MB; a gated dataset also needs its terms accepted on huggingface.co by the
// account that owns the token; it runs in the browser, so the Hub has to allow cross-origin reads (its API and file pages do); nothing runs while
// Studio is closed. Public datasets were checked against the real Hub; the token path against a fake one (no private dataset was available).

import { hashBlob } from "@/lib/dataHub/storage/hash";
import { deliverFile, deliverUnchanged } from "../data/deliverFile";
import { datasetFileUrl, datasetInfoUrl, huggingFaceDatasetProblem, huggingFaceSignature, parseHuggingFaceDataset, repoPathProblem, revisionProblem } from "../data/huggingFaceRef";
import { chooseTableFile } from "../data/kaggleRef";
import { lastCommittedWatermark } from "../runs/watermark";
import { refreshHuggingFaceAdapterConfigSchema } from "../schemas";
import type { DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import { MAX_FETCH_BYTES, readBody } from "./fetchUrlAdapter";

export interface RefreshHuggingFaceAdapterConfig {
  projectId: string;
  /** owner/name, or the dataset's huggingface.co address. */
  dataset: string;
  /** Which file of the dataset to read; may be left out when it holds exactly one table file. */
  file?: string;
  /** A branch, tag or commit; the latest of "main" by default. */
  revision?: string;
  /** Read with the Hugging Face token saved in this browser — for a private or gated dataset. The token itself is never part of the step. */
  useSavedToken?: boolean;
  /** What to do when the dataset has nothing newer than the last successful run delivered: end without an output (the default), or hand on that version. */
  whenUnchanged?: "skip" | "pass";
  /** Raised by "refresh again": a different number is a different reading, so the next run publishes even if nothing changed upstream. */
  restartToken?: number;
  /** Where the data goes; defaults to a dedicated dataset for this step. */
  output?: DatasetOutputPolicy;
}

const REQUEST_TIMEOUT_MS = 60_000;

async function defaultHfToken(): Promise<string | null> {
  const { getHfToken } = await import("@/lib/huggingface/token");
  return getHfToken();
}

interface HubInfo {
  sha?: string;
  siblings?: { rfilename?: string }[];
}

export const refreshHuggingFaceAdapter: OperationAdapter<RefreshHuggingFaceAdapterConfig> = {
  operationId: "data.refreshHuggingFace",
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
    // What it returns depends on what the dataset holds right now.
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: RefreshHuggingFaceAdapterConfig): Promise<ValidateResult> {
    const parsed = refreshHuggingFaceAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const problem = huggingFaceDatasetProblem(parsed.data.dataset) ?? repoPathProblem(parsed.data.file) ?? revisionProblem(parsed.data.revision);
    if (problem) return { ok: false, issues: [{ severity: "error", message: problem }] };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<RefreshHuggingFaceAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const ref = parseHuggingFaceDataset(config.dataset);
    const problem = huggingFaceDatasetProblem(config.dataset) ?? repoPathProblem(config.file) ?? revisionProblem(config.revision);
    if (!ref || problem) return fail(problem ?? "That isn't a Hugging Face dataset.");
    const revision = config.revision?.trim() || "main";
    const source = `Hugging Face ${ref.owner}/${ref.name}`;

    // The saved token, when the step is set to use it. Held in this function only, and sent to nothing but huggingface.co.
    let token: string | null = null;
    if (config.useSavedToken) {
      const getToken = (ctx.runtimeServices?.getHfToken as (() => Promise<string | null>) | undefined) ?? defaultHfToken;
      token = (await getToken())?.trim() || null;
      if (!token) return fail("No Hugging Face token is saved in this browser. Add one in Data Hub (Add data → Hugging Face), or turn off “Use my Hugging Face token” in this step's settings, then run it again.");
    }
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const onCancel = () => controller.abort();
    ctx.cancellationSignal?.addEventListener("abort", onCancel);
    const failedRequest = (what: string, err: unknown): ExecuteResult => {
      if (controller.signal.aborted) return fail(ctx.cancellationSignal?.aborted ? "Cancelled." : `${what}: the Hub didn't answer within ${REQUEST_TIMEOUT_MS / 1000} s.`);
      return fail(`${what}: ${err instanceof Error ? err.message : String(err)}. This is usually no network, or the Hub not allowing the request from here.`);
    };

    let bytes: Uint8Array;
    let commit: string;
    let fileName: string;
    let contentType: string;
    const signature = huggingFaceSignature(config);
    try {
      // The dataset's latest commit, and what files it holds.
      ctx.onProgress?.(null, `Asking Hugging Face about ${ref.owner}/${ref.name}…`);
      let infoResponse: Response;
      try {
        infoResponse = await fetch(datasetInfoUrl(ref, revision), { signal: controller.signal, credentials: "omit", cache: "no-store", headers });
      } catch (err) {
        return failedRequest(`Couldn't reach Hugging Face`, err);
      }
      // The Hub answers 401 for a name that doesn't exist (so a private dataset's existence isn't given away) as well as for a private one.
      if (infoResponse.status === 404 || infoResponse.status === 401 || infoResponse.status === 403) {
        const where = `${source}${revision === "main" ? "" : ` at "${revision}"`}`;
        if (token) {
          return fail(
            infoResponse.status === 401
              ? `Hugging Face doesn't accept the token saved in this browser for ${where}, it may be wrong or have expired. Save a new one in Data Hub (Add data → Hugging Face). If you are sure it is current, check the dataset's name: the Hub answers 401 for a name that doesn't exist when the login it was given isn't accepted.`
              : `${where} wasn't found, or the saved token can't read it. Check the name, and that the account that owns the token has access to the dataset.`,
          );
        }
        return fail(`${where} wasn't found, or it is private or gated. Check the name (the Hub gives the same answer for a name that doesn't exist). For a private or gated dataset, turn on “Use my Hugging Face token” in this step's settings.`);
      }
      if (!infoResponse.ok) return fail(`Hugging Face answered ${infoResponse.status} ${infoResponse.statusText} for ${source}.`.trim());
      const info = (await infoResponse.json().catch(() => ({}))) as HubInfo;
      if (typeof info.sha !== "string" || !/^[0-9a-f]{7,64}$/i.test(info.sha)) return fail(`Hugging Face didn't say which commit ${source} is at, so it can't be refreshed.`);
      commit = info.sha;

      // The same commit as last time: nothing to download.
      const mark = await lastCommittedWatermark(config.projectId, ctx.definitionId, ctx.nodeId, ctx.runId);
      const sameSettings = !!mark && mark.signature === signature;
      if (mark && sameSettings && mark.upstream?.commit === commit) return deliverUnchanged(ctx, { operationId: "data.refreshHuggingFace", source, mark });

      const names = (info.siblings ?? []).map((s) => s.rfilename).filter((n): n is string => typeof n === "string");
      const chosen = chooseTableFile(names, config.file);
      if (!chosen.ok) return fail(chosen.message.replace("The download has", `${source} has`).replace("The download", source));

      ctx.onProgress?.(null, `Downloading ${chosen.name} from ${source}…`);
      let response: Response;
      try {
        response = await fetch(datasetFileUrl(ref, commit, chosen.name), { signal: controller.signal, credentials: "omit", cache: "no-store", headers });
      } catch (err) {
        return failedRequest(`Couldn't download ${chosen.name}`, err);
      }
      // A gated dataset lists its files to anyone but gives them out only to a signed-in person who has accepted its terms.
      if (response.status === 401 || response.status === 403) {
        return fail(
          token
            ? `Hugging Face won't give out ${chosen.name} to the saved token: ${source} is gated. Open the dataset on huggingface.co with the account that owns the token and accept its terms.`
            : `Hugging Face won't give out ${chosen.name} without a login: ${source} is gated. Turn on “Use my Hugging Face token” in this step's settings (and accept the dataset's terms on huggingface.co first).`,
        );
      }
      if (!response.ok) return fail(`Hugging Face answered ${response.status} ${response.statusText} for ${chosen.name}.`.trim());
      const body = await readBody(response, MAX_FETCH_BYTES);
      if ("tooLarge" in body) return fail(`${chosen.name} is larger than ${MAX_FETCH_BYTES / (1024 * 1024)} MB (${(body.tooLarge / (1024 * 1024)).toFixed(1)} MB or more), which is more than a pipeline step reads.`);
      bytes = body;
      fileName = chosen.name.split("/").pop() ?? chosen.name;
      contentType = response.headers.get("content-type") ?? "";

      if (bytes.length === 0) return fail(`${chosen.name} is empty.`);
      const contentHash = await hashBlob(new Blob([bytes as BlobPart]));
      const upstream = { version: null, lastUpdated: null, commit };
      // A newer commit that left this file as it was: still nothing new, and now the commit is known.
      if (mark && sameSettings && mark.contentHash === contentHash) return deliverUnchanged(ctx, { operationId: "data.refreshHuggingFace", source, mark: { ...mark, upstream }, bytes: bytes.length });

      return await deliverFile(ctx, {
        operationId: "data.refreshHuggingFace",
        source,
        versionLabel: `From ${source} @ ${commit.slice(0, 7)} (${fileName})`,
        file: { bytes, fileName, contentType },
        why: !mark ? "First refresh" : !sameSettings ? "Settings changed" : "The dataset has newer data",
        watermark: { signature, contentHash, upstream },
      });
    } finally {
      clearTimeout(timer);
      ctx.cancellationSignal?.removeEventListener("abort", onCancel);
    }
  },
};
