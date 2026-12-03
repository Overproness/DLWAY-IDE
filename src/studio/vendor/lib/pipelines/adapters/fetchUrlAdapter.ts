// Fetches a file from a public URL and publishes it as the next version of a dataset — a source that refreshes itself. Each run
// downloads the file and compares its content hash with the one the last SUCCESSFUL run delivered (kept with the step's run
// record like a reading position, and committed only when the whole run succeeds): unchanged content adds no version and, by
// default, ends the step without an output so what depends on it is skipped; changed content is read (any format Data Hub
// reads) and published.
//
// Honest limits: it runs in the browser, so the server must allow cross-origin reads (raw file hosts do; sites that need a login
// don't — a CORS failure is reported as such); the URL is saved in the pipeline (and in an export of it), so don't put a secret
// in it; only http(s) URLs without credentials; files up to 100 MB; nothing runs while Studio is closed.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { deliverFile, deliverUnchanged } from "../data/deliverFile";
import { lastCommittedWatermark } from "../runs/watermark";
import { fetchUrlAdapterConfigSchema } from "../schemas";
import type { DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface FetchUrlAdapterConfig {
  projectId: string;
  url: string;
  /** What to do when the file hasn't changed since the last successful run: end without an output (the default), or hand on the version it delivered then. */
  whenUnchanged?: "skip" | "pass";
  /** Raised by "fetch again": a different number is a different reading, so the next run publishes even if the content is the same. */
  restartToken?: number;
  /** Where the data goes; defaults to a dedicated dataset for this step. */
  output?: DatasetOutputPolicy;
}

export const MAX_FETCH_BYTES = 100 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 60_000;

export const fetchUrlSignature = (config: Pick<FetchUrlAdapterConfig, "url" | "restartToken">): string => JSON.stringify({ url: config.url, restart: config.restartToken ?? 0 });

/** Why a URL can't be used, or null when it can. */
export function urlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "That doesn't look like a valid URL.";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "Only http:// and https:// URLs are supported.";
  if (url.username || url.password) return "Put no user name or password in the URL. It is saved in the pipeline.";
  return null;
}

function fileNameOf(url: URL, response: Response): string {
  const disposition = response.headers.get("content-disposition") ?? "";
  const named = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1];
  if (named) return decodeURIComponent(named);
  const last = url.pathname.split("/").filter(Boolean).pop();
  return last && last.includes(".") ? decodeURIComponent(last) : "data.csv";
}

/** Reads the body, refusing to hold more than the limit. */
export async function readBody(response: Response, limit: number): Promise<Uint8Array | { tooLarge: number }> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) return { tooLarge: declared };
  if (!response.body) {
    const all = new Uint8Array(await response.arrayBuffer());
    return all.length > limit ? { tooLarge: all.length } : all;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      return { tooLarge: total };
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export const fetchUrlAdapter: OperationAdapter<FetchUrlAdapterConfig> = {
  operationId: "data.fetchUrl",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  control: { role: "optional" },
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    // What it returns depends on the file at the URL right now.
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: FetchUrlAdapterConfig): Promise<ValidateResult> {
    const parsed = fetchUrlAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const problem = urlProblem(parsed.data.url);
    if (problem) return { ok: false, issues: [{ severity: "error", message: problem }] };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<FetchUrlAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("fetchUrlAdapter requires ctx.runtimeServices.engine (an EngineHandle).");
    const problem = urlProblem(config.url);
    if (problem) return fail(problem);
    const url = new URL(config.url.trim());

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    const onCancel = () => controller.abort();
    ctx.cancellationSignal?.addEventListener("abort", onCancel);
    let bytes: Uint8Array;
    let fileName: string;
    let contentType: string;
    try {
      ctx.onProgress?.(null, `Fetching ${url.host}…`);
      let response: Response;
      try {
        response = await fetch(url, { signal: controller.signal, credentials: "omit", cache: "no-store" });
      } catch (err) {
        if (controller.signal.aborted) return fail(ctx.cancellationSignal?.aborted ? "Cancelled." : `The server didn't answer within ${FETCH_TIMEOUT_MS / 1000} s.`);
        // The browser reports a cross-origin refusal as a bare network failure, so name the usual cause.
        return fail(`Couldn't fetch ${url.host}: ${err instanceof Error ? err.message : String(err)}. This is usually the server not allowing cross-origin reads (raw file hosts do; sites that need a login don't), or no network.`);
      }
      if (!response.ok) return fail(`${url.host} answered ${response.status} ${response.statusText}.`.trim());
      const body = await readBody(response, MAX_FETCH_BYTES);
      if ("tooLarge" in body) return fail(`The file is larger than ${MAX_FETCH_BYTES / (1024 * 1024)} MB (${(body.tooLarge / (1024 * 1024)).toFixed(1)} MB or more), which is more than a pipeline step fetches.`);
      bytes = body;
      fileName = fileNameOf(url, response);
      contentType = response.headers.get("content-type") ?? "";
    } finally {
      clearTimeout(timer);
      ctx.cancellationSignal?.removeEventListener("abort", onCancel);
    }
    if (bytes.length === 0) return fail("The file is empty.");

    const contentHash = await hashBlob(new Blob([bytes as BlobPart]));
    const signature = fetchUrlSignature(config);
    const mark = await lastCommittedWatermark(config.projectId, ctx.definitionId, ctx.nodeId, ctx.runId);
    const sameSettings = !!mark && mark.signature === signature;

    // The same content as last time: nothing new to deliver.
    if (mark && sameSettings && mark.contentHash === contentHash) return deliverUnchanged(ctx, { operationId: "data.fetchUrl", source: url.host, mark, bytes: bytes.length });

    return deliverFile(ctx, {
      operationId: "data.fetchUrl",
      source: url.host,
      versionLabel: `Fetched from ${url.host}`,
      file: { bytes, fileName, contentType },
      why: !mark ? "First fetch" : !sameSettings ? "Settings changed" : "The file changed",
      watermark: { signature, contentHash },
    });
  },
};
