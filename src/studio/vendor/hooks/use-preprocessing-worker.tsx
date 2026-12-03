"use client";
import { useEffect, useRef, useState, useCallback } from "react";
import type {
  PreprocessingPipeline,
  DataFrame,
  PipelineStep,
} from "../lib/ml/preprocessing/types";
import {
  serializeDataFrame,
  deserializeDataFrame,
  getTransferables,
} from "../lib/ml/preprocessing/types";
import type { DatasetSchema } from "../lib/ml/preprocessing/columnSchema";
import type {
  WorkerRequest,
  WorkerResponse,
  WorkerResultData,
  TransformStepResultData,
} from "../lib/ml/preprocessing/workerProtocol";
import { usePrepFlowStore } from "../lib/ml/preprocessing/prepFlowStore";

type SchemaInferenceResult = { schema: DatasetSchema; frame: DataFrame };
type PendingResult =
  | WorkerResultData
  | SchemaInferenceResult
  | TransformStepResultData;
type PendingEntry = {
  resolve: (d: PendingResult) => void;
  reject: (e: Error) => void;
};

export function usePreprocessingWorker({
  lazy = false,
}: { lazy?: boolean } = {}) {
  const workerRef = useRef<Worker | null>(null);
  const [ready, setReady] = useState(false);
  const pendingRef = useRef<Map<string, PendingEntry>>(new Map());
  const startup = useRef<Promise<void> | null>(null);
  const rejectStartup = useRef<((error: Error) => void) | null>(null);

  const ensureReady = useCallback(() => {
    if (startup.current) return startup.current;
    const promise = new Promise<void>((resolve, reject) => {
      rejectStartup.current = reject;
      let worker: Worker;
      try {
        worker = new Worker(
          new URL("../lib/ml/preprocessing/worker-entry", import.meta.url),
        );
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      workerRef.current = worker;
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        if (workerRef.current !== worker) return;
        const msg = event.data;
        if (msg.type === "ready") {
          setReady(true);
          rejectStartup.current = null;
          resolve();
          return;
        }
        if (msg.type === "result" || msg.type === "transform-step-result") {
          pendingRef.current.get(msg.id)?.resolve(msg.data);
          pendingRef.current.delete(msg.id);
        } else if (msg.type === "fitted-step") {
          pendingRef.current
            .get(msg.id)
            ?.resolve({
              pipeline: null as unknown as PreprocessingPipeline,
              dataFrame: null as unknown as ReturnType<
                typeof serializeDataFrame
              >,
              diagnostics: [],
              fittedState: msg.fittedState,
            });
          pendingRef.current.delete(msg.id);
        } else if (msg.type === "schema-inferred") {
          pendingRef.current
            .get(msg.id)
            ?.resolve({
              schema: msg.schema,
              frame: deserializeDataFrame(msg.frame),
            });
          pendingRef.current.delete(msg.id);
        } else if (msg.type === "error") {
          pendingRef.current.get(msg.id)?.reject(new Error(msg.text));
          pendingRef.current.delete(msg.id);
        } else if (msg.type === "progress") {
          usePrepFlowStore
            .getState()
            .setRunProgress({
              stepIndex: msg.stepIndex,
              totalSteps: msg.totalSteps,
              stepName: msg.stepName,
            });
        }
      };
      worker.onerror = (event) => {
        if (workerRef.current !== worker) return;
        const error = new Error(`Worker error: ${event.message}`);
        rejectStartup.current?.(error);
        rejectStartup.current = null;
        for (const entry of pendingRef.current.values()) entry.reject(error);
        pendingRef.current.clear();
        worker.terminate();
        workerRef.current = null;
        startup.current = null;
        setReady(false);
      };
    });
    startup.current = promise;
    void promise.catch(() => {
      if (startup.current === promise) startup.current = null;
    });
    return promise;
  }, []);

  useEffect(() => {
    const pending = pendingRef.current;
    if (!lazy) void ensureReady().catch(() => {});
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
      const error = new Error("Processing worker closed");
      rejectStartup.current?.(error);
      rejectStartup.current = null;
      startup.current = null;
      for (const entry of pending.values()) entry.reject(error);
      pending.clear();
    };
  }, [ensureReady, lazy]);

  const send = useCallback(
    async (
      req: WorkerRequest | Omit<WorkerRequest, "id">,
      transferables?: Transferable[],
    ): Promise<PendingResult> => {
      await ensureReady();
      return new Promise((resolve, reject) => {
        const worker = workerRef.current;
        if (!worker) {
          reject(new Error("Worker not initialized"));
          return;
        }
        const id = "id" in req ? req.id : crypto.randomUUID();
        pendingRef.current.set(id, { resolve, reject });
        try {
          worker.postMessage({ ...req, id }, transferables ?? []);
        } catch (error) {
          pendingRef.current.delete(id);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    [ensureReady],
  );

  const fitTransform = useCallback(
    (
      pipeline: PreprocessingPipeline,
      df: DataFrame,
    ): Promise<WorkerResultData> => {
      const sdf = serializeDataFrame(df);
      return send(
        { type: "fit-transform", pipeline, dataFrame: sdf },
        getTransferables(sdf) as Transferable[],
      ) as Promise<WorkerResultData>;
    },
    [send],
  );

  const transformOnly = useCallback(
    (
      pipeline: PreprocessingPipeline,
      df: DataFrame,
    ): Promise<WorkerResultData> => {
      const sdf = serializeDataFrame(df);
      return send(
        { type: "transform-only", pipeline, dataFrame: sdf },
        getTransferables(sdf) as Transferable[],
      ) as Promise<WorkerResultData>;
    },
    [send],
  );

  const fitStep = useCallback(
    (
      pipeline: PreprocessingPipeline,
      step: PipelineStep,
      df: DataFrame,
    ): Promise<WorkerResultData> => {
      const sdf = serializeDataFrame(df);
      return send(
        { type: "fit-step", pipeline, step, dataFrame: sdf },
        getTransferables(sdf) as Transferable[],
      ) as Promise<WorkerResultData>;
    },
    [send],
  );

  // Runs ONE transform (not a whole pipeline) off the main thread — the piece that makes a
  // workerRequired:true transform's own claim genuinely true. See workerProtocol.ts's own
  // "run-transform-step" comment for why this calls the transform directly rather than routing
  // through fitTransform/fitStep's PipelineRunner-based paths.
  const runTransformStep = useCallback(
    (
      transformId: string,
      df: DataFrame,
      params: Record<string, unknown>,
      fitDf?: DataFrame,
    ): Promise<TransformStepResultData> => {
      const sdf = serializeDataFrame(df);
      const fitSdf = fitDf ? serializeDataFrame(fitDf) : undefined;
      return send(
        {
          type: "run-transform-step",
          transformId,
          params,
          dataFrame: sdf,
          ...(fitSdf ? { fitDataFrame: fitSdf } : {}),
        },
        [
          ...getTransferables(sdf),
          ...(fitSdf ? getTransferables(fitSdf) : []),
        ] as Transferable[],
      ) as Promise<TransformStepResultData>;
    },
    [send],
  );

  const inferDatasetSchema = useCallback(
    (
      datasetId: string,
      datasetName: string,
      headers: string[],
      rows: (string | number | boolean | null)[][],
      sourceKind: "file" | "databaseQuery",
    ): Promise<SchemaInferenceResult> => {
      return send({
        type: "infer-schema",
        datasetId,
        datasetName,
        headers,
        rows,
        sourceKind,
      }) as Promise<SchemaInferenceResult>;
    },
    [send],
  );

  const cancel = useCallback((id: string) => {
    workerRef.current?.postMessage({ type: "cancel", id });
    pendingRef.current.get(id)?.reject(new Error("Cancelled"));
    pendingRef.current.delete(id);
  }, []);

  return {
    ready,
    fitTransform,
    transformOnly,
    fitStep,
    runTransformStep,
    inferSchema: inferDatasetSchema,
    cancel,
  };
}
