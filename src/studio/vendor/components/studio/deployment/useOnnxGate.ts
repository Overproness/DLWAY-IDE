"use client";

// The check an ONNX export has to pass before it is offered (lib/deploy/onnx/gate.ts): the model is written as ONNX, TensorFlow.js answers some inputs, and ONNX Runtime Web, running in a
// sandboxed frame like the preview's (that is the library the page will load), answers them again from the ONNX file. The export is offered when every number agrees. The frame is made
// for the check and goes when it has answered; the answer is kept for the session, so switching sections does not ask again.

import { useEffect, useState } from "react";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { loadRuntimeFiles } from "@/lib/deploy/bundle/runtimeFiles";
import { runOnnxCheck, type GateState } from "@/lib/deploy/onnx/check";
import { ORT_VERSION } from "@/lib/deploy/pins";
import type { ModelSignature } from "@/lib/deploy/signature/types";
import { loadTf } from "./studioTf";

export type { GateState };

export const GATE_OFF: GateState = { status: "off" };
const CHECKING: GateState = { status: "checking", stage: "Writing the ONNX file" };

/** What has been settled this session, by what it was settled for. A state that is still being worked out is never in it. */
const settled = new Map<string, GateState>();

export interface OnnxGateInput {
  artifact: ModelArtifactFile | null;
  signature: ModelSignature | null;
  name: string;
  /** Whether anything wants the answer. Off, nothing is built or loaded. */
  enabled: boolean;
  /** What the model is as it is built: its stored copy and the precision of its weights. A new key is a new check. */
  identity: string;
}

export interface OnnxGateController {
  state: GateState;
  /** Asks again, for a check that could not run. */
  retry(): void;
}

export function useOnnxGate({ artifact, signature, name, enabled, identity }: OnnxGateInput): OnnxGateController {
  const key = enabled && artifact && signature ? [identity, JSON.stringify(signature), ORT_VERSION].join("|") : null;
  const [result, setResult] = useState<{ key: string; state: GateState } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const state: GateState = !key ? GATE_OFF : (settled.get(key) ?? (result?.key === key ? result.state : CHECKING));

  useEffect(() => {
    if (!key || !artifact || !signature || settled.has(key)) return;
    let cancelled = false;
    const settle = (next: GateState) => {
      settled.set(key, next);
      if (!cancelled) setResult({ key, state: next });
    };
    (async () => {
      try {
        const [tf, runtime] = await Promise.all([loadTf(), loadRuntimeFiles()]);
        if (cancelled) return;
        settle(await runOnnxCheck({ artifact, signature, name, runtime, tf, onStage: (stage) => !cancelled && setResult({ key, state: { status: "checking", stage } }) }));
      } catch (error) {
        settle({ status: "failed", message: `ONNX Runtime Web could not run the model: ${error instanceof Error ? error.message : String(error)}` });
      }
    })();
    return () => {
      cancelled = true;
    };
    // The check is for what the key names; the artifact and signature are what it is made from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt]);

  return {
    state,
    retry: () => {
      if (key) {
        settled.delete(key);
        setResult(null);
        setAttempt((n) => n + 1);
      }
    },
  };
}
