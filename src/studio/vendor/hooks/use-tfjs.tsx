import { useRef, useState, useCallback, useEffect } from "react";
import { runtimeWorkerUrl } from "@/lib/ai/runtime-assets";
import type { PackedRows } from "@/lib/ml/packedRows";
import { describeHolder, tryAcquireTfjs, type TfjsLease } from "@/lib/runtime/tfjsLease";
import { GPU_LOST_MESSAGE } from "@/lib/training/gpuLoss";
import { answerPull, type PullHandler } from "@/lib/runtime/answerPull";

export type TFJSStatus = "loading" | "ready" | "running" | "error";

export interface ResourceStats {
  numTensors: number;
  numBytes: number;
  numDataBuffers: number;
  numBytesInGPU: number;
  numBytesInGPUAllocated: number;
  numBytesInGPUFree: number;
  backend: string;
  unreliable: boolean;
}

export interface ModelSavedInfo {
  path: string;
  kind: "model" | "checkpoint";
  name: string;
}

interface RunOptions {
  onOutput: (text: string, level?: string) => void;
  onError: (text: string) => void;
  onDone: () => void;
  onModelSaved?: (info: ModelSavedInfo) => void;
  /** Ask the worker to hand back every model the script saves (dlway.saveModel), serialized, so it
   *  can be kept in browser storage when no project folder is open. */
  captureModelArtifacts?: boolean;
  onModelArtifact?: (captured: { name: string; artifact: unknown }) => void;
  /** Given: the worker hands each checkpoint here instead of writing it (the desktop app writes it into the project folder). */
  onCheckpointArtifact?: (checkpoint: { name: string; epoch: number; artifact: unknown }) => void;
  /** Structured training-result payload from a classical-ML run's dlway.reportMetrics() call —
   *  see classicalCodeGenerator.ts and tfjs-worker.js's dlway.reportMetrics for the producer side.
   *  Shape varies by algorithm (`metrics.kind`/`metrics.algorithm` discriminate it); left as
   *  unknown here since RunOptions is generic across every kind of TF.js run, not just classical
   *  ML ones. */
  onMetrics?: (metrics: unknown) => void;
  /** What the run ran on (backend, TensorFlow.js version, flags) and the seed it was seeded with: said by the worker at the start of a run. */
  onRunInfo?: (info: Record<string, unknown>) => void;
  /** Answers what the script asks with `dlway.pull(request)`: a page of a table the run does not hold (lib/ml/wholeTableRun.ts). */
  onPull?: PullHandler;
  /** The table's rows, packed by column (lib/ml/packedRows.ts); the script reads them as globalThis.__dlwayHubData. Their buffers are moved to the worker. */
  hubRows?: { packed: PackedRows; transfer: ArrayBuffer[] } | null;
}

// FileSystemDirectoryHandle isn't fully covered by this project's TS DOM lib
// version — typed loosely here to match the existing `rootDirHandleRef: any`
// convention in CodeEditor.tsx, the sole owner of real handles.
export interface DiskHandles {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  modelsDirHandle: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  checkpointsDirHandle: any;
}

