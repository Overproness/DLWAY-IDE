// The messages between a Hub page and the worker that runs the model. The page draws and asks; the worker owns transformers.js, so a model that
// takes seconds to answer never freezes the page. Types only.

import type { HubOptionValue } from "../tasks";

export interface WorkerConfig {
  task: string;
  modelId: string;
  revision: string | null;
  /** The precision on each back end, and which back ends may be tried. */
  dtype: { cpu: string; gpu: string };
  device: "auto" | "webgpu" | "wasm";
  /** The address transformers.js is imported from. */
  library: string;
  /** Weights that travel with the page: the path, on the page's own site, of the folder they are in. Null: the Hub. */
  local: { path: string } | null;
  /** In the Studio's preview the files are in memory: a file's path under the model folder, and an address the page made for it. */
  memory: Record<string, string> | null;
  /** Whether to keep the model in the browser's cache. A sandboxed frame has none. */
  browserCache: boolean;
  /**
   * Load with the runtime's rewriting of quantized graphs switched off. Some files (every Whisper model, in the build of the runtime transformers.js 4.2.0 pins) are refused
   * with "Can't create a session" otherwise. The runtime cannot be asked again after it refused, so the page starts a new worker and asks with this set.
   */
  safe?: boolean;
}

/** What a visitor gave the model. Which fields are set depends on the task. */
export interface RunInput {
  text?: string;
  labels?: string[];
  question?: string;
  context?: string;
  image?: Blob;
  audio?: Float32Array;
  /** A conversation, for a model that was trained to follow one: the whole of it so far. */
  messages?: { role: "system" | "user" | "assistant"; content: string }[];
}

export type ToWorker =
  | { type: "load"; config: WorkerConfig }
  | { type: "run"; id: number; input: RunInput; options: Record<string, HubOptionValue> }
  | { type: "stop"; id: number }
  | { type: "dispose" };

export interface ProgressMessage {
  type: "progress";
  status: string;
  file?: string;
  loaded?: number;
  total?: number;
}

export type FromWorker =
  | ProgressMessage
  | { type: "loaded"; device: "webgpu" | "wasm"; dtype: string; ms: number; samplingRate: number | null; maskToken: string | null; note?: string }
  | { type: "token"; id: number; text: string }
  | { type: "result"; id: number; output: HubOutput; ms: number }
  | { type: "error"; id?: number; message: string };

export interface Score {
  label: string;
  score: number;
}

export interface EntitySpan {
  start: number;
  end: number;
  label: string;
  score: number;
}

export interface Box {
  label: string;
  score: number;
  /** Fractions of the picture's width and height, 0 to 1. */
  box: { xmin: number; ymin: number; xmax: number; ymax: number };
}

/** What the worker answers, in the form the page shows it. */
export type HubOutput =
  | { kind: "classes"; items: Score[] }
  | { kind: "entities"; text: string; spans: EntitySpan[] }
  | { kind: "answer"; answer: string; score: number; context: string; start: number; end: number }
  | { kind: "text"; text: string }
  | { kind: "boxes"; items: Box[] }
  | { kind: "transcript"; text: string; chunks: { text: string; start: number | null; end: number | null }[] };
