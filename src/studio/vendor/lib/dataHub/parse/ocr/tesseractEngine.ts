// tesseract.js as an OcrEngine.
//
// tesseract.js runs recognition in workers of its own, so this module is a thin client: it is
// imported lazily (the whole OCR path stays out of every other bundle), and its worker, its
// WebAssembly core and the English model are all served from this app's own origin.
//
// The package's prebuilt browser bundle is imported rather than the package entry. The entry
// chooses between its Node and browser workers through the legacy `browser` field, which not every
// bundler follows; the bundle has no such choice to make. It is the UMD build, not the ESM one next
// to it: the package declares itself CommonJS, and Turbopack refuses an ES module inside one.

import { currentWorkerCount, ocrAssetBase, usesBundledLanguages } from "./ocrAssets";
import { startWithin } from "./startWithin";
import type { OcrEngine, OcrRecognition } from "./types";

export interface TesseractEngineOptions {
  languages?: string[];
  /** The most pages that can be read at once; the engine starts no more workers than that, or than the device suits. */
  workers?: number;
  /** Engine-reported status ("loading language traineddata", …) with progress 0-1 where it has one. */
  onStatus?: (status: string, progress: number) => void;
  signal?: AbortSignal;
}

export async function createTesseractEngine(options: TesseractEngineOptions = {}): Promise<OcrEngine> {
  const base = ocrAssetBase();
  if (!base) throw new Error("The OCR engine files are not installed. Run npm install and restart the app.");
  options.signal?.throwIfAborted();

  const loaded = await import("tesseract.js/dist/tesseract.min.js");
  // A CommonJS module comes back as its exports, or as a namespace that holds them as its default.
  const api = (loaded as { default?: typeof loaded.default }).default ?? (loaded as unknown as typeof loaded.default);
  const languages = options.languages?.length ? options.languages : ["eng"];
  const count = Math.max(1, Math.min(options.workers ?? Infinity, currentWorkerCount()));
  const scheduler = api.createScheduler();
  let disposed = false;

  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    await scheduler.terminate().catch(() => {});
  };
  const onAbort = () => void dispose();
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    // generous, for a first download over a slow line; a worker that cannot be fetched at all never answers
    await startWithin(Promise.all(
      Array.from({ length: count }, async () => {
        const worker = await api.createWorker(languages, api.OEM.LSTM_ONLY, {
          workerPath: `${base}/worker.min.js`,
          corePath: base,
          // The bundled English model is cached by the browser like any other file of the app; any
          // other language is fetched from the CDN and kept by the engine for offline use.
          ...(usesBundledLanguages(languages) ? { langPath: base, cacheMethod: "none" } : {}),
          logger: (message) => options.onStatus?.(message.status, message.progress),
        });
        // Fully automatic page segmentation: the library default reads a page as one block, which
        // runs the lines of two columns together. The engine's DPI hint made no measurable difference,
        // but its notice that it had to guess the resolution is printed to the console as an error for
        // every page; sending the engine's own diagnostics to /dev/null silences that and nothing else.
        await worker.setParameters({ tessedit_pageseg_mode: api.PSM.AUTO, preserve_interword_spaces: "1", debug_file: "/dev/null" });
        scheduler.addWorker(worker);
      }),
    ), 5 * 60_000, "The OCR engine did not start. Check the connection, then try again.");
    options.signal?.throwIfAborted();
  } catch (error) {
    options.signal?.removeEventListener("abort", onAbort);
    await dispose();
    throw error;
  }

  return {
    id: "tesseract.js",
    languages,
    workers: count,
    async recognize(image: Blob): Promise<OcrRecognition> {
      if (disposed) throw new DOMException("Cancelled", "AbortError");
      try {
        const { data } = await scheduler.addJob("recognize", image, {}, { text: true, blocks: true });
        return { blocks: data.blocks ?? [], confidence: data.confidence, version: data.version };
      } catch (error) {
        // Terminating the workers rejects what they were reading; that is a cancel, not a failure.
        if (disposed) throw new DOMException("Cancelled", "AbortError");
        throw error;
      }
    },
    async dispose() {
      options.signal?.removeEventListener("abort", onAbort);
      await dispose();
    },
  };
}
