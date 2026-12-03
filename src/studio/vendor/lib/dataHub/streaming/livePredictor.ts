// A trained model run on the live signal: while a board is recording, every so often the latest readings are turned into what the model expects, the model answers, and the answer can be
// sent back to the board (to light an LED, move a servo, print "SHAKE" on a screen).
//
// What the model expects is read off the model itself: its feature names. Two kinds of model are understood.
//   - A model trained on single readings: its features are channel names (ax, ay, az). The latest value of each is its input.
//   - A model trained on windows: its features are `<channel>_<feature>` (ax_mean, ax_std, ax_power_0.5_3), the table the PrepFlow Window features step makes. The latest window of the signal is cut
//     out and put through THAT step, the very code that made the training table, so the numbers are made the same way; the only thing it cannot know is the window length, which the person
//     says (it must be the one the model was trained with).
// The model runs in one TF.js worker that stays up for the whole run (pipelines/ml/streamPredictions.ts): the worker asks for the next window when it has answered the last.

import "@/lib/ml/preprocessing/transforms/index";
import { getTransform } from "@/lib/ml/preprocessing/registry";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { decodeClassification, decodeRegression, rowMatchesClasses } from "@/lib/ml/predictions";
import type { ResolvedModelHead } from "@/lib/ml/modelHeads";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { ALL_FEATURES } from "@/lib/signal/features";
import { streamPredictions } from "@/lib/pipelines/ml/streamPredictions";
import { TfjsRunCancelled } from "@/lib/pipelines/ml/tfjsRun";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import type { Recording } from "./recording";

/** A model ready to be run live: its weights, which output is read, and the inputs it expects, in order. */
export interface LiveModel {
  name: string;
  artifact: ModelArtifactFile;
  head: ResolvedModelHead;
  featureNames: string[];
}

export type LiveInputSetup =
  /** The latest reading of each channel the model names. */
  | { kind: "latest" }
  /** The latest `windowSeconds` of signal, described the way the Window features step describes it. */
  | { kind: "windows"; windowSeconds: number };

export interface LiveSetup {
  input: LiveInputSetup;
  /** Seconds between answers. */
  everySeconds: number;
  sendBack: null | {
    /** What is written to the board. */
    format: "label" | "label-confidence" | "index";
    /** Send only when the answer changes. */
    onlyWhenChanged: boolean;
    /** An answer less sure than this is not sent (0–1). */
    minConfidence: number;
  };
}

export interface LivePrediction {
  at: number;
  /** The class, for a classification model. */
  label: string | null;
  confidence: number | null;
  /** One probability per class, in the model's class order. */
  probabilities: { label: string; probability: number }[] | null;
  /** The number, for a regression model. */
  value: number | null;
  /** Samples the answer was made from. */
  samples: number;
}

export interface LiveState {
  status: "starting" | "running" | "waiting" | "error" | "stopped";
  message: string | null;
  latest: LivePrediction | null;
  /** Answers so far, and how many were sent to the board. */
  predictions: number;
  sent: number;
  /** The last thing sent to the board. */
  lastSent: string | null;
}

export const INITIAL_LIVE_STATE: LiveState = { status: "starting", message: null, latest: null, predictions: 0, sent: 0, lastSent: null };

// ── What the model needs, from its feature names ───────────────────────────────────────────────────────────────────────────────────────

export type LiveInputPlan =
  | { kind: "latest"; channels: string[] }
  | { kind: "windows"; windowSeconds: number; channels: string[]; params: Record<string, unknown> };

const POWER = /^power_(-?\d+(?:\.\d+)?)_(-?\d+(?:\.\d+)?)$/;

/** Which channel and which feature a name like `ax_power_0.5_3` is: the longest channel name it starts with, then what is left. */
function splitFeatureName(name: string, channels: readonly string[]): { channel: string; key: string } | null {
  for (const channel of [...channels].sort((a, b) => b.length - a.length)) {
    if (name.startsWith(`${channel}_`)) return { channel, key: name.slice(channel.length + 1) };
  }
  return null;
}

