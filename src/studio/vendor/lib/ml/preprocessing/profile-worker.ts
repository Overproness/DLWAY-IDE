// Column profiles need no TensorFlow, model loaders, or transform catalog.
import {
  inspectInput,
  type InspectionRequest,
  type InspectionResponse,
} from "./nodeInspection";
import { unpackFrame } from "./packFrame";
const send = (message: InspectionResponse) => self.postMessage(message);
self.onmessage = (event: MessageEvent<InspectionRequest>) => {
  if (event.data.type !== "profile") return;
  try {
    const profiles = event.data.inputs.map(unpackFrame).map((input, i) => {
      send({
        type: "progress",
        message: `Calculating exact statistics for input ${i + 1}…`,
      });
      return inspectInput(input, i);
    });
    send({ type: "profiles", profiles });
  } catch (error) {
    send({
      type: "error",
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