export function useTFJS() {
  const workerRef = useRef<Worker | null>(null);
  const [status, setStatus] = useState<TFJSStatus>("loading");
  const callbacksRef = useRef<Map<string, RunOptions>>(new Map());
  const runIdCounter = useRef(0);
  // The lease each in-flight run holds (lib/runtime/tfjsLease.ts), so a pipeline step never trains alongside it.
  const leasesRef = useRef<Map<string, TfjsLease>>(new Map());
  /** Starts a new worker; set once `spawnWorker` exists, which the message handler comes before. */
  const respawnRef = useRef<() => void>(() => {});
  const [backendInfo, setBackendInfo] = useState<string>("");
  const [resourceStats, setResourceStats] = useState<ResourceStats | null>(null);

  const attachWorker = useCallback((worker: Worker) => {
    worker.onmessage = (e) => {
      const { type, text, id, level, data } = e.data;

      if (type === "ready") {
        setStatus("ready");
        return;
      }
      if (type === "init-error") {
        setStatus("error");
        return;
      }
      if (type === "status") {
        setBackendInfo(text);
        return;
      }
      if (type === "resource-stats") {
        setResourceStats(data as ResourceStats);
        return;
      }

      const cb = id ? callbacksRef.current.get(id) : null;

      if (type === "output") {
        if (cb) {
          cb.onOutput(text, level);
        } else {
          callbacksRef.current.forEach((callbacks) => {
            callbacks.onOutput(text, level);
          });
        }
      } else if (type === "error") {
        if (cb) cb.onError(text);
      } else if (type === "model-saved") {
        cb?.onModelSaved?.(e.data as ModelSavedInfo);
      } else if (type === "checkpoint-artifact") {
        cb?.onCheckpointArtifact?.({ name: e.data.name as string, epoch: e.data.epoch as number, artifact: e.data.artifact });
      } else if (type === "model-artifact") {
        cb?.onModelArtifact?.({ name: e.data.name as string, artifact: e.data.artifact });
      } else if (type === "metrics") {
        cb?.onMetrics?.(e.data.metrics);
      } else if (type === "run-info") {
        cb?.onRunInfo?.((e.data.info ?? {}) as Record<string, unknown>);
      } else if (type === "pull") {
        answerPull(workerRef.current, cb?.onPull, e.data.requestId, e.data.request);
      } else if (type === "device-lost") {
        // Every run in this worker is over: say why, let go of the leases and start a new worker with a fresh backend.
        const reason = String(e.data.message ?? "").slice(0, 200);
        callbacksRef.current.forEach((callbacks) => {
          callbacks.onError(`${GPU_LOST_MESSAGE}${reason ? ` (${reason})` : ""}`);
          callbacks.onDone();
        });
        callbacksRef.current.clear();
        leasesRef.current.forEach((lease) => lease.release());
        leasesRef.current.clear();
        workerRef.current?.terminate();
        setResourceStats(null);
        setStatus("loading");
        respawnRef.current();
      } else if (type === "done") {
        setStatus("ready");
        if (cb) {
          cb.onDone();
          callbacksRef.current.delete(id);
        }
      }
    };

    worker.onerror = (e) => {
      console.error("TF.js worker error:", e);
      setStatus("error");
      // Runs that were in flight will never report done.
      leasesRef.current.forEach((lease) => lease.release());
      leasesRef.current.clear();
    };
  }, []);

  const spawnWorker = useCallback(() => {
    try {
      const worker = new Worker(runtimeWorkerUrl("/tfjs-worker.js"));
      workerRef.current = worker;
      attachWorker(worker);
    } catch (err) {
      console.error("Failed to create TF.js worker:", err);
      setStatus("error");
    }
  }, [attachWorker]);

  useEffect(() => {
    respawnRef.current = spawnWorker;
  }, [spawnWorker]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- A replacement worker starts a new external runtime lifecycle.
    setStatus("loading");
    spawnWorker();
    const leases = leasesRef.current; // the same Map for the hook's whole life; only its entries change
    return () => {
      workerRef.current?.terminate();
      leases.forEach((lease) => lease.release());
      leases.clear();
    };
  }, [spawnWorker]);

  const runCode = useCallback(
    (
      code: string,
      options: RunOptions,
      isTypeScript = false,
      filename = "script.js",
      diskHandles?: DiskHandles | null,
    ): string => {
      if (!workerRef.current) {
        options.onError("TF.js worker not initialized");
        options.onDone();
        return "";
      }
      // Two trainings at once would fight over the GPU's memory: while a pipeline step is using TensorFlow.js, say so and don't start.
      const claim = tryAcquireTfjs("interactive", "a run in the Code editor or Fine-Tune");
      if (!claim.ok) {
        const holder = describeHolder(claim.heldBy);
        options.onError(`${holder.charAt(0).toUpperCase()}${holder.slice(1)} is using TensorFlow.js right now — try again when it finishes. Running both at once would fight over the GPU's memory.`);
        options.onDone();
        return "";
      }
      const id = String(++runIdCounter.current);
      leasesRef.current.set(id, claim);
      callbacksRef.current.set(id, {
        ...options,
        onDone: () => {
          leasesRef.current.get(id)?.release();
          leasesRef.current.delete(id);
          options.onDone();
        },
      });
      setStatus("running");
      workerRef.current.postMessage({
        type: "run",
        code,
        id,
        isTypeScript,
        filename,
        modelsDirHandle: diskHandles?.modelsDirHandle ?? null,
        checkpointsDirHandle: diskHandles?.checkpointsDirHandle ?? null,
        checkpointsToPage: options.onCheckpointArtifact ? true : undefined,
        captureModelArtifacts: options.captureModelArtifacts === true,
        hubRows: options.hubRows?.packed ?? null,
      }, options.hubRows?.transfer ?? []);
      return id;
    },
    []
  );

  // Arbitrary user code runs inside an eval'd AsyncFunction in the worker with
  // no cooperative cancellation hook, so the only reliable way to stop a run
  // mid-flight is to kill the worker outright and spin up a fresh one.
  const stop = useCallback(() => {
    workerRef.current?.terminate();
    callbacksRef.current.forEach((cb) => {
      cb.onError("Stopped by user.");
      cb.onDone();
    });
    callbacksRef.current.clear();
    setBackendInfo("");
    setResourceStats(null);
    setStatus("loading");
    spawnWorker();
  }, [spawnWorker]);

  return { status, runCode, backendInfo, resourceStats, stop };
}