/** How to make the model's inputs from the recording, or why they cannot be made. */
export function planLiveInput(featureNames: readonly string[], channels: readonly string[], input: LiveInputSetup): { ok: true; plan: LiveInputPlan } | { ok: false; message: string } {
  if (featureNames.length === 0) return { ok: false, message: "The model does not record which inputs it reads, so it cannot be fed from a board." };
  if (input.kind === "latest") {
    const missing = featureNames.filter((n) => !channels.includes(n));
    if (missing.length > 0) {
      return { ok: false, message: `The model reads ${missing.map((n) => `"${n}"`).join(", ")}, which the board does not print (it prints ${channels.join(", ") || "nothing yet"}). If the model was trained on windows (names like ax_mean), choose a window of the signal.` };
    }
    return { ok: true, plan: { kind: "latest", channels: [...featureNames] } };
  }
  if (!(input.windowSeconds > 0)) return { ok: false, message: "The window must be longer than 0 seconds." };
  const usedChannels: string[] = [];
  const features = new Set<string>();
  const bands = new Set<string>();
  const unknown: string[] = [];
  for (const name of featureNames) {
    const split = splitFeatureName(name, channels);
    if (!split) {
      unknown.push(name);
      continue;
    }
    const power = POWER.exec(split.key);
    if (power) bands.add(`${power[1]}-${power[2]}`);
    else if ((ALL_FEATURES as readonly string[]).includes(split.key)) features.add(split.key);
    else {
      unknown.push(name);
      continue;
    }
    if (!usedChannels.includes(split.channel)) usedChannels.push(split.channel);
  }
  if (unknown.length > 0) {
    return { ok: false, message: `The model reads ${unknown.slice(0, 4).map((n) => `"${n}"`).join(", ")}${unknown.length > 4 ? " and more" : ""}, which cannot be made from a window of what the board prints (${channels.join(", ") || "nothing yet"}). Its inputs must be named like ax_mean, ax_std or ax_power_0.5_3.` };
  }
  return {
    ok: true,
    plan: {
      kind: "windows",
      windowSeconds: input.windowSeconds,
      channels: usedChannels,
      params: {
        columns: usedChannels,
        windowSeconds: input.windowSeconds,
        hopSeconds: input.windowSeconds,
        features: [...features],
        bands: [...bands].join(", "),
        onlyLabeled: false,
        minCoverage: 0.5,
        sessionColumn: "session",
        timeColumn: "t",
      },
    },
  };
}

/** The model's inputs from the latest samples of the recording, or what it is still waiting for. */
export function liveInputRow(plan: LiveInputPlan, featureNames: readonly string[], recording: Recording): { ok: true; values: Float32Array; samples: number } | { ok: false; waiting: string; problem?: boolean } {
  if (plan.kind === "latest") {
    const values = new Float32Array(featureNames.length);
    for (let i = 0; i < featureNames.length; i++) {
      const value = recording.tail(featureNames[i], 1).values[0];
      if (value === undefined || !Number.isFinite(value)) return { ok: false, waiting: `Waiting for a reading of ${featureNames[i]}…` };
      values[i] = value;
    }
    return { ok: true, values, samples: 1 };
  }
  const rate = recording.stats().sampleRateHz;
  if (!rate || !(rate > 0)) return { ok: false, waiting: "Measuring the sample rate…" };
  const size = Math.max(2, Math.round(plan.windowSeconds * rate));
  const need = size + 1;
  const first = recording.tail(plan.channels[0], need);
  if (first.values.length < need) {
    // Either the recording has not run long enough, or it lets go of samples before holding a whole window.
    return recording.rowCount < need
      ? { ok: false, waiting: `Collecting the first ${plan.windowSeconds} s (${first.values.length.toLocaleString()} of ${need.toLocaleString()} samples)…` }
      : { ok: false, waiting: `The recording holds ${first.values.length.toLocaleString()} samples at a time, fewer than a ${plan.windowSeconds} s window needs (${need.toLocaleString()}). Use a shorter window.`, problem: true };
  }
  const columns: DataFrame["columns"] = [
    { name: "session", type: "string", values: new Array(need).fill("live") },
    { name: "t", type: "float64", values: Array.from(first.t) },
    ...plan.channels.map((name) => ({ name, type: "float64" as const, values: Array.from(recording.tail(name, need).values, (v) => (Number.isFinite(v) ? v : null)) })),
  ];
  const step = getTransform("signal-window-features");
  if (!step) return { ok: false, waiting: "The window feature step is not available.", problem: true };
  let table: DataFrame;
  try {
    table = step.fitTransform({ columns, rowCount: need }, plan.params as never).result.df;
  } catch (error) {
    return { ok: false, waiting: error instanceof Error ? error.message : String(error), problem: true };
  }
  if (table.rowCount === 0) return { ok: false, waiting: "Waiting for a complete window…" };
  const at = table.rowCount - 1;
  const values = new Float32Array(featureNames.length);
  for (let i = 0; i < featureNames.length; i++) {
    const column = table.columns.find((c) => c.name === featureNames[i]);
    const value = column?.values[at];
    if (typeof value !== "number" || !Number.isFinite(value)) return { ok: false, waiting: `The window gave no value for ${featureNames[i]}.`, problem: true };
    values[i] = value;
  }
  return { ok: true, values, samples: need };
}

// ── Running it ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

