"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ParseRequest,
  ParseResponse,
  ParsedResult,
  ParseTextOptions,
  ParseBinaryOptions,
} from "@/lib/dataHub/workers/protocol";
import type { DataHubCell, RowIndex } from "@/lib/dataHub/types";
import { buildLineIndex } from "@/lib/dataHub/parse/lineIndex";

interface PendingTask {
  resolve: (data: ParsedResult) => void;
  reject: (err: Error) => void;
  onProgress?: (done: number, total?: number) => void;
}

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
}

export interface ParsedBinaryTable extends ParsedTable {
  sheetNames?: string[];
  tableNames?: string[];
  truncated?: boolean;
}

export interface ArchiveEntry {
  path: string;
  data: Uint8Array;
}

export interface MediaMeta {
  width?: number;
  height?: number;
  exif?: Record<string, unknown>;
  durationSec?: number;
  sampleRate?: number;
  channels?: number;
  bitrate?: number;
  codec?: string;
  title?: string;
  artist?: string;
  album?: string;
  georeferenced?: boolean;
  bbox?: [number, number, number, number];
  epsgCode?: number;
  // NIfTI (.nii/.nii.gz)
  depth?: number;
  timepoints?: number;
  voxelDtype?: string;
  pixelDims?: number[];
  // DICOM (.dcm)
  rows?: number;
  columns?: number;
  modality?: string;
  bitsAllocated?: number;
}

// Some binary parsers (notably SheetJS/xlsx, which has known ReDoS CVEs in
// crafted files) can pathologically hang. Cap how long we wait and recycle the
// worker if it doesn't respond in time, so one bad file can't wedge future imports.
const PARSE_BINARY_TIMEOUT_MS = 30_000;

// The worker reports indexing progress every quarter second. This long with no word from it means it
// crashed, never loaded (a page left open across a site update can point at a worker file that is gone)
// or was stopped, and the file is indexed on this thread instead of waiting forever.
const INDEX_SILENCE_MS = 20_000;

/** Fails every request still waiting on a worker that will not answer them. */
function failAll(pendingRef: React.MutableRefObject<Map<string, PendingTask>>, message: string): void {
  const waiting = [...pendingRef.current.values()];
  pendingRef.current.clear();
  for (const task of waiting) task.reject(new Error(message));
}

function wireWorker(
  worker: Worker,
  pendingRef: React.MutableRefObject<Map<string, PendingTask>>,
  onReady: () => void,
): void {
  worker.onmessage = (e: MessageEvent<ParseResponse>) => {
    const msg = e.data;
    if (msg.type === "ready") {
      onReady();
      return;
    }
    const pending = pendingRef.current.get(msg.id);
    if (!pending) return;

    if (msg.type === "result") {
      pending.resolve(msg.data);
      pendingRef.current.delete(msg.id);
    } else if (msg.type === "progress") {
      pending.onProgress?.(msg.done, msg.total);
    } else if (msg.type === "error") {
      pending.reject(new Error(msg.message));
      pendingRef.current.delete(msg.id);
    }
  };
}

