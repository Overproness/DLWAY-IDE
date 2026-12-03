// Reading pages of a stored source with a model: the user's own AI provider, a model on this computer, or one in the browser (localReaders.ts).
//
// This is the opt-in second reading: the pages a person chose are rendered as JPEG images and sent,
// one request each, to the model the Research connection points at, which transcribes them. Every
// page's reply is saved the moment it arrives (it was paid for in requests and tokens, and a cancel
// or a closed tab must not make a person pay twice); the source's own pages are rewritten once, at
// the end. Consent is checked by whoever starts this (the screens refuse to without it); this module
// only does the work, and takes the renderer and the reader as parameters so all of it is testable
// without a browser or a network.

import { del, get, put } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { getBlobByHash, releaseBlob } from "@/lib/dataHub/storage/opfs";
import type { ContentHash } from "@/lib/dataHub/model/types";
import type { QuarterTurn } from "@/lib/dataHub/parse/ocr/rotation";
import type { PageRenderer } from "@/lib/dataHub/parse/ocr/types";
import { AIError } from "@/lib/ai/errors";
import { LocalModelError } from "@/lib/ai/local/client";
import { claimDocument, DOCUMENT_BUSY } from "../documentLock";
import { fingerprint, sha256 } from "../hash";
import { RESEARCH_LIMITS } from "../limits";
import { assertResearchOwner, listDocuments, saveDocument } from "../repository";
import { loadPages, storePages } from "../storage";
import { detachAnalyses } from "./detach";
import { documentAfterPages } from "./ocrPages";
import { applyVisionReading, localReadingText } from "./visionPages";

export interface VisionPageReader {
  (page: number, image: { mime: "image/jpeg"; data: string }, hint: string, signal: AbortSignal): Promise<{ text: string; provider: string; model: string }>;
}

export interface VisionOptions {
  signal: AbortSignal;
  sessionId: string;
  /** The pages to read. */
  pages: number[];
  turn?: QuarterTurn;
  report?: (stage: string, done: number, total: number) => void;
  openRenderer?: (pdf: ArrayBuffer) => Promise<PageRenderer>;
  read?: VisionPageReader;
  /** How many pages are read at once (a model on this computer or in the browser takes one at a time). */
  lanes?: number;
}

export interface VisionSummary {
  read: number;
  failed: number[];
}

/** Errors that mean no further page will do any better: the run stops, and what was read stays saved. */
const STOPS_THE_RUN = new Set(["BUDGET_EXCEEDED", "AUTH_REQUIRED", "AWAITING_CREDENTIALS", "AI_DISABLED", "PROVIDER_AUTH_FAILED", "CAPABILITY_UNSUPPORTED", "MODEL_UNAVAILABLE", "PROVIDER_REFUSAL"]);
const LANES = RESEARCH_LIMITS.aiCalls;
/** The same for a model on this computer: a server that is gone, an address that is not here, or a model that takes no pictures. */
const LOCAL_STOPS = new Set(["unreachable", "not-local", "refused"]);
const ATTEMPTS = 3;

const defaultOpenRenderer = async (pdf: ArrayBuffer) => (await import("@/lib/dataHub/parse/ocr/renderPage")).openPageRenderer(pdf);
const defaultReader = (sessionId: string): VisionPageReader => async (page, image, hint, signal) => {
  const { researchPageReading } = await import("@/lib/ai/client");
  return researchPageReading(sessionId, page, image, hint, signal);
};

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/**
 * The page as a JPEG of about `ocrImagePixels` on its long side and no more than `ocrImageBytes`:
 * the quality is lowered, then the size, until it fits. Returns null when nothing small enough could be made.
 */
export async function renderPageImage(renderer: PageRenderer, page: { page: number; width: number; height: number }, turn: QuarterTurn, signal: AbortSignal): Promise<{ mime: "image/jpeg"; data: string; bytes: number } | null> {
  const long = Math.max(page.width, page.height);
  let dpi = Math.min(300, (RESEARCH_LIMITS.ocrImagePixels / long) * 72);
  for (let shrink = 0; shrink < 3; shrink++) {
    for (const quality of [0.85, 0.7, 0.55]) {
      const rendered = await renderer.renderPage(page.page, dpi, signal, { format: "jpeg", quality, ...(turn ? { turn } : {}) });
      if (rendered.image.size <= RESEARCH_LIMITS.ocrImageBytes) return { mime: "image/jpeg", data: await toBase64(rendered.image), bytes: rendered.image.size };
    }
    dpi *= 0.75;
  }
  return null;
}

export async function visionDocument(projectId: string, documentId: string, options: VisionOptions): Promise<VisionSummary> {
  assertResearchOwner(projectId);
  const release = claimDocument(documentId);
  if (!release) throw new Error(DOCUMENT_BUSY);
  try {
    return await readPages(projectId, documentId, options);
  } finally {
    release();
  }
}

