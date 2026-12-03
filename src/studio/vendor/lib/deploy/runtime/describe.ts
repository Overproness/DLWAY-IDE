// A signature in a sentence: what a model takes and what it gives. The page's "About this model", the README and the model card all say it
// this way, so they cannot say different things.

import type { SignatureInput, SignatureOutput } from "../signature/types";

export function describeInput(input: SignatureInput): string {
  switch (input.kind) {
    case "tabular":
      return `${input.fields.length} value${input.fields.length === 1 ? "" : "s"}: ${input.fields.map((f) => f.name).join(", ")}`;
    case "image":
      return `a picture, scaled to ${input.width} × ${input.height} with ${input.channels} channel${input.channels === 1 ? "" : "s"}`;
    case "text":
      return `text, up to ${input.maxLength} words`;
    case "encoded":
      return `${input.source === "text" ? "text" : "a picture"}, read first by ${input.encoder.modelId} (downloaded from Hugging Face the first time)`;
    case "audio":
      return "audio";
    case "tensor":
      return `a tensor of shape ${input.shape.join(" × ")}`;
  }
}

export function describeOutput(output: SignatureOutput): string {
  switch (output.kind) {
    case "classes":
      return `${output.name}: one of ${output.labels.join(", ")}`;
    case "binary":
      return `${output.name}: ${output.labels[0]} or ${output.labels[1]}`;
    case "number":
      return `${output.name}: a number${output.unit ? ` (${output.unit})` : ""}`;
    default:
      return `${output.name}: ${output.kind}`;
  }
}

/** The shape of one input, without the batch dimension: the all-zero input every model can be asked about. */
export function zeroShape(input: SignatureInput): number[] {
  switch (input.kind) {
    case "tabular":
      // What the model reads: the numbers after the preparation, which are not the raw columns when the preparation travels with the model.
      return [input.prep ? input.prep.output.length : input.fields.length];
    case "image":
      return input.layout === "chw" ? [input.channels, input.height, input.width] : [input.height, input.width, input.channels];
    case "text":
      return [input.maxLength];
    case "encoded":
      return [input.encoder.dimension];
    case "tensor":
      return input.shape;
    case "audio":
      return [input.sampleRate * input.seconds];
  }
}
