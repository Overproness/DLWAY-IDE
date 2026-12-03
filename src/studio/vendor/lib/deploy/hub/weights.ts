// Copying a model's weights into the bundle, so a published page does not depend on the Hugging Face Hub staying as it is: the files transformers.js reads, fetched from
// the Hub at the commit the deployment is pinned to, laid out the way it reads a folder of models. A gated or private model is refused: its owner has not said that anyone
// may have a copy, and a published page would hand one to everyone.

import { contentTypeOf, type BundleFile } from "../bundle/files";
import { weightFilesFor, type HubDtype, type HubFacts, type HubFile } from "./facts";
import { HUB_MODEL_DIR, type HubSource } from "./source";

/** Above this a copy is not made: the files are held in memory while the page is built and stored in the browser, and a site this large is not a thing a phone can open. */
export const MAX_COPY_BYTES = 800 * 1024 * 1024;
/** GitHub does not take a file larger than this, however it is sent. */
export const GITHUB_FILE_LIMIT = 100 * 1024 * 1024;

export type WeightPlan = { ok: true; files: HubFile[]; totalBytes: number; largestBytes: number } | { ok: false; reason: string };

/** Whether the page may run the model on the graphics chip: when it is told to, and, left to decide, for a model that writes text. */
export function mayUseGpu(source: Pick<HubSource, "device" | "task">): boolean {
  return source.device === "webgpu" || (source.device === "auto" && source.task === "text-generation");
}

/** Which precisions a page needs to have on hand: the processor's, which every device can fall back to, and the graphics chip's where the page may use it. */
export function dtypesNeeded(source: Pick<HubSource, "device" | "task" | "dtype">): HubDtype[] {
  return mayUseGpu(source) ? [source.dtype.cpu, source.dtype.gpu] : [source.dtype.cpu];
}

/** What a copy would hold, or why there cannot be one. Pure. */
export function planWeights(facts: HubFacts | null, source: Pick<HubSource, "device" | "task" | "dtype" | "modelId">): WeightPlan {
  if (!facts) return { ok: false, reason: "The Hub could not be asked about this model, so its files are not known. Try again when the connection is back." };
  if (facts.gated !== false) return { ok: false, reason: `${facts.modelId} is gated: its owner has not allowed everyone to have a copy, so it cannot be put in a published page. Leave the weights on the Hub, where each visitor accepts the terms themselves.` };
  if (facts.private) return { ok: false, reason: `${facts.modelId} is private, so a copy of it cannot be put in a published page.` };
  if (!facts.runs.ok) return { ok: false, reason: facts.runs.reason ?? "transformers.js cannot run this model." };
  const { files, missing } = weightFilesFor(facts, dtypesNeeded(source));
  if (missing.length > 0) return { ok: false, reason: `The repository has no ${missing.join(" or ")} files for this model. Choose another precision.` };
  const totalBytes = files.reduce((n, f) => n + f.size, 0);
  if (totalBytes > MAX_COPY_BYTES) return { ok: false, reason: `A copy would be ${Math.round(totalBytes / 1024 / 1024)} MB, more than the ${MAX_COPY_BYTES / 1024 / 1024} MB a page can reasonably carry. Choose a smaller precision, or leave the weights on the Hub.` };
  return { ok: true, files, totalBytes, largestBytes: Math.max(0, ...files.map((f) => f.size)) };
}

export interface FetchWeightsOptions {
  modelId: string;
  /** The commit to copy. A copy of "the latest" would not be the same tomorrow. */
  revision: string;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
}

const copies = new Map<string, Promise<BundleFile[]>>();

/** Forgets the copies held for this session, which can be a lot of memory. */
export const forgetCopies = () => copies.clear();

async function fetchFile(file: HubFile, options: FetchWeightsOptions, report: (bytes: number) => void): Promise<BundleFile> {
  const fetchFn = options.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const url = `https://huggingface.co/${options.modelId}/resolve/${options.revision}/${file.path.split("/").map(encodeURIComponent).join("/")}`;
  const response = await fetchFn(url, { signal: options.signal });
  if (!response.ok) throw new Error(`Hugging Face answered ${response.status} for ${file.path}.`);
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (response.body) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      length += value.length;
      report(value.length);
    }
  } else {
    const whole = new Uint8Array(await response.arrayBuffer());
    chunks.push(whole);
    length = whole.length;
    report(length);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return { path: `${HUB_MODEL_DIR}${options.modelId}/${file.path}`, bytes, contentType: contentTypeOf(file.path) };
}

/**
 * The files of a plan, fetched one after another and laid out as `model/<id>/<path>`. The same plan is fetched once per session, so editing the page does not download the
 * model again each time.
 */
export function fetchWeights(plan: Extract<WeightPlan, { ok: true }>, options: FetchWeightsOptions): Promise<BundleFile[]> {
  const key = `${options.modelId}@${options.revision}|${plan.files.map((f) => f.path).join(",")}`;
  const kept = copies.get(key);
  if (kept) return kept;
  const loading = (async () => {
    const out: BundleFile[] = [];
    let done = 0;
    for (const file of plan.files) {
      out.push(await fetchFile(file, options, (bytes) => options.onProgress?.((done += bytes), plan.totalBytes)));
    }
    return out;
  })();
  copies.set(key, loading);
  loading.catch(() => copies.delete(key));
  return loading;
}
