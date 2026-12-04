"use client";

// The second opinion on the canvas's shapes: build the model in TensorFlow.js (never train it) and compare every layer with what the engine said (shapes/verify.ts).
// Asked for from the Problems tab, and when the check before training opens. The answer belongs to the design as it was asked about: any edit that changes a layer or a
// connection (moving one does not) puts the question back.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { layerNames } from "./nodeMeta";
import { recordMismatch, verifyWithTfjs, type TfjsBuildRunner, type VerifyResult } from "./shapes/verify";
import type { ModelGraph, SharedDataset } from "./types";

/** Runs a script in a TF.js worker of its own, queued behind whatever else is using TF.js. */
const workerRunner: TfjsBuildRunner = async (code, onOutput, signal) => {
  const { runInTfjsWorker } = await import("@/lib/pipelines/ml/tfjsRun");
  await runInTfjsWorker({ code, signal, label: "a shape check", onOutput: (text) => onOutput(text) });
};

export interface ShapeCheck {
  /** What TensorFlow.js said of the design as it is now; null when it has not been asked since the last edit. */
  result: VerifyResult | null;
  running: boolean;
  check: () => void;
  /** Stops a check under way and resolves once it has given TensorFlow.js back: a training run is refused while the check holds it. */
  cancel: () => Promise<void>;
}

export function useShapeCheck(graph: ModelGraph, dataset: SharedDataset | null, runner: TfjsBuildRunner = workerRunner): ShapeCheck {
  // What the answer is about: the layers and their settings, and the connections. Not where anything sits.
  const signature = useMemo(
    () => JSON.stringify([graph.nodes.map((n) => [n.id, n.type, n.config]), graph.connections.map((c) => [c.id, c.fromNode, c.fromPort, c.toNode, c.toPort])]),
    [graph],
  );
  const [answer, setAnswer] = useState<{ signature: string; result: VerifyResult } | null>(null);
  const [running, setRunning] = useState(false);
  const latest = useRef({ graph, dataset, signature });
  useEffect(() => {
    latest.current = { graph, dataset, signature };
  }, [graph, dataset, signature]);
  const controller = useRef<AbortController | null>(null);
  const settled = useRef<Promise<void> | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  const check = useCallback(() => {
    if (controller.current) return;
    const { graph: asked, dataset: data, signature: forSignature } = latest.current;
    const abort = new AbortController();
    controller.current = abort;
    setRunning(true);
    const names = layerNames(asked.nodes);
    settled.current = verifyWithTfjs({ graph: asked, dataset: data, run: runner, signal: abort.signal, names: (id) => names.get(id) ?? id })
      .then((result) => {
        if (abort.signal.aborted) return;
        recordMismatch(result);
        setAnswer({ signature: forSignature, result });
      })
      .finally(() => {
        controller.current = null;
        setRunning(false);
      });
  }, [runner]);

  const cancel = useCallback(async () => {
    controller.current?.abort();
    // A check that failed is no reason to hold a run back.
    await settled.current?.catch(() => undefined);
  }, []);

  return { result: answer && answer.signature === signature ? answer.result : null, running, check, cancel };
}
