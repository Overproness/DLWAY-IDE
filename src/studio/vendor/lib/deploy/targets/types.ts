// The TypeScript types of a model, written from its signature: what `predict()` takes and what it gives back, with the field names and the
// class names as they are. Shipped with the JavaScript module so an editor can complete and check the calls.

import type { BundleManifest } from "../bundle/manifest";
import type { SignatureField, SignatureInput, SignatureOutput } from "../signature/types";
import { libraryOfManifest } from "./library";

const q = (text: string) => JSON.stringify(text);

function fieldType(field: SignatureField): string {
  if (field.type === "boolean") return "boolean";
  if (field.type === "text" || field.type === "date") return "string";
  if (field.options && field.options.length > 0) return field.options.map(q).join(" | ");
  return "number";
}

function inputType(input: SignatureInput): string {
  switch (input.kind) {
    case "tabular":
      return `{\n${input.fields
        .map((f) => `  /** ${f.label}${f.unit ? ` (${f.unit})` : ""}.${f.min !== undefined && f.max !== undefined ? ` Seen in training: ${f.min} to ${f.max}.` : ""} */\n  ${q(f.name)}${f.default !== undefined || !f.required ? "?" : ""}: ${fieldType(f)};`)
        .join("\n")}\n}`;
    case "text":
      return "string";
    case "image":
      return "Blob | ImageBitmap | HTMLImageElement | HTMLCanvasElement | ImageData";
    case "encoded":
      return input.source === "text" ? "string" : "Blob";
    case "tensor":
      return "{ tensor: number[]; shape?: number[] }";
    case "audio":
      return "never";
  }
}

function outputType(output: SignatureOutput): string {
  const labels = (list: string[]) => (list.length > 0 ? list.map(q).join(" | ") : "string");
  const scores = (list: string[]) => `{ ${list.map((l) => `${q(l)}: number`).join("; ")} }`;
  switch (output.kind) {
    case "classes":
      return `{ kind: "classes" | "binary"; name: string; label: ${labels(output.labels)}; confidence: number; probability?: number; top: ClassScore[]; scores: ${scores(output.labels)} }`;
    case "binary":
      return `{ kind: "binary"; name: string; label: ${labels(output.labels)}; confidence: number; probability: number; top: ClassScore[]; scores: ${scores(output.labels)} }`;
    case "number":
      return `{ kind: "number"; name: string; value: number }`;
    default:
      return `{ kind: ${q(output.kind)}; name: string; values: number[] }`;
  }
}

/** The `.d.ts` for a bundle's model. */
export function typeDeclarations(manifest: BundleManifest): string {
  const { signature } = manifest;
  const seen = new Set<string>();
  const outputs = signature.outputs.map((output, i) => {
    // The runtime keys a repeated output name by its position, so the types do the same.
    const key = seen.has(output.name) ? `${output.name}_${i}` : output.name;
    seen.add(output.name);
    return `  ${q(key)}: ${outputType(output)};`;
  });
  return [
    `// Types for ${manifest.name.replace(/[\r\n]+/g, " ")}, made by DLWAY from what the model takes and gives. Written again whenever the model is built again.`,
    "",
    "export interface ClassScore { label: string; score: number }",
    "",
    "/** What the model takes. */",
    `export type Input = ${inputType(signature.input)};`,
    "",
    "/** What the model gives, by output name. */",
    "export interface Output {",
    ...outputs,
    "}",
    "",
    "export interface Model {",
    "  predict(input: Input): Promise<Output>;",
    "  /** The model's own numbers, one row per output, before they are read as classes or a value. */",
    "  predictRaw(input: Input): Promise<number[][]>;",
    "  /** Runs the bundle's own sample inputs and says whether this copy answers as the Studio did. */",
    "  runTests(): Promise<{ total: number; passed: number; skipped: boolean; failures: { label: string; worstDifference: number; message?: string }[] }>;",
    "  readonly backend: string;",
    "  readonly parameterCount: number;",
    "  dispose(): void;",
    "}",
    "",
    libraryOfManifest(manifest).id === "none"
      ? "/** Loads the model served at `base` (the folder holding dlway.json). */"
      : `/** Loads the model served at \`base\` (the folder holding dlway.json). Pass the ${libraryOfManifest(manifest).name} you import.${libraryOfManifest(manifest).webgpu ? ` It runs on WebGPU where the browser has it${libraryOfManifest(manifest).id === "tfjs" ? " (and the TensorFlow.js is the page's global `tf`, which the WebGPU back end adds itself to)" : ""} and the sample answers match there; \`webgpu: false\` keeps it on the usual engine.` : ""} */`,
    `export function load(base?: string, options?: { ${libraryOfManifest(manifest).id === "none" ? "" : `${libraryOfManifest(manifest).global}?: unknown; `}${libraryOfManifest(manifest).webgpu ? "webgpu?: boolean; " : ""}onProgress?: (message: string, fraction?: number) => void }): Promise<Model>;`,
    "",
  ].join("\n");
}
