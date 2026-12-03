// What a Hub deployment is made from: the model, the task, the precisions and the back end, the settings the task has, and whether the weights come from
// the Hub or travel with the page. `hub.json` in a bundle holds this and what the page says. Read from anywhere (a record, a file inside a bundle, a person's
// edit), so reading it never throws and a value it does not understand is replaced by the default.
//
// Part of the code that ships in a bundle: only types are imported.

import type { BundleFileEntry } from "../bundle/manifest";
import type { HubDtype } from "./facts";
import { defaultOptions, hubTask, type HubOptionValue, type HubTaskId } from "./tasks";

export const HUB_FORMAT_VERSION = 1 as const;
/** The file at the root of a Hub bundle that holds the manifest. */
export const HUB_MANIFEST_PATH = "hub.json";
/** Where a bundled copy of the weights sits in a bundle. */
export const HUB_MODEL_DIR = "model/";

export const HUB_DTYPES: HubDtype[] = ["fp32", "fp16", "q8", "int8", "uint8", "q4", "q4f16", "bnb4"];
export type HubDevice = "auto" | "webgpu" | "wasm";

export interface HubSource {
  /** The Hub's id of the model: "Xenova/whisper-tiny.en". */
  modelId: string;
  task: HubTaskId;
  /** The commit of the model's repository the page loads, so the page does not change when the model's owner changes the model. Null: the latest. */
  revision: string | null;
  /** The precision on the CPU (WebAssembly) and on the GPU (WebGPU). */
  dtype: { cpu: HubDtype; gpu: HubDtype };
  device: HubDevice;
  /** The task's settings: a visitor can change the ones the task marks, under Settings. */
  options: Record<string, HubOptionValue>;
  /** Whether the model's files come from the Hub when a visitor opens the page, or are part of the published files. */
  weights: "hub" | "bundle";
}

/** Every word of a Hub page that the shared page strings (app.json) do not already cover. Rewording one is also how the page is translated. */
export const HUB_STRINGS = {
  loadModel: "Load the model ({size})",
  loading: "Loading {file}",
  loadingModel: "Getting the model ready…",
  modelReady: "Ready. Running on {device}.",
  labels: "Labels",
  labelsHelp: "Separate them with commas.",
  question: "Question",
  passage: "Passage",
  from: "From",
  to: "To",
  autoDetect: "Detect it",
  languageSpoken: "Language spoken",
  retry: "Try again",
  settings: "Settings",
  send: "Send",
  stop: "Stop",
  chatPlaceholder: "Write a message",
  completePlaceholder: "Write the start of a text",
  chooseAudio: "Choose a sound file",
  dropAudio: "Choose a sound file, or",
  record: "Record",
  stopRecording: "Stop recording",
  recording: "Recording…",
  noEntities: "No names, places or organisations found.",
  noBoxes: "Nothing found above the threshold.",
  noAnswer: "The passage does not seem to answer the question.",
  transcript: "What was said",
  copy: "Copy",
  copied: "Copied",
  answer: "Answer",
  mask: "Put {mask} where a word is missing.",
  needText: "Enter some text first.",
  needLabels: "Enter at least two labels, separated by commas.",
  needQuestion: "Enter a question first.",
  needPassage: "Enter the passage the answer is in.",
  needSound: "Choose a sound file or record one first.",
  micRefused: "The microphone could not be used: {reason}",
} as const;
export type HubStringKey = keyof typeof HUB_STRINGS;
export type HubStrings = Record<HubStringKey, string>;

export interface HubManifest {
  formatVersion: typeof HUB_FORMAT_VERSION;
  kind: "dlway-hub-bundle";
  name: string;
  hub: HubSource;
  /** What the Hub said about the model when the bundle was built: shown under "About this model". */
  model: { license: string | null; gated: boolean; pipelineTag: string | null };
  runtime: {
    /** Which build of the DLWAY runtime the bundle carries. */
    version: string;
    /** The library the page's worker imports, pinned. */
    library: { name: "@huggingface/transformers"; version: string; url: string };
  };
  /** What a first visit downloads, when the facts said (null when they could not be read). */
  download: { bytes: number | null };
  /** For a model that translates between many languages, or hears many: the family, so the page offers the right codes. */
  translation: "m2m100" | "nllb" | "mbart50" | null;
  speech: { manyLanguages: boolean };
  strings: HubStrings;
  /** Every file but this one. */
  files: BundleFileEntry[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const asDtype = (value: unknown, fallback: HubDtype): HubDtype => (HUB_DTYPES.includes(value as HubDtype) ? (value as HubDtype) : fallback);

/** Settings read as the task defines them: each in its type and range, the rest dropped. */
export function resolveOptions(taskId: string, raw: unknown): Record<string, HubOptionValue> {
  const task = hubTask(taskId);
  if (!task) return {};
  const out = defaultOptions(task);
  if (!isRecord(raw)) return out;
  for (const option of task.options) {
    const value = raw[option.key];
    if (option.type === "number" && typeof value === "number" && Number.isFinite(value)) out[option.key] = Math.min(option.max ?? Infinity, Math.max(option.min ?? -Infinity, value));
    else if (option.type === "boolean" && typeof value === "boolean") out[option.key] = value;
    else if (option.type === "text" && typeof value === "string") out[option.key] = value.slice(0, 2000);
    else if (option.type === "select" && typeof value === "string" && option.choices?.some((c) => c.value === value)) out[option.key] = value;
  }
  return out;
}

/** A source of any age or origin, complete. The task and the model id are required; with either missing there is no source. */
export function readHubSource(raw: unknown, fallback?: HubSource): HubSource | null {
  if (!isRecord(raw)) return fallback ?? null;
  const modelId = typeof raw.modelId === "string" && raw.modelId.trim() ? raw.modelId.trim() : fallback?.modelId;
  const task = typeof raw.task === "string" && hubTask(raw.task) ? (raw.task as HubTaskId) : fallback?.task;
  if (!modelId || !task) return null;
  const dtype = isRecord(raw.dtype) ? raw.dtype : {};
  const device = raw.device === "webgpu" || raw.device === "wasm" || raw.device === "auto" ? raw.device : (fallback?.device ?? "auto");
  return {
    modelId,
    task,
    revision: typeof raw.revision === "string" && /^[0-9a-f]{7,40}$/.test(raw.revision) ? raw.revision : (fallback?.revision ?? null),
    dtype: { cpu: asDtype(dtype.cpu, fallback?.dtype.cpu ?? "q8"), gpu: asDtype(dtype.gpu, fallback?.dtype.gpu ?? "fp32") },
    device,
    options: resolveOptions(task, raw.options),
    weights: raw.weights === "bundle" ? "bundle" : "hub",
  };
}

/** The strings of a page: the person's wording over the defaults. */
export function resolveHubStrings(raw: unknown): HubStrings {
  const out: HubStrings = { ...HUB_STRINGS };
  if (isRecord(raw)) for (const key of Object.keys(HUB_STRINGS) as HubStringKey[]) if (typeof raw[key] === "string" && (raw[key] as string).trim() !== "") out[key] = (raw[key] as string).slice(0, 300);
  return out;
}

/** The labels a person typed, one per comma or line, without blanks or repeats. */
export function parseLabels(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of text.split(/[,\n;]+/)) {
    const label = piece.trim();
    if (label && !seen.has(label.toLowerCase())) {
      seen.add(label.toLowerCase());
      out.push(label);
    }
  }
  return out;
}