export function useFormatParser() {
  const workerRef = useRef<Worker | null>(null);
  const [ready, setReady] = useState(false);
  const pendingRef = useRef<Map<string, PendingTask>>(new Map());
  const idCounter = useRef(0);

  // Archive extraction (zip/gzip/tar) is lazy — most imports never touch it.
  const archiveWorkerRef = useRef<Worker | null>(null);
  const archivePendingRef = useRef<Map<string, PendingTask>>(new Map());
  const archiveIdCounter = useRef(0);

  const spawnWorker = useCallback(() => {
    const start = (): Worker => {
      const worker = new Worker(new URL("../lib/dataHub/workers/tabular.worker", import.meta.url));
      workerRef.current = worker;
      wireWorker(worker, pendingRef, () => setReady(true));
      worker.onerror = (event) => {
        // Only a worker that failed as a whole: a parser error inside it is answered as an "error" message.
        if (workerRef.current !== worker) return;
        event.preventDefault?.();
        setReady(false);
        worker.terminate();
        workerRef.current = null;
        failAll(pendingRef, "The file reader stopped unexpectedly. Please try again.");
        start();
      };
      return worker;
    };
    return start();
  }, []);

  useEffect(() => {
    spawnWorker();
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
      failAll(pendingRef, "The import was interrupted. Please try again.");
      archiveWorkerRef.current?.terminate();
      archiveWorkerRef.current = null;
    };
  }, [spawnWorker]);

  const nextId = () => String(++idCounter.current);

  // Checks the general worker's pending map first, then the archive worker's — an id only ever
  // lives in one of the two, so this is a real, not approximate, "cancel whichever operation this
  // id belongs to." Declared early so extractArchive (below) can close over it for real
  // signal-driven cancellation, not just a dead export nothing calls (see this function's own
  // pre-2026-09-09 history: nothing in the app could reach it at all, since none of parseBinary/
  // indexFile/extractArchive exposed their internal id to a caller).
  const cancel = useCallback((id: string) => {
    const req: ParseRequest = { type: "cancel", id };
    if (pendingRef.current.has(id)) {
      workerRef.current?.postMessage(req);
      pendingRef.current.get(id)?.reject(new Error("Cancelled"));
      pendingRef.current.delete(id);
      return;
    }
    if (archivePendingRef.current.has(id)) {
      archiveWorkerRef.current?.postMessage(req);
      archivePendingRef.current.get(id)?.reject(new Error("Cancelled"));
      archivePendingRef.current.delete(id);
    }
  }, []);

  const parseText = useCallback(
    (text: string, formatId: string, options?: ParseTextOptions): Promise<ParsedTable> => {
      return new Promise((resolve, reject) => {
        if (!workerRef.current) {
          reject(new Error("Format parser worker not ready"));
          return;
        }
        const id = nextId();
        pendingRef.current.set(id, {
          resolve: (data) => {
            if (data.kind !== "tabular") {
              reject(new Error(`Unexpected result kind "${data.kind}" for parse-text`));
              return;
            }
            resolve({ headers: data.headers, rows: data.rows });
          },
          reject,
        });
        const req: ParseRequest = { type: "parse-text", id, text, formatId, options };
        workerRef.current.postMessage(req);
      });
    },
    [],
  );

  const parseBinary = useCallback(
    (
      file: File,
      formatId: string,
      options?: ParseBinaryOptions,
      onProgress?: (done: number, total?: number) => void,
    ): Promise<ParsedBinaryTable> => {
      return new Promise((resolve, reject) => {
        if (!workerRef.current) {
          reject(new Error("Format parser worker not ready"));
          return;
        }
        const id = nextId();
        let settled = false;

        const timeoutId = setTimeout(() => {
          if (settled) return;
          settled = true;
          pendingRef.current.delete(id);
          reject(
            new Error(
              `Parsing "${file.name}" took too long (over ${PARSE_BINARY_TIMEOUT_MS / 1000}s) and was cancelled.`,
            ),
          );
          workerRef.current?.terminate();
          spawnWorker();
        }, PARSE_BINARY_TIMEOUT_MS);

        pendingRef.current.set(id, {
          resolve: (data) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeoutId);
            if (data.kind !== "tabular") {
              reject(new Error(`Unexpected result kind "${data.kind}" for parse-binary`));
              return;
            }
            resolve({
              headers: data.headers,
              rows: data.rows,
              sheetNames: data.sheetNames,
              tableNames: data.tableNames,
              truncated: data.truncated,
            });
          },
          reject: (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeoutId);
            reject(err);
          },
          onProgress,
        });
        const req: ParseRequest = { type: "parse-binary", id, file, formatId, options };
        workerRef.current.postMessage(req);
      });
    },
    [spawnWorker],
  );

  const parseMediaMeta = useCallback((file: File, formatId: string): Promise<MediaMeta> => {
    return new Promise((resolve, reject) => {
      if (!workerRef.current) {
        reject(new Error("Format parser worker not ready"));
        return;
      }
      const id = nextId();
      pendingRef.current.set(id, {
        resolve: (data) => {
          if (data.kind !== "media-meta") {
            reject(new Error(`Unexpected result kind "${data.kind}" for parse-media-meta`));
            return;
          }
          resolve({
            width: data.width,
            height: data.height,
            exif: data.exif,
            durationSec: data.durationSec,
            sampleRate: data.sampleRate,
            channels: data.channels,
            bitrate: data.bitrate,
            codec: data.codec,
            title: data.title,
            artist: data.artist,
            album: data.album,
            georeferenced: data.georeferenced,
            bbox: data.bbox,
            epsgCode: data.epsgCode,
            depth: data.depth,
            timepoints: data.timepoints,
            voxelDtype: data.voxelDtype,
            pixelDims: data.pixelDims,
            rows: data.rows,
            columns: data.columns,
            modality: data.modality,
            bitsAllocated: data.bitsAllocated,
          });
        },
        reject,
      });
      const req: ParseRequest = { type: "parse-media-meta", id, file, formatId };
      workerRef.current.postMessage(req);
    });
  }, []);

  const indexFile = useCallback(
    (file: File, onProgress?: (done: number, total?: number) => void, formatId?: string): Promise<RowIndex> => {
      const options = { quoteAware: formatId !== "jsonl", ignoreEmptyLines: formatId === "jsonl" };
      // Here, on this thread: reading is streamed, so the page stays responsive.
      const indexHere = () =>
        buildLineIndex(file, (rows) => onProgress?.(rows), undefined, options).then((r) => ({
          offsets: r.offsets,
          totalRows: r.totalRows,
        }));
      const inWorker = new Promise<RowIndex>((resolve, reject) => {
        const worker = workerRef.current;
        if (!worker) {
          reject(new Error("Format parser worker not ready"));
          return;
        }
        const id = nextId();
        let watchdog: ReturnType<typeof setTimeout> | undefined;
        const settle = () => {
          if (watchdog) clearTimeout(watchdog);
          pendingRef.current.delete(id);
        };
        const arm = () => {
          if (watchdog) clearTimeout(watchdog);
          watchdog = setTimeout(() => {
            if (!pendingRef.current.has(id)) return;
            settle();
            // A worker that went quiet may be stuck on this file: start a fresh one for what comes next.
            if (workerRef.current === worker) {
              worker.terminate();
              failAll(pendingRef, "The file reader stopped answering. Please try again.");
              spawnWorker();
            }
            reject(new Error("The file reader stopped answering"));
          }, INDEX_SILENCE_MS);
        };
        pendingRef.current.set(id, {
          resolve: (data) => {
            settle();
            if (data.kind !== "index") {
              reject(new Error(`Unexpected result kind "${data.kind}" for index`));
              return;
            }
            resolve({ offsets: data.offsets, totalRows: data.totalRows });
          },
          reject: (err) => {
            settle();
            reject(err);
          },
          onProgress: (done, total) => {
            arm();
            onProgress?.(done, total);
          },
        });
        arm();
        const req: ParseRequest = { type: "index", id, file, formatId };
        worker.postMessage(req);
      });
      // Whatever went wrong with the worker, the file itself can still be indexed.
      return inWorker.catch((err) => {
        if (err instanceof Error && err.message === "Cancelled") throw err;
        console.warn("[dataHub] indexing in the worker failed, indexing here instead:", err);
        return indexHere();
      });
    },
    [spawnWorker],
  );

  const extractArchive = useCallback(
    (
      file: File,
      formatId: string,
      onProgress?: (done: number, total?: number) => void,
      signal?: AbortSignal,
    ): Promise<ArchiveEntry[]> => {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error("Cancelled"));
          return;
        }
        if (!archiveWorkerRef.current) {
          const worker = new Worker(new URL("../lib/dataHub/workers/archive.worker", import.meta.url));
          wireWorker(worker, archivePendingRef, () => {});
          archiveWorkerRef.current = worker;
        }
        const id = String(++archiveIdCounter.current);
        const onAbort = () => cancel(id);
        signal?.addEventListener("abort", onAbort);
        archivePendingRef.current.set(id, {
          resolve: (data) => {
            signal?.removeEventListener("abort", onAbort);
            if (data.kind !== "archive") {
              reject(new Error(`Unexpected result kind "${data.kind}" for extract-archive`));
              return;
            }
            resolve(data.entries);
          },
          reject: (err) => {
            signal?.removeEventListener("abort", onAbort);
            reject(err);
          },
          onProgress,
        });
        const req: ParseRequest = { type: "extract-archive", id, file, formatId };
        archiveWorkerRef.current.postMessage(req);
      });
    },
    [cancel],
  );

  return { ready, parseText, parseBinary, parseMediaMeta, indexFile, extractArchive, cancel };
}
