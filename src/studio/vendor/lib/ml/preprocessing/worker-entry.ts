// Webpack worker bundle entry — imported via new Worker(new URL(..., import.meta.url))
// Sets up TF.js CPU backend and registers all transforms before handling messages.
import * as tf from "@tensorflow/tfjs";

// Register all transforms via side effects
import "./transforms/index";

import { PipelineRunner } from "./pipeline";
import { deserializeDataFrame, serializeDataFrame, getTransferables } from "./types";
import { bridgeToDataFrame } from "./dataframeBridge";
import { inferSchema } from "./schemaInference";
import { requireTransform } from "./registry";
import type { WorkerRequest, WorkerResponse } from "./workerProtocol";

function postWorkerMessage(message: WorkerResponse, transfer?: Transferable[]): void {
  (self as unknown as { postMessage(message: WorkerResponse, transfer?: Transferable[]): void })
    .postMessage(message, transfer);
}

// Workers have no WebGL canvas — use CPU backend
tf.setBackend("cpu").catch(() => {});

// Expose tf on globalThis so workerRequired transforms can access it
(globalThis as Record<string, unknown>)["tf"] = tf;

// NOTE: this file deliberately does NOT eagerly import("@huggingface/transformers") at module
// top level. An earlier version did (to pre-warm globalThis.HF as a cache) — live-verification
// of the worker-dispatch feature below found that this eager top-level dynamic import crashes
// the ENTIRE worker before "ready" is ever posted: onnxruntime-web (a transitive dependency of
// @huggingface/transformers, used for its own environment/threading detection) references a bare
// `window` at module-evaluation time with no `typeof` guard, and in this Turbopack dev build a
// top-level dynamic import's chunk graph is evaluated eagerly as part of the worker's own boot
// sequence — not deferred the way a runtime-triggered dynamic import is — so the resulting
// ReferenceError happens synchronously during that eager evaluation, before this file's own
// `.catch()` (attached to the returned promise) ever gets a chance to run. The pre-warm was pure
// optimization, not a correctness requirement: sentence-embed.ts (the only real consumer) already
// does its own lazy `await import("@huggingface/transformers").catch(() => null)` the first time
// it actually runs, checking `globalThis.HF` first only as an opportunistic cache. Removing the
// eager import here trades that one-time cache for a worker that actually boots.

postWorkerMessage({ type: "ready" });

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  const id = msg.id;

  try {
    if (msg.type === "fit-transform") {
      const df = deserializeDataFrame(msg.dataFrame);
      const { pipeline, df: outDf, log } = await PipelineRunner.fitTransform(msg.pipeline, df);
      const outSdf = serializeDataFrame(outDf);
      const response: WorkerResponse = {
        type: "result",
        id,
        data: { pipeline, dataFrame: outSdf, diagnostics: log },
      };
      postWorkerMessage(response, getTransferables(outSdf));
    } else if (msg.type === "transform-only") {
      const df = deserializeDataFrame(msg.dataFrame);
      const { df: outDf, log } = await PipelineRunner.transform(msg.pipeline, df);
      const outSdf = serializeDataFrame(outDf);
      const response: WorkerResponse = {
        type: "result",
        id,
        data: { pipeline: msg.pipeline, dataFrame: outSdf, diagnostics: log },
      };
      postWorkerMessage(response, getTransferables(outSdf));
    } else if (msg.type === "fit-step") {
      const df = deserializeDataFrame(msg.dataFrame);
      const singleStep = { ...msg.pipeline, steps: [msg.step] };
      const { pipeline: fitted } = await PipelineRunner.fitTransform(singleStep, df);
      const fittedState = fitted.fittedStates[msg.step.id];
      const response: WorkerResponse = { type: "fitted-step", id, fittedState };
      postWorkerMessage(response);
    } else if (msg.type === "run-transform-step") {
      // Calls the transform's OWN fitTransform/fitAsync directly — the same call graphRunner.ts's
      // own main-thread branch makes — not PipelineRunner, whose pipeline-level fitTransform
      // treats an assertion failure as a logged warning rather than something the caller can act
      // on. Off the main thread, this is exactly what makes a workerRequired transform's
      // `workerRequired: true` claim genuinely true rather than a dead flag.
      const df = deserializeDataFrame(msg.dataFrame);
      const transform = requireTransform(msg.transformId);
      // Learn from the rows it was given to learn from (the train rows), apply to all of them; without them, as before.
      const learnFrom = msg.fitDataFrame && !transform.fitAsync ? deserializeDataFrame(msg.fitDataFrame) : null;
      const { result } = learnFrom
        ? { result: transform.transform(df, msg.params as never, transform.fit(learnFrom, msg.params as never)) }
        : transform.fitAsync
          ? await transform.fitAsync(df, msg.params as never)
          : transform.fitTransform(df, msg.params as never);
      const outSdf = serializeDataFrame(result.df);
      const response: WorkerResponse = {
        type: "transform-step-result",
        id,
        data: { dataFrame: outSdf, diagnostics: result.diagnostics, assertionPassed: result.assertionPassed },
      };
      postWorkerMessage(response, getTransferables(outSdf));
    } else if (msg.type === "infer-schema") {
      const schema = inferSchema(
        msg.datasetId,
        msg.datasetName,
        msg.headers,
        msg.rows,
        msg.sourceKind,
      );
      const frame = bridgeToDataFrame(msg.headers, msg.rows, schema);
      const serialized = serializeDataFrame(frame);
      const response: WorkerResponse = {
        type: "schema-inferred",
        id,
        schema,
        frame: serialized,
      };
      postWorkerMessage(response, getTransferables(serialized));
    } else if (msg.type === "cancel") {
      // No long-running ops are cancellable mid-flight in this sync model
      // Future: use AbortController when streaming is added
    }
  } catch (err) {
    const response: WorkerResponse = { type: "error", id, text: String(err) };
    postWorkerMessage(response);
  }
};
