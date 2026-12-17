// One short-lived worker per inspection. Closing/cancelling it cannot stop a workflow run.
import * as tf from "@tensorflow/tfjs";
import "./transforms/index";
import {
  inspectPreview,
  inspectInput,
  type InspectionRequest,
  type InspectionResponse,
} from "./nodeInspection";
import { requireTransform } from "./registry";
import { runStepOnMainThread } from "./graph/graphRunner";
import { unpackFrame } from "./packFrame";
const send = (value: InspectionResponse) => self.postMessage(value);
self.onmessage = async (event: MessageEvent<InspectionRequest>) => {
  try {
    // The page sends its inputs packed (packFrame.ts).
    const request = { ...event.data, inputs: event.data.inputs.map(unpackFrame) } as InspectionRequest;
    if (request.type === "profile") {
      const profiles = request.inputs.map((df, index) => {
        send({
          type: "progress",
          message: `Calculating exact statistics for input ${index + 1} of ${request.inputs.length}…`,
        });
        return inspectInput(df, index);
      });
      send({ type: "profiles", profiles });
    } else {
      await tf.setBackend("cpu");
      await tf.ready();
      (globalThis as Record<string, unknown>).tf = tf;
      send({
        type: "progress",
        message: "Running this step on the complete input…",
      });
      const transform = requireTransform(request.transformId);
      const error = transform.validateParams?.(request.params as never);
      if (error) throw new Error(error);
      const result = await runStepOnMainThread(
        transform,
        { ...request.params, _targetColumn: request.targetColumn },
        request.inputs,
      );
      if (!result)
        throw new Error(
          "Connect every required input before previewing this step.",
        );
      if (
        result.assertionPassed === false &&
        request.params.failureMode !== "warn"
      )
        throw new Error(result.log.join("; ") || "The data check failed.");
      send({
        type: "preview",
        result: inspectPreview(request.transformId, request.inputs[0], result),
      });
    }
  } catch (error) {
    send({
      type: "error",
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
