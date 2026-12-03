// Runs one script in its own TF.js worker for a pipeline step: spawned for the step, terminated when
// it ends, and terminated the moment the step is cancelled (a script running in the worker has no
// cooperative cancellation, so killing the worker is the only way to stop training). A dedicated
// worker also keeps a step's model out of any Code-editor or Fine-Tune worker's memory.
//
// Deliberately imports no TF.js: the worker loads it from a CDN, and this file is reachable from
// the Studio's boot path (adapters are registered at start-up).

import { TfjsClient, TfjsInitError, type CapturedModelArtifact, type TfjsRunHandlers, type TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { acquireTfjsForPipeline, describeHolder, TfjsLeaseAborted } from "@/lib/runtime/tfjsLease";

export class TfjsRunCancelled extends Error {
  constructor() {
    super("Cancelled.");
    this.name = "TfjsRunCancelled";
  }
}

/** Whether a step's failure was the worker failing to start — the only kind a pipeline retries on its own. */
export function isTransientTfjsFailure(err: unknown): boolean {
  return err instanceof TfjsInitError;
}

export interface TfjsStepRun {
  code: string;
  /** Exposed to the script as `dlway.payload`. */
  payload?: unknown;
  captureModelArtifacts?: boolean;
  signal?: AbortSignal;
  /** Test seam: supply an in-memory worker instead of /tfjs-worker.js. */
  workerFactory?: () => TfjsWorkerLike;
  /** Said while the step waits for another TF.js run (a pipeline's or the Code editor's) to finish. */
  onWaiting?: (message: string) => void;
  /** Names this step for whoever it makes wait. */
  label?: string;
  /** How long to wait for the GPU before giving up; the default is half an hour. */
  leaseTimeoutMs?: number;
  onMetrics?: (metrics: unknown) => void;
  onOutput?: (text: string, level?: string) => void;
  onModelArtifact?: (captured: CapturedModelArtifact) => void;
  /** What the worker says of the run: backend, TensorFlow.js version, flags, the seed it applied. For the run's capsule. */
  onRunInfo?: TfjsRunHandlers["onRunInfo"];
  /** Answers the script's `dlway.pull(request)` — a page of a table, so the script need not hold it. */
  onPull?: TfjsRunHandlers["onPull"];
}

/** Resolves when the script finishes; rejects with the script's own error, or TfjsRunCancelled. */
export async function runInTfjsWorker(run: TfjsStepRun): Promise<void> {
  if (run.signal?.aborted) throw new TfjsRunCancelled();

  // The GPU to itself: two trainings at once would fight over its memory. Wait for our turn (saying so),
  // and don't start a worker until we have it.
  let lease;
  try {
    lease = await acquireTfjsForPipeline({
      label: run.label ?? "a TensorFlow.js step",
      signal: run.signal,
      timeoutMs: run.leaseTimeoutMs,
      onWaiting: (holder) => run.onWaiting?.(`Waiting for ${describeHolder(holder)} to finish with TensorFlow.js…`),
    });
  } catch (err) {
    throw err instanceof TfjsLeaseAborted ? new TfjsRunCancelled() : err;
  }

  const client = new TfjsClient(run.workerFactory ? { workerFactory: run.workerFactory } : undefined);
  client.spawn();
  const onAbort = () => client.terminate();
  run.signal?.addEventListener("abort", onAbort);
  try {
    await client.waitUntilReady();
    await client.run(
      { code: run.code, filename: "pipeline-step.js", payload: run.payload, captureModelArtifacts: run.captureModelArtifacts },
      { onMetrics: run.onMetrics, onOutput: run.onOutput, onModelArtifact: run.onModelArtifact, onPull: run.onPull, onRunInfo: run.onRunInfo },
    );
  } catch (err) {
    if (run.signal?.aborted) throw new TfjsRunCancelled();
    throw err;
  } finally {
    run.signal?.removeEventListener("abort", onAbort);
    client.terminate();
    lease.release();
  }
}