/** What is written to the board for an answer. */
export function sendBackText(prediction: LivePrediction, format: "label" | "label-confidence" | "index", classNames: readonly string[]): string | null {
  if (prediction.label === null) return prediction.value === null ? null : String(Number(prediction.value.toPrecision(6)));
  if (format === "index") return String(classNames.indexOf(prediction.label));
  if (format === "label-confidence") return `${prediction.label},${(prediction.confidence ?? 0).toFixed(2)}`;
  return prediction.label;
}

export interface LivePredictorOptions {
  recording: Recording;
  model: LiveModel;
  setup: LiveSetup;
  /** Writes a line to the board. Absent when the board cannot be written to. */
  write?: (text: string) => Promise<void>;
  workerFactory?: () => TfjsWorkerLike;
  onChange: (state: LiveState) => void;
  now?: () => number;
}

export class LivePredictor {
  private readonly abort = new AbortController();
  private state: LiveState = { ...INITIAL_LIVE_STATE };
  private run: Promise<void> | null = null;

  constructor(private readonly options: LivePredictorOptions) {}

  get current(): LiveState {
    return this.state;
  }

  private set(patch: Partial<LiveState>): void {
    this.state = { ...this.state, ...patch };
    this.options.onChange(this.state);
  }

  /** Starts the run. Resolves when it ends (stopped, or failed: the failure is in the state, never thrown). */
  start(): Promise<void> {
    if (this.run) return this.run;
    const { model, recording, setup } = this.options;
    const planned = planLiveInput(model.featureNames, recording.channels, setup.input);
    if (!planned.ok) {
      this.set({ status: "error", message: planned.message });
      this.run = Promise.resolve();
      return this.run;
    }
    if (setup.sendBack && !this.options.write) {
      this.set({ status: "error", message: "This board cannot be written to, so the answers cannot be sent back. Turn that off, or use a board connected by USB." });
      this.run = Promise.resolve();
      return this.run;
    }
    const plan = planned.plan;
    const everyMs = Math.max(100, Math.round(setup.everySeconds * 1000));
    const now = this.options.now ?? (() => Date.now());
    this.set({ status: "starting", message: "Loading the model…" });
    this.run = streamPredictions<{ at: number; samples: number }>({
      artifact: model.artifact,
      headIndex: model.head.index,
      signal: this.abort.signal,
      workerFactory: this.options.workerFactory,
      label: "Live prediction",
      nextPage: async () => {
        for (;;) {
          await sleep(everyMs, this.abort.signal);
          if (this.abort.signal.aborted) return null;
          const row = liveInputRow(plan, model.featureNames, recording);
          if (row.ok) return { rows: 1, width: model.featureNames.length, features: row.values, meta: { at: now(), samples: row.samples } };
          this.set({ status: row.problem ? "error" : "waiting", message: row.waiting });
        }
      },
      onPredictions: async (page, predictions, width) => {
        const row = Array.from(predictions.subarray(0, width));
        const meta = page.meta!;
        const head = model.head;
        let prediction: LivePrediction;
        if (head.taskType === "regression") {
          prediction = { at: meta.at, label: null, confidence: null, probabilities: null, value: decodeRegression(row), samples: meta.samples };
        } else {
          if (!rowMatchesClasses(row, head.classNames)) throw new Error(`The model gave ${width} output value(s), but it records ${head.classNames.length} classes.`);
          const decoded = decodeClassification(row, head.classNames);
          prediction = { at: meta.at, label: decoded.label, confidence: decoded.confidence, probabilities: head.classNames.map((label, i) => ({ label, probability: decoded.probabilities[i] })), value: null, samples: meta.samples };
        }
        const patch: Partial<LiveState> = { status: "running", message: null, latest: prediction, predictions: this.state.predictions + 1 };
        const send = setup.sendBack;
        if (send && this.options.write) {
          const text = sendBackText(prediction, send.format, head.classNames);
          const sure = prediction.confidence === null || prediction.confidence >= send.minConfidence;
          if (text !== null && sure && !(send.onlyWhenChanged && text === this.state.lastSent)) {
            try {
              await this.options.write(text);
              patch.sent = this.state.sent + 1;
              patch.lastSent = text;
            } catch (error) {
              patch.message = `Could not send to the board: ${error instanceof Error ? error.message : String(error)}`;
            }
          }
        }
        this.set(patch);
      },
    })
      .then(() => this.set({ status: "stopped" }))
      .catch((error) => {
        if (error instanceof TfjsRunCancelled || this.abort.signal.aborted) this.set({ status: "stopped" });
        else this.set({ status: "error", message: error instanceof Error ? error.message : String(error) });
      });
    return this.run;
  }

  stop(): void {
    this.abort.abort();
  }
}
