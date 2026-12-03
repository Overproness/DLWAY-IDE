// GLM-OCR run in the browser (OCR plan P4, experimental): its name and size for the screens, and the line to its worker (public/glm-ocr-worker.js). Loaded lazily by the reading job.

export const GLM_OCR = {
  id: "onnx-community/GLM-OCR-ONNX",
  label: "GLM-OCR",
  download: "about 600 MB",
  pace: "It runs on this computer's graphics card and needs 16-bit shader support; expect half a minute to a few minutes a page. It reads ordinary tables and equations well, and fails on very dense tables.",
} as const;

type WorkerLike = { postMessage(message: unknown): void; onmessage: ((event: MessageEvent) => void) | null; onerror: ((event: unknown) => void) | null; terminate(): void };

let make: () => WorkerLike = () => new Worker("/glm-ocr-worker.js", { type: "module" }) as unknown as WorkerLike;

/** For a test: another worker in place of the real one. */
export function setGlmWorkerForTests(factory: (() => WorkerLike) | null): void {
  make = factory ?? (() => new Worker("/glm-ocr-worker.js", { type: "module" }) as unknown as WorkerLike);
}

export interface GlmSession {
  /** The words on the page, as the model reads them. */
  read(imageUrl: string, signal: AbortSignal): Promise<string>;
  close(): void;
}

/** One worker for a run of pages: the model is loaded once and freed when the run ends. */
export function openGlm(options: { onProgress?: (text: string) => void; timeoutMs?: number } = {}): GlmSession {
  const worker = make();
  const waiting = new Map<number, { resolve: (text: string) => void; reject: (error: Error) => void }>();
  let counter = 0;
  const fail = (error: Error) => {
    for (const entry of waiting.values()) entry.reject(error);
    waiting.clear();
    worker.terminate();
  };
  worker.onmessage = (event: MessageEvent<{ id: number; type: string; result?: string; message?: string; text?: string }>) => {
    const { id, type } = event.data;
    if (type === "progress") return options.onProgress?.(event.data.text ?? "");
    const entry = waiting.get(id);
    if (!entry) return;
    waiting.delete(id);
    if (type === "done") entry.resolve(event.data.result ?? "");
    else entry.reject(new Error(event.data.message ?? "GLM-OCR failed."));
  };
  worker.onerror = () => fail(new Error("GLM-OCR's worker could not start."));
  return {
    read(imageUrl, signal) {
      signal.throwIfAborted();
      const id = ++counter;
      return new Promise<string>((resolve, reject) => {
        // a model that stops answering (a lost graphics device) must not hold the run for ever
        const timer = setTimeout(() => fail(new Error("GLM-OCR did not answer, and was stopped.")), options.timeoutMs ?? 15 * 60_000);
        const abort = () => fail(new DOMException("Cancelled", "AbortError"));
        signal.addEventListener("abort", abort, { once: true });
        const settle = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
        };
        waiting.set(id, { resolve: (text) => (settle(), resolve(text)), reject: (error) => (settle(), reject(error)) });
        worker.postMessage({ id, type: "read", model: GLM_OCR.id, image: imageUrl });
      });
    },
    close() {
      fail(new Error("Closed."));
    },
  };
}
