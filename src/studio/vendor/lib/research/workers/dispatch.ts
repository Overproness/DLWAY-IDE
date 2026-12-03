import type { PaperPage } from "../types";
import { RESEARCH_LIMITS } from "../limits";
import { BoundedSlots } from '../concurrency';
const slots = new BoundedSlots(RESEARCH_LIMITS.parsers);
export async function extractPdf(buffer: ArrayBuffer, signal?: AbortSignal, onPage?: (page: number, total: number) => void): Promise<PaperPage[]> {
  return slots.run(async () => {
    signal?.throwIfAborted();
    return await new Promise<PaperPage[]>((resolve, reject) => {
      const worker = new Worker(new URL("./paper.worker.ts", import.meta.url), { type: "module" });
      const finish = () => { worker.terminate(); signal?.removeEventListener("abort", abort); };
      const abort = () => { finish(); reject(new DOMException("Cancelled", "AbortError")); };
      signal?.addEventListener("abort", abort, { once: true });
      worker.onerror = () => { finish(); reject(new Error("PDF worker failed. Retry this document.")); };
      worker.onmessage = event => { const data = event.data; if (data.type === "progress") onPage?.(data.page, data.total); else if (data.type === "done") { finish(); resolve(data.pages); } else { finish(); reject(new Error(data.message)); } };
      worker.postMessage({ buffer, maxPages: RESEARCH_LIMITS.documentPages }, [buffer]);
    });
  }, signal);
}
