// The starting page for a signature: what a model gets with no setting touched. A table model gets a form and bars, a picture model a
// drop zone, a text model a text box. Everything here is editable in the builder; none of it is a limit.

import type { ModelSignature, SignatureField, SignatureOutput } from "../signature/types";
import { APP_FORMAT_VERSION, BLOCK_ORDER, DEFAULT_STRINGS, type AppExample, type AppSpec } from "./spec";

export const DEFAULT_ACCENT = "#6366f1";

function describeOutputs(outputs: SignatureOutput[]): string {
  if (outputs.length > 1) return "what the model predicts";
  const output = outputs[0];
  switch (output?.kind) {
    case "binary":
      return `${output.labels[0]} or ${output.labels[1]}`;
    case "classes":
      return "which class it belongs to";
    case "number":
      return `the ${output.name.replace(/[_-]+/g, " ")}`;
    default:
      return "what the model predicts";
  }
}

/** The line under the title. */
export function starterTagline(signature: ModelSignature): string {
  const answer = describeOutputs(signature.outputs);
  switch (signature.input.kind) {
    case "tabular":
      return `Enter the values below to see ${answer}.`;
    case "image":
    case "encoded":
      return signature.input.kind === "encoded" && signature.input.source === "text" ? `Enter some text to see ${answer}.` : `Add a picture to see ${answer}.`;
    case "text":
      return `Enter some text to see ${answer}.`;
    case "tensor":
      return "Enter the numbers the model reads.";
    case "audio":
      return "This model takes audio.";
  }
}

/** What a field starts at: its own starting value, the middle of its range, the first of its categories, "no" for a yes/no. Nothing for a column with none of these (a blank is then left to the person). */
export function startingValue(field: SignatureField): string | number | boolean | undefined {
  if (field.default !== undefined) return field.default;
  if (field.min !== undefined && field.max !== undefined) return Math.round(((field.min + field.max) / 2) * 1e4) / 1e4;
  if (field.type === "category" && field.options && field.options.length > 0) return field.options[0];
  if (field.type === "boolean") return false;
  return undefined;
}

/** Examples a table model can offer with no help from a person: its starting row and the two ends of its ranges. Made-up values, never rows of data. */
export function starterExamples(signature: ModelSignature): AppExample[] {
  if (signature.input.kind !== "tabular") return [];
  const fields = signature.input.fields;
  const row = (pick: (f: SignatureField) => string | number | boolean | undefined): Record<string, string | number | boolean> => {
    const out: Record<string, string | number | boolean> = {};
    for (const field of fields) {
      const value = pick(field);
      if (value !== undefined) out[field.name] = value;
    }
    return out;
  };
  const typical = row(startingValue);
  if (Object.keys(typical).length === 0) return [];
  const examples: AppExample[] = [{ label: "Typical values", values: typical }];
  if (fields.some((f) => f.min !== undefined && f.max !== undefined && f.min !== f.max)) {
    examples.push({ label: "Low end", values: row((f) => (f.min !== undefined ? f.min : f.type === "category" && f.options?.length ? f.options[0] : startingValue(f))) });
    examples.push({ label: "High end", values: row((f) => (f.max !== undefined ? f.max : f.type === "category" && f.options?.length ? f.options[f.options.length - 1] : startingValue(f))) });
  }
  return examples;
}

/** The starting description of a web app for a model with this signature. */
export function defaultAppSpec(signature: ModelSignature, name: string): AppSpec {
  const examples = starterExamples(signature);
  return {
    formatVersion: APP_FORMAT_VERSION,
    page: { title: name, tagline: starterTagline(signature), description: "", language: "en", logo: "", socialImage: "" },
    look: { theme: "auto", accent: DEFAULT_ACCENT, radius: "soft", customCss: "" },
    blocks: BLOCK_ORDER.map((id) => ({
      id,
      // A table model's page starts with its examples; batch scoring is offered for a table and switched on by choice; the notes are written by a person.
      enabled: id === "examples" ? examples.length > 0 : id === "batch" || id === "disclaimer" || id === "description" ? false : true,
    })),
    fields: {},
    results: {},
    lowConfidence: { below: 0, message: "The model is not very sure about this one. Treat the answer with care." },
    examples,
    disclaimer: "",
    footer: "",
    card: { summary: "", intendedUse: "", limits: "", license: "" },
    strings: { ...DEFAULT_STRINGS },
    offline: false,
    speedCheck: false,
    explain: false,
  };
}
