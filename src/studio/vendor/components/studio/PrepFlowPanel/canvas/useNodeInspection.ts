"use client";
import { useEffect, useRef, useState } from "react";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import type {
  InputProfile,
  InspectionRequest,
  InspectionResponse,
  PreviewResult,
} from "@/lib/ml/preprocessing/nodeInspection";
import { packFrame } from "@/lib/ml/preprocessing/packFrame";

const profileCache = new WeakMap<DataFrame, InputProfile>();
export function startInspection(
  request: InspectionRequest,
  receive: (message: InspectionResponse) => void,
): () => void {
  let worker: Worker | undefined;
  try {
    worker =
      request.type === "profile"
        ? new Worker(
            new URL(
              "../../../../lib/ml/preprocessing/profile-worker.ts",
              import.meta.url,
            ),
            { type: "module" },
          )
        : new Worker(
            new URL(
              "../../../../lib/ml/preprocessing/inspection-worker.ts",
              import.meta.url,
            ),
            { type: "module" },
          );
    worker.onmessage = (event: MessageEvent<InspectionResponse>) =>
      receive(event.data);
    worker.onerror = (event) =>
      receive({
        type: "error",
        error:
          event.message ||
          "The preview worker could not start. Close and reopen these settings to try again.",
      });
    // The inputs go packed (lib/ml/preprocessing/packFrame.ts): their columns are moved into the worker as typed arrays instead of
    // being copied cell by cell on this thread, which froze the page on a large table. The DataFrames themselves are not touched.
    const transfer: Transferable[] = [];
    const inputs = request.inputs.map((df) => {
      const packed = packFrame(df);
      transfer.push(...packed.transfer);
      return packed.frame;
    });
    worker.postMessage({ ...request, inputs }, transfer);
  } catch (error) {
    worker?.terminate();
    queueMicrotask(() =>
      receive({
        type: "error",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return () => {};
  }
  return () => worker?.terminate();
}
export function useInputProfiles(inputs: DataFrame[]) {
  const [state, setState] = useState<{
    inputs: DataFrame[];
    profiles: InputProfile[];
    progress?: string;
    error?: string;
  }>({ inputs: [], profiles: [] });
  useEffect(() => {
    if (!inputs.length) return;
    const cached = inputs.map((df) => profileCache.get(df));
    if (cached.every((p): p is InputProfile => !!p)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- cached async results are scoped to the current immutable input objects
      setState({ inputs, profiles: cached });
      return;
    }
    setState({
      inputs,
      profiles: [],
      progress: "Calculating exact column statistics…",
    });
    let alive = true;
    const stop = startInspection({ type: "profile", inputs }, (message) => {
      if (!alive) return;
      if (message.type === "profiles") {
        message.profiles.forEach((profile, i) =>
          profileCache.set(inputs[i], profile),
        );
        setState({ inputs, profiles: message.profiles });
        stop();
      } else if (message.type === "error") {
        setState({ inputs, profiles: [], error: message.error });
        stop();
      } else if (message.type === "progress")
        setState({ inputs, profiles: [], progress: message.message });
    });
    return () => {
      alive = false;
      stop();
    };
  }, [inputs]);
  const current =
    state.inputs.length === inputs.length &&
    state.inputs.every((df, i) => df === inputs[i]);
  return current
    ? state
    : {
        inputs,
        profiles: [],
        progress: inputs.length
          ? "Calculating exact column statistics…"
          : undefined,
      };
}
export function useNodePreview(revision: string, inputs: DataFrame[]) {
  const [state, setState] = useState<{
    result?: PreviewResult;
    revision?: string;
    inputs?: DataFrame[];
    running?: boolean;
    progress?: string;
    error?: string;
  }>({});
  const cancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelRef.current?.(), []);
  useEffect(() => {
    cancelRef.current?.();
    cancelRef.current = null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- cancel an async operation for an obsolete draft/input version
    setState((prev) =>
      prev.running ? { ...prev, running: false, progress: undefined } : prev,
    );
  }, [revision, inputs]);
  const run = (request: Extract<InspectionRequest, { type: "preview" }>) => {
    cancelRef.current?.();
    let alive = true;
    const stop = startInspection(request, (message) => {
      if (!alive) return;
      if (message.type === "preview") {
        setState({ result: message.result, inputs, revision });
        stop();
        alive = false;
      } else if (message.type === "error") {
        setState((prev) => ({ ...prev, running: false, error: message.error }));
        stop();
        alive = false;
      } else if (message.type === "progress")
        setState((prev) => ({ ...prev, progress: message.message }));
    });
    cancelRef.current = () => {
      alive = false;
      stop();
    };
    setState((prev) => ({
      ...prev,
      running: true,
      progress: "Starting preview…",
      error: undefined,
    }));
  };
  const stale =
    !!state.result &&
    (state.revision !== revision ||
      !state.inputs?.every((df, i) => df === inputs[i]) ||
      state.inputs?.length !== inputs.length);
  return {
    ...state,
    stale,
    run,
    cancel: () => {
      cancelRef.current?.();
      setState((prev) => ({ ...prev, running: false, progress: undefined }));
    },
  };
}
