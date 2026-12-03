// A model that runs in the browser itself (module plan M12, Route 2). Experimental, and off until turned on: the measured small models get about half of the edits right
// (docs/module-plans/M12-offline-canvas-copilot.md §15), so it is asked only what the typed-command grammar does not read, and what it says is shown as a proposal like any other.
// The model runs in a worker (public/webllm-worker.js). With Offline AI on, only a model already downloaded is used: downloading would reach the internet.

import { isOfflineAi } from "../offline";
import { runtimeWorkerUrl } from "../runtime-assets";
import { extractJson, LocalModelError, type StructuredAnswer, type StructuredRequest } from "./client";

export const BROWSER_MODEL = { id: "Qwen2.5-1.5B-Instruct-q4f16_1-MLC", label: "Qwen 2.5 1.5B", download: "about 1 GB" } as const;

/** An answer that has not come by now is not coming: when the in-browser grammar fails, the engine never answers at all. */
const ANSWER_TIMEOUT_MS = 180_000;

const SETTING = "dlway:ai:browser-model";
const listeners = new Set<() => void>();

export function subscribeBrowserModel(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function browserModelOn(): boolean {
  try {
    return localStorage.getItem(SETTING) === "on";
  } catch {
    return false;
  }
}

export function setBrowserModelOn(on: boolean): void {
  try {
    if (on) localStorage.setItem(SETTING, "on");
    else localStorage.removeItem(SETTING);
  } catch {
    // Not kept this time.
  }
  listeners.forEach((listener) => listener());
}

type WorkerLike = { postMessage(message: unknown): void; onmessage: ((event: MessageEvent) => void) | null; onerror: ((event: unknown) => void) | null; terminate(): void };

// The worker is told the installation's runtime mirror, if there is one, and takes the library and weights from it.
const realWorker = () => new Worker(runtimeWorkerUrl("/webllm-worker.js"), { type: "module" }) as unknown as WorkerLike;
let make: () => WorkerLike = realWorker;
let worker: WorkerLike | null = null;
let counter = 0;
const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; progress?: (fraction: number, text: string) => void }>();

/** For a test: another worker in place of the real one. */
export function setBrowserModelWorkerForTests(factory: (() => WorkerLike) | null): void {
  make = factory ?? realWorker;
  worker?.terminate();
  worker = null;
  waiting.clear();
}

function stop(reason: Error): void {
  worker?.terminate();
  worker = null;
  for (const entry of waiting.values()) entry.reject(reason);
  waiting.clear();
}

function ask<T>(message: Record<string, unknown>, options: { signal?: AbortSignal; progress?: (fraction: number, text: string) => void } = {}): Promise<T> {
  if (!worker) {
    worker = make();
    worker.onmessage = (event: MessageEvent<{ id: number; type: string; result?: unknown; message?: string; progress?: number; text?: string }>) => {
      const { id, type } = event.data;
      const entry = waiting.get(id);
      if (!entry) return;
      if (type === "progress") return entry.progress?.(event.data.progress ?? 0, event.data.text ?? "");
      waiting.delete(id);
      if (type === "done") entry.resolve(event.data.result);
      else entry.reject(new LocalModelError("refused", event.data.message ?? "The in-browser model failed."));
    };
    worker.onerror = () => stop(new LocalModelError("unreachable", "The in-browser model's worker failed to start."));
  }
  const id = ++counter;
  return new Promise<T>((resolve, reject) => {
    const abort = () => stop(new LocalModelError("aborted", "Stopped."));
    options.signal?.addEventListener("abort", abort, { once: true });
    waiting.set(id, {
      resolve: (value) => {
        options.signal?.removeEventListener("abort", abort);
        resolve(value as T);
      },
      reject: (error) => {
        options.signal?.removeEventListener("abort", abort);
        reject(error);
      },
      progress: options.progress,
    });
    worker!.postMessage({ id, model: BROWSER_MODEL.id, ...message });
  });
}

export const browserModelCached = () => ask<boolean>({ type: "cached" });

async function allowed(): Promise<void> {
  if (isOfflineAi() && !(await browserModelCached())) throw new LocalModelError("refused", "Offline AI is on and the in-browser model is not downloaded yet. Turn Offline AI off, download it in Settings → AI, then turn it on again.");
}

/** Downloads (the first time) and loads the model. */
export async function loadBrowserModel(options: { signal?: AbortSignal; progress?: (fraction: number, text: string) => void } = {}): Promise<void> {
  await allowed();
  await ask({ type: "load" }, options);
}

/** One structured answer from the in-browser model, in the shape the local server's client gives. */
export async function chatInBrowser(request: StructuredRequest, options: { signal?: AbortSignal; progress?: (fraction: number, text: string) => void } = {}): Promise<StructuredAnswer> {
  await allowed();
  const messages: { role: string; content: string }[] = [{ role: "system", content: request.system }, { role: "user", content: request.user }];
  if (request.repair) messages.push({ role: "assistant", content: request.repair.previous }, { role: "user", content: `That answer cannot be used: ${request.repair.problems}\nAnswer again with the corrected JSON object only.` });
  // loading first, so that the limit below is for the answer alone: a first download takes as long as it takes
  await ask({ type: "load" }, options);
  const timer = setTimeout(() => stop(new LocalModelError("timeout", "The in-browser model did not answer, and was stopped. Ask again, or say it as a typed command.")), ANSWER_TIMEOUT_MS);
  const raw = await ask<string>({ type: "complete", messages, schema: request.schema, maxTokens: request.maxTokens ?? 500 }, options).finally(() => clearTimeout(timer));
  if (!raw.trim()) throw new LocalModelError("bad-response", "The model sent an empty answer.");
  return { json: extractJson(raw), raw, support: "schema" };
}