async function readPages(projectId: string, documentId: string, options: VisionOptions): Promise<VisionSummary> {
  const { signal } = options;
  const report = options.report ?? (() => {});
  const document = (await listDocuments(projectId)).find((item) => item.id === documentId);
  if (!document) throw new Error("This source was removed.");
  const pages = await loadPages(document);
  const wanted = new Set(options.pages);
  const targets = pages.filter((page) => wanted.has(page.page));
  if (!targets.length) throw new Error("This source has none of the pages asked for.");
  if (!document.blobHash) throw new Error("The original PDF is not stored in this browser, so its pages cannot be sent as images. Add the PDF again.");
  const blob = await getBlobByHash(projectId, document.blobHash as ContentHash);
  if (!blob) throw new Error("The original PDF is no longer in this browser's storage. Add the PDF again.");
  const bytes = await blob.arrayBuffer();
  if ((await sha256(new Uint8Array(bytes))) !== document.hash) throw new Error("The stored PDF does not match this source. Add the PDF again.");

  const turn = options.turn ?? 0;
  const read = options.read ?? defaultReader(options.sessionId);
  // A saved reply only counts for these exact pages and this turn of the page.
  const signature = await fingerprint({ parsed: document.parsedHash, hash: document.hash, turn, v: 1 });
  const db = await openStudioDb();
  const keyOf = (page: number) => `research:vision:${document.id}:${signature}:${page}`;
  type Saved = { text: string; provider: string; model: string };
  const readings = new Map<number, Saved>();
  for (const page of targets) {
    const saved = await get<{ value: Saved }>(db, "kv", keyOf(page.page));
    if (saved) readings.set(page.page, saved.value);
  }
  const total = targets.length;
  const failed: number[] = [];
  const queue = targets.filter((page) => !readings.has(page.page));
  let fatal: unknown;
  let why: unknown;

  let renderer: PageRenderer | undefined;
  try {
    if (queue.length) {
      report(readings.size ? `AI reading · resuming at page ${queue[0].page}` : "Preparing the pages", readings.size, total);
      renderer = await (options.openRenderer ?? defaultOpenRenderer)(bytes);
      const pageRenderer = renderer;
      const lane = async () => {
        for (let page = queue.shift(); page && !fatal; page = queue.shift()) {
          signal.throwIfAborted();
          try {
            const image = await renderPageImage(pageRenderer, page, turn, signal);
            if (!image) throw new Error("The page could not be made small enough to send.");
            const hint = (localReadingText(page) ?? "").slice(0, RESEARCH_LIMITS.ocrHintChars);
            report(`AI reading · page ${page.page}`, readings.size + failed.length, total);
            const reply = await withRetries(() => read(page.page, { mime: image.mime, data: image.data }, hint, signal), signal);
            const saved: Saved = { text: reply.text, provider: reply.provider, model: reply.model };
            await put(db, "kv", { key: keyOf(page.page), projectId, value: saved });
            readings.set(page.page, saved);
          } catch (error) {
            if (signal.aborted) throw error;
            if ((error instanceof AIError && STOPS_THE_RUN.has(error.code)) || (error instanceof LocalModelError && LOCAL_STOPS.has(error.code))) {
              fatal = error;
              return;
            }
            failed.push(page.page);
            why = error;
          }
          report(`AI reading · page ${readings.size + failed.length} of ${total}`, readings.size + failed.length, total);
        }
      };
      // The app's own reader asks how many pages its provider takes at once; one passed in (a test's) gets the usual number.
      const lanes = options.lanes ?? (options.read ? LANES : (await import("@/lib/ai/client")).pageReadingLanes());
      await Promise.all(Array.from({ length: Math.min(lanes, queue.length) }, lane));
    }
  } finally {
    await renderer?.destroy().catch(() => {});
  }
  signal.throwIfAborted();
  // Pages already read are saved above and a later run starts from them.
  if (fatal) throw fatal;
  // the reason of the last page that failed, since with every page failing it is usually the same for all
  if (!readings.size) throw new Error(why instanceof Error ? `None of the pages could be read. ${why.message}` : "None of the pages could be read.");

  assertResearchOwner(projectId);
  const at = Date.now();
  const merged = pages.map((page) => {
    const reading = readings.get(page.page);
    return reading ? applyVisionReading(page, reading.text, { provider: reading.provider, model: reading.model, at }) : page;
  });
  const parsedHash = await storePages(projectId, document.id, merged);
  await saveDocument(documentAfterPages(document, pages, merged, parsedHash));
  if (document.parsedHash && document.parsedHash !== parsedHash) await releaseBlob(projectId, document.parsedHash as ContentHash).catch(() => {});
  await Promise.all(targets.map((page) => del(db, "kv", keyOf(page.page)).catch(() => {})));
  await detachAnalyses(projectId, document.id);
  return { read: readings.size, failed };
}

/** A request that fails in a way that may pass (the provider is busy) is tried again, a little later each time. */
async function withRetries<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof AIError) || !error.retryable || attempt >= ATTEMPTS || signal.aborted) throw error;
      const wait = Math.min(10_000, error.retryAfterMs ?? 1000 * attempt);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", abort);
          resolve();
        }, wait);
        const abort = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        signal.addEventListener("abort", abort, { once: true });
      });
    }
  }
}
