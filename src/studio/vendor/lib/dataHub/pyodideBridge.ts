import type { DataHubCell } from "./types";
import { runtimeWorkerUrl } from "@/lib/ai/runtime-assets";

export interface PyodideDatasetResult {
  kind: "tabular" | "tensor-listing";
  headers: string[];
  rows: DataHubCell[][];
}

interface PendingRequest {
  resolve: (result: PyodideDatasetResult) => void;
  reject: (error: Error) => void;
  onStatus?: (text: string) => void;
}

let worker: Worker | null = null;
let readyPromise: Promise<void> | null = null;
let requestCounter = 0;
const pending = new Map<string, PendingRequest>();

function ensureWorker(): { worker: Worker; ready: Promise<void> } {
  if (!worker) {
    const w = new Worker(runtimeWorkerUrl("/pyodide-worker.js"));
    worker = w;
    readyPromise = new Promise<void>((resolve, reject) => {
      w.onmessage = (e: MessageEvent) => {
        const data = e.data as { type: string; id?: string; text?: string; message?: string; result?: string };
        if (data.type === "ready") {
          resolve();
          return;
        }
        if (data.type === "init-error") {
          reject(new Error("Failed to initialize the Python engine."));
          return;
        }

        const req = data.id ? pending.get(data.id) : undefined;
        if (!req) return;

        if (data.type === "output") {
          req.onStatus?.(data.text ?? "");
        } else if (data.type === "parse-dataset-result") {
          pending.delete(data.id!);
          try {
            req.resolve(JSON.parse(data.result ?? "{}") as PyodideDatasetResult);
          } catch (err) {
            req.reject(err instanceof Error ? err : new Error(String(err)));
          }
        } else if (data.type === "parse-dataset-error") {
          pending.delete(data.id!);
          req.reject(new Error(data.message || "Failed to parse dataset via the Python engine."));
        }
      };
      w.onerror = () => reject(new Error("The Python engine worker failed to load."));
    });
  }
  return { worker, ready: readyPromise! };
}

/**
 * Parses a SAS/Stata/MATLAB(<=v7.2)/ORC file entirely in-browser via the
 * existing Pyodide worker (lazily spawned + downloaded on first use). Data
 * never leaves the browser.
 */
export async function parseDatasetViaPyodide(
  formatId: "stata" | "sas" | "mat" | "orc" | "tfrecord",
  buffer: ArrayBuffer,
  fileName: string,
  onStatus?: (text: string) => void,
): Promise<PyodideDatasetResult> {
  const { worker: w, ready } = ensureWorker();
  onStatus?.("Loading Python engine (first use downloads ~20MB)...");
  await ready;

  const id = `ds_${++requestCounter}`;
  return new Promise<PyodideDatasetResult>((resolve, reject) => {
    pending.set(id, { resolve, reject, onStatus });
    w.postMessage({ type: "parse-dataset", id, formatId, buffer, fileName }, [buffer]);
  });
}
