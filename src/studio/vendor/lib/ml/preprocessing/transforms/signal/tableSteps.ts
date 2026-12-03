// Signal steps that change the shape of the table: the size of several channels together (vector magnitude), a new sample rate
// (resample), a spectrum or spectrogram (a table of frequencies), and window features (one row per stretch of signal, the table a
// model learns from). Each is built from lib/signal and runs one session at a time.

import { interpolateLinear, resamplePoly } from "@/lib/signal/resample";
import { amplitudeSpectrum, spectrogram, welch } from "@/lib/signal/spectral";
import { ALL_FEATURES, FEATURE_LABELS, windowFeatures, type WindowFeature } from "@/lib/signal/features";
import { WINDOW_NAMES, type WindowName } from "@/lib/signal/windows";
import type { CellValue, Column, ColumnType, DataFrame, ParamsFieldSchema, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { COMMON_PARAMS, describeRate, first, flag, names, numberOr, numericValues, prepare, rateSummary, sessionNames, sliceChannel, text, type Params, type SessionData } from "./common";

const MAX_OUTPUT_ROWS = 1_000_000;

function find(df: DataFrame, name: string): Column {
  const c = df.columns.find((x) => x.name === name);
  if (!c) throw new Error(name === "" ? "Pick a column." : `There is no column "${name}".`);
  return c;
}

function stateless(def: { id: string; name: string; description: string; params: Record<string, ParamsFieldSchema>; required?: string[]; validateParams?: (p: Params) => string | null; transform: (df: DataFrame, p: Params) => TransformResult }): void {
  const tool: Transform<Params, Record<string, never>> = {
    id: def.id,
    name: def.name,
    category: "signal",
    priority: 8,
    description: def.description,
    workerRequired: false,
    trainingOnly: false,
    paramsSchema: { properties: def.params, required: def.required ?? ["columns"] },
    validateParams: (p) => def.validateParams?.(p) ?? null,
    fit: () => ({}),
    transform: (df, p) => {
      const problem = def.validateParams?.(p);
      if (problem) throw new Error(problem);
      return def.transform(df, p);
    },
    fitTransform(df, p) {
      return { result: this.transform(df, p, {}), state: {} };
    },
  };
  registerTransform(tool);
}

const WINDOW_OPTIONS = [{ value: "hann", label: "Hann (the usual choice)" }, { value: "hamming", label: "Hamming" }, { value: "blackman", label: "Blackman (least leakage)" }, { value: "rect", label: "None (rectangular)" }];

function sessionOf(df: DataFrame, p: Params): Column | undefined {
  const name = first(p.sessionColumn) || (df.columns.some((c) => c.name === "session") ? "session" : "");
  return name ? df.columns.find((c) => c.name === name) : undefined;
}

// ---- Vector magnitude ---------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "signal-magnitude",
  name: "Vector magnitude",
  description: "Combine several channels into one size: sqrt(ax² + ay² + az²) turns a three-axis accelerometer into a single measure of how hard it is moving, whatever way it is turned.",
  params: {
    columns: { ...COMMON_PARAMS.columns, minColumns: 2, label: "Channels to combine", description: "Two or more number columns, such as the three axes of one sensor." },
    outputColumn: { type: "string", label: "Name of the new column", default: "magnitude", allowNewColumn: true, description: "The new column that holds the combined size." },
    removeMean: { type: "boolean", label: "Remove each channel's average first", default: false, description: "Subtract each channel's average within its session before combining. For an accelerometer this removes gravity's constant pull, leaving only the movement." },
    sessionColumn: COMMON_PARAMS.sessionColumn,
  },
  required: ["columns"],
  validateParams: (p) => (names(p.columns).length < 2 ? "Pick at least two channels to combine." : text(p.outputColumn, "magnitude").trim() === "" ? "Give the new column a name." : null),
  transform(df, p) {
    const channels = names(p.columns).map((n) => ({ name: n, values: numericValues(find(df, n)) }));
    const out = new Array<CellValue>(df.rowCount).fill(null);
    const sessionCol = sessionOf(df, p);
    const groups = new Map<string, number[]>();
    for (let i = 0; i < df.rowCount; i++) {
      const key = sessionCol ? text(sessionCol.values[i]) : "";
      const list = groups.get(key);
      if (list) list.push(i);
      else groups.set(key, [i]);
    }
    const remove = flag(p.removeMean);
    for (const rows of groups.values()) {
      const means = channels.map((c) => {
        if (!remove) return 0;
        let s = 0, n = 0;
        for (const i of rows) if (Number.isFinite(c.values[i])) { s += c.values[i]; n++; }
        return n ? s / n : 0;
      });
      for (const i of rows) {
        let sum = 0;
        let ok = true;
        for (let k = 0; k < channels.length; k++) {
          const v = channels[k].values[i];
          if (!Number.isFinite(v)) { ok = false; break; }
          sum += (v - means[k]) ** 2;
        }
        if (ok) out[i] = Math.sqrt(sum);
      }
    }
    const name = text(p.outputColumn, "magnitude").trim();
    const columns = df.columns.filter((c) => c.name !== name);
    columns.push({ name, type: "float64", values: out });
    return { df: { ...df, columns }, diagnostics: [`Combined ${channels.map((c) => c.name).join(", ")} into ${name}${remove ? " (averages removed first)" : ""}.`] };
  },
});

// ---- Resample -----------------------------------------------------------------------------------------------------------------------------------

/** up/down close to a ratio, with a denominator no larger than `limit` (continued fractions). Null when none is close enough. */
export function rationalApproximation(ratio: number, limit = 200, tolerance = 1e-6): [number, number] | null {
  if (!(ratio > 0) || !Number.isFinite(ratio)) return null;
  let [h0, h1, k0, k1] = [0, 1, 1, 0];
  let x = ratio;
  for (let i = 0; i < 24; i++) {
    const a = Math.floor(x);
    const h2 = a * h1 + h0;
    const k2 = a * k1 + k0;
    if (k2 > limit || h2 > limit * 20) break;
    [h0, h1, k0, k1] = [h1, h2, k1, k2];
    if (Math.abs(h1 / k1 - ratio) / ratio < tolerance) return [h1, k1];
    const frac = x - a;
    if (frac < 1e-12) break;
    x = 1 / frac;
  }
  return Math.abs(h1 / k1 - ratio) / ratio < tolerance && h1 > 0 ? [h1, k1] : null;
}

function nearestIndex(t: Float64Array, value: number, hint: number): number {
  let i = Math.min(Math.max(hint, 0), t.length - 1);
  while (i + 1 < t.length && Math.abs(t[i + 1] - value) <= Math.abs(t[i] - value)) i++;
  while (i > 0 && Math.abs(t[i - 1] - value) < Math.abs(t[i] - value)) i--;
  return i;
}

stateless({
  id: "signal-resample",
  name: "Resample to a fixed rate",
  description: "Give every session the same, regular sample rate. A board that prints at an uneven rate, or two boards that sample at different rates, become comparable. Channels are interpolated; other columns take the nearest sample's value.",
  params: {
    columns: { ...COMMON_PARAMS.columns, description: "The number columns to interpolate onto the new time grid." },
    targetRateHz: { type: "number", label: "New sample rate (Hz)", minimum: 0.001, default: 100, description: "How many samples per second the result has. Resampling cannot add detail the original did not have." },
    method: { type: "select", label: "Method", enum: ["linear", "polyphase"], default: "linear", options: [{ value: "linear", label: "Linear: a straight line between samples (any timing)" }, { value: "polyphase", label: "Polyphase: filtered, for regular signals and exact ratios" }], description: "Linear works for any timing. Polyphase applies an anti-aliasing filter first, which is right when you lower the rate of a regular signal." },
    maxGapSeconds: { type: "number", label: "Do not fill gaps longer than (s, 0 = fill all)", minimum: 0, default: 0, visibleWhen: { field: "method", in: ["linear"] }, description: "Where the board stalled for longer than this, the new samples are left empty instead of drawing a line across the gap." },
    timeColumn: COMMON_PARAMS.timeColumn,
    sessionColumn: COMMON_PARAMS.sessionColumn,
    sampleRateHz: COMMON_PARAMS.sampleRateHz,
  },
  validateParams: (p) => (names(p.columns).length === 0 ? "Pick at least one channel." : numberOr(p.targetRateHz, 100) > 0 ? null : "The new sample rate must be above 0 Hz."),
  transform(df, p) {
    const channels = names(p.columns);
    for (const c of channels) find(df, c);
    const target = numberOr(p.targetRateHz, 100);
    const method = text(p.method, "linear");
    const maxGap = numberOr(p.maxGapSeconds, 0);
    const prepared = prepare(df, p, { needRate: method === "polyphase" });
    if (prepared.sessions.length === 0) throw new Error("There are no rows with a time to resample.");
    const timeName = prepared.timeColumn;
    const sessionName = prepared.sessionColumn;
    const channelValues = new Map(channels.map((c) => [c, numericValues(find(df, c))]));

    // One block per session: the source row each new sample copies its other columns from, the new time and the channels.
    interface Block { session: SessionData; source: Int32Array; time: Float64Array; channels: Map<string, Float64Array> }
    const blocks: Block[] = [];
    const notes: string[] = [];
    let total = 0;
    for (const session of prepared.sessions) {
      const n = session.rows.length;
      if (n < 2) {
        notes.push(`${session.key ? `Session "${session.key}"` : "The recording"} has one sample and was left out.`);
        continue;
      }
      let count: number;
      let source: Int32Array;
      const out = new Map<string, Float64Array>();
      if (method === "polyphase") {
        const fs = session.fs!;
        const ratio = rationalApproximation(target / fs);
        if (!ratio) throw new Error(`${target} Hz is not a simple ratio of the measured ${describeRate(fs)}. Use the linear method, or a rate that is a whole-number ratio of it.`);
        if (session.jitter > 0.1) notes.push(`${session.key ? `Session "${session.key}"` : "The recording"} is unevenly sampled (jitter ${(session.jitter * 100).toFixed(0)}%); polyphase assumes a regular rate, so linear may suit it better.`);
        const [up, down] = ratio;
        count = Math.floor((n * up) / down) + ((n * up) % down ? 1 : 0);
        source = new Int32Array(count);
        for (let i = 0; i < count; i++) source[i] = Math.min(n - 1, Math.round((i * down) / up));
        for (const c of channels) out.set(c, resamplePoly(sliceChannel(channelValues.get(c)!, session).x, up, down));
      } else {
        const duration = session.t[n - 1];
        count = Math.max(1, Math.floor(duration * target + 1e-9) + 1);
        const grid = Float64Array.from({ length: count }, (_, i) => i / target);
        source = new Int32Array(count);
        let hint = 0;
        for (let i = 0; i < count; i++) hint = source[i] = nearestIndex(session.t, grid[i], hint);
        for (const c of channels) {
          const slice = sliceChannel(channelValues.get(c)!, session);
          const y = interpolateLinear(session.t, slice.x, grid);
          // A stretch that was missing, or a stall longer than the limit, is left empty rather than filled with a made-up line.
          for (let i = 0; i < count; i++) {
            const j = source[i];
            if (slice.missing[j] && Math.abs(session.t[j] - grid[i]) < 0.5 / target + 1e-12) y[i] = NaN;
            else if (maxGap > 0) {
              let lo = j;
              while (lo > 0 && session.t[lo] > grid[i]) lo--;
              const hi = Math.min(n - 1, lo + 1);
              if (session.t[hi] - session.t[lo] > maxGap) y[i] = NaN;
            }
          }
          out.set(c, y);
        }
      }
      total += count;
      if (total > MAX_OUTPUT_ROWS) throw new Error(`Resampling to ${target} Hz would make more than ${MAX_OUTPUT_ROWS.toLocaleString()} rows. Choose a lower rate.`);
      blocks.push({ session, source, time: Float64Array.from({ length: count }, (_, i) => session.t0 + i / target), channels: out });
    }
    if (blocks.length === 0) throw new Error("No session has enough samples to resample.");

    const columns: Column[] = df.columns.map((col): Column => {
      const values: CellValue[] = [];
      for (const b of blocks) {
        for (let i = 0; i < b.source.length; i++) {
          if (col.name === timeName) values.push(b.time[i]);
          else if (col.name === "seq" && col.type !== "string" && sessionName !== null) values.push(i);
          else if (channelValues.has(col.name)) {
            const v = b.channels.get(col.name)![i];
            values.push(Number.isFinite(v) ? v : null);
          } else values.push(col.values[b.session.rows[b.source[i]]]);
        }
      }
      return { ...col, values };
    });
    const rowCount = columns[0]?.values.length ?? 0;
    return {
      df: { ...df, columns, rowCount },
      diagnostics: [`Resampled ${sessionNames(prepared)} from ${rateSummary(prepared) || "its own timing"} to ${describeRate(target)} (${method}): ${df.rowCount.toLocaleString()} → ${rowCount.toLocaleString()} rows.`, ...notes],
    };
  },
});

// ---- Spectrum -----------------------------------------------------------------------------------------------------------------------------------

function fromTo(p: Params, fs: number): number {
  const limit = numberOr(p.maxFrequencyHz, 0);
  return limit > 0 ? Math.min(limit, fs / 2) : fs / 2;
}

stateless({
  id: "signal-spectrum",
  name: "Spectrum (FFT)",
  description: "Show which frequencies a signal contains: a table of frequency against strength for each channel of each session. A 3 Hz wave shows up as a peak at 3 Hz, mains hum as a peak at 50 Hz. Welch's method averages several windows for a smoother, more reliable picture.",
  params: {
    columns: { ...COMMON_PARAMS.columns },
    method: { type: "select", label: "Method", enum: ["amplitude", "welch"], default: "welch", options: [{ value: "amplitude", label: "Amplitude of the whole signal (a pure tone of size A shows as A)" }, { value: "welch", label: "Power spectral density (Welch: smoother, for noisy signals)" }], description: "Amplitude reads one tone's size straight off the chart. Welch's power spectral density averages overlapping windows, which is what to use for noisy sensor data." },
    window: { type: "select", label: "Window", enum: [...WINDOW_NAMES], default: "hann", options: WINDOW_OPTIONS, description: "Fades each stretch of signal in and out before analysing it, which stops its sharp ends from smearing across the spectrum." },
    segmentSamples: { type: "number", label: "Window length (samples)", minimum: 8, maximum: 65536, default: 256, visibleWhen: { field: "method", in: ["welch"] }, description: "A longer window separates close frequencies better; a shorter one averages more windows and looks smoother." },
    overlap: { type: "number", label: "Overlap between windows (0–0.9)", minimum: 0, maximum: 0.9, default: 0.5, visibleWhen: { field: "method", in: ["welch"] }, advanced: true, description: "How much neighbouring windows share. 0.5 is the usual choice." },
    scale: { type: "select", label: "Show strength as", enum: ["linear", "db"], default: "linear", options: [{ value: "linear", label: "Linear" }, { value: "db", label: "Decibels (log scale: small peaks stay visible)" }], description: "Decibels compress a wide range of strengths so weak frequencies can be seen next to strong ones." },
    maxFrequencyHz: { type: "number", label: "Highest frequency to keep (Hz, 0 = all)", minimum: 0, default: 0, advanced: true, description: "Frequencies above this are left out of the table. 0 keeps everything up to half the sample rate." },
    timeColumn: COMMON_PARAMS.timeColumn,
    sessionColumn: COMMON_PARAMS.sessionColumn,
    sampleRateHz: COMMON_PARAMS.sampleRateHz,
  },
  validateParams: (p) => (names(p.columns).length === 0 ? "Pick at least one channel." : null),
  transform(df, p) {
    const channels = names(p.columns);
    const method = text(p.method, "welch");
    const window = text(p.window, "hann") as WindowName;
    const db = text(p.scale, "linear") === "db";
    const prepared = prepare(df, p);
    if (prepared.sessions.length === 0) throw new Error("There are no rows with a time to analyse.");
    const sessionOut: string[] = [], channelOut: string[] = [], freqOut: number[] = [], valueOut: number[] = [];
    const notes: string[] = [];
    for (const channel of channels) {
      const values = numericValues(find(df, channel));
      for (const session of prepared.sessions) {
        const { x } = sliceChannel(values, session);
        if (x.length < 8 || x.every((v) => Number.isNaN(v))) {
          notes.push(`${channel} in ${session.key || "the recording"} has too few samples for a spectrum.`);
          continue;
        }
        const fs = session.fs!;
        const spectrum = method === "amplitude" ? amplitudeSpectrum(x, fs, window) : welch(x, fs, { segmentLength: Math.min(numberOr(p.segmentSamples, 256), x.length), overlap: Math.floor(Math.min(numberOr(p.segmentSamples, 256), x.length) * numberOr(p.overlap, 0.5)), window, detrend: "constant", scaling: "density" });
        const limit = fromTo(p, fs);
        for (let k = 0; k < spectrum.frequencies.length; k++) {
          if (spectrum.frequencies[k] > limit + 1e-9) break;
          sessionOut.push(session.key);
          channelOut.push(channel);
          freqOut.push(spectrum.frequencies[k]);
          const v = spectrum.power[k];
          valueOut.push(db ? (method === "amplitude" ? 20 : 10) * Math.log10(Math.max(v, 1e-20)) : v);
        }
        if (freqOut.length > MAX_OUTPUT_ROWS) throw new Error("The spectrum would be more than a million rows. Choose fewer channels or a shorter window.");
      }
    }
    const valueName = `${method === "amplitude" ? "amplitude" : "power"}${db ? "_db" : ""}`;
    const hasSession = prepared.sessionColumn !== null;
    const columns: Column[] = [
      ...(hasSession ? [{ name: "session", type: "string" as ColumnType, values: sessionOut as CellValue[] }] : []),
      { name: "channel", type: "string", values: channelOut },
      { name: "frequency_hz", type: "float64", values: freqOut },
      { name: valueName, type: "float64", values: valueOut },
    ];
    return { df: { columns, rowCount: freqOut.length }, diagnostics: [`${method === "amplitude" ? "Amplitude spectrum" : "Welch power spectral density"} of ${channels.length} channel${channels.length === 1 ? "" : "s"}, ${sessionNames(prepared)}: ${freqOut.length.toLocaleString()} frequencies in all.`, ...notes] };
  },
});

stateless({
  id: "signal-spectrogram",
  name: "Spectrogram",
  description: "How a signal's frequencies change over time: for each short stretch, the strength at each frequency. A whistle rising in pitch shows as a line climbing the chart. The table has one row per time, frequency and channel.",
  params: {
    columns: { ...COMMON_PARAMS.columns },
    segmentSamples: { type: "number", label: "Window length (samples)", minimum: 8, maximum: 16384, default: 128, description: "Samples in each stretch analysed. Longer windows separate frequencies better and time worse." },
    overlap: { type: "number", label: "Overlap between windows (0–0.95)", minimum: 0, maximum: 0.95, default: 0.75, description: "How much neighbouring windows share. More overlap gives a smoother picture and a larger table." },
    window: { type: "select", label: "Window", enum: [...WINDOW_NAMES], default: "hann", options: WINDOW_OPTIONS, advanced: true, description: "Fades each stretch in and out before analysing it." },
    scale: { type: "select", label: "Show strength as", enum: ["db", "linear"], default: "db", options: [{ value: "db", label: "Decibels" }, { value: "linear", label: "Linear" }], description: "Decibels keep weak and strong frequencies visible together." },
    maxFrequencyHz: { type: "number", label: "Highest frequency to keep (Hz, 0 = all)", minimum: 0, default: 0, advanced: true, description: "Frequencies above this are left out. 0 keeps everything up to half the sample rate." },
    timeColumn: COMMON_PARAMS.timeColumn,
    sessionColumn: COMMON_PARAMS.sessionColumn,
    sampleRateHz: COMMON_PARAMS.sampleRateHz,
  },
  validateParams: (p) => (names(p.columns).length === 0 ? "Pick at least one channel." : null),
  transform(df, p) {
    const channels = names(p.columns);
    const db = text(p.scale, "db") === "db";
    const prepared = prepare(df, p);
    if (prepared.sessions.length === 0) throw new Error("There are no rows with a time to analyse.");
    const sessionOut: string[] = [], channelOut: string[] = [], timeOut: number[] = [], freqOut: number[] = [], powerOut: number[] = [];
    const notes: string[] = [];
    for (const channel of channels) {
      const values = numericValues(find(df, channel));
      for (const session of prepared.sessions) {
        const { x } = sliceChannel(values, session);
        const seg = Math.floor(numberOr(p.segmentSamples, 128));
        if (x.length < seg || x.every((v) => Number.isNaN(v))) {
          notes.push(`${channel} in ${session.key || "the recording"} has fewer samples than the window of ${seg}.`);
          continue;
        }
        const fs = session.fs!;
        const result = spectrogram(x, fs, { segmentLength: seg, overlap: Math.min(seg - 1, Math.floor(seg * numberOr(p.overlap, 0.75))), window: text(p.window, "hann") as WindowName, detrend: "constant", scaling: "density" });
        const limit = fromTo(p, fs);
        for (let f = 0; f < result.frames.length; f++) {
          for (let k = 0; k < result.frequencies.length; k++) {
            if (result.frequencies[k] > limit + 1e-9) break;
            sessionOut.push(session.key);
            channelOut.push(channel);
            timeOut.push(result.times[f]);
            freqOut.push(result.frequencies[k]);
            powerOut.push(db ? 10 * Math.log10(Math.max(result.frames[f][k], 1e-20)) : result.frames[f][k]);
          }
        }
        if (timeOut.length > MAX_OUTPUT_ROWS) throw new Error("The spectrogram would be more than a million rows. Use a longer window, less overlap, a lower top frequency or fewer channels.");
      }
    }
    const hasSession = prepared.sessionColumn !== null;
    const columns: Column[] = [
      ...(hasSession ? [{ name: "session", type: "string" as ColumnType, values: sessionOut as CellValue[] }] : []),
      { name: "channel", type: "string", values: channelOut },
      { name: "time_s", type: "float64", values: timeOut },
      { name: "frequency_hz", type: "float64", values: freqOut },
      { name: db ? "power_db" : "power", type: "float64", values: powerOut },
    ];
    return { df: { columns, rowCount: timeOut.length }, diagnostics: [`Spectrogram of ${channels.length} channel${channels.length === 1 ? "" : "s"}, ${sessionNames(prepared)}: ${timeOut.length.toLocaleString()} values.`, ...notes] };
  },
});

// ---- Window features ----------------------------------------------------------------------------------------------------------------------------

/** "0.5-3, 3-8" as [[0.5, 3], [3, 8]]. Throws a plain message when a band cannot be read. */
export function parseBands(source: string): [number, number][] {
  const bands: [number, number][] = [];
  for (const part of source.split(/[,;]+/).map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d*\.?\d+)\s*(?:-|–|to)\s*(\d*\.?\d+)$/.exec(part);
    if (!m) throw new Error(`"${part}" is not a band. Write bands like 0.5-3, 3-8 (Hz).`);
    const lo = Number(m[1]);
    const hi = Number(m[2]);
    if (!(lo < hi)) throw new Error(`The band ${part} must start below where it ends.`);
    bands.push([lo, hi]);
  }
  return bands;
}

stateless({
  id: "signal-window-features",
  name: "Window features (for learning)",
  description: "Cut each recording into short windows and describe each one with a few numbers (average, spread, RMS, dominant frequency…). One row per window, with its label: this is the table a model learns gestures, activities or faults from.",
  params: {
    columns: { ...COMMON_PARAMS.columns },
    windowSeconds: { type: "number", label: "Window length (s)", minimum: 0.01, default: 2, description: "How much signal each row describes. Long enough to hold one whole movement or a few cycles of what you want to detect." },
    hopSeconds: { type: "number", label: "Step between windows (s)", minimum: 0.01, default: 1, description: "How far the window moves each time. Equal to the window length for no overlap; half of it for the usual 50% overlap." },
    features: { type: "multiselect", label: "Features", enum: [...ALL_FEATURES], default: ["mean", "std", "min", "max", "rms"], options: ALL_FEATURES.map((f) => ({ value: f, label: FEATURE_LABELS[f] })), description: "What to calculate for each channel in each window. Statistics describe the size and shape; the frequency features describe how fast it changes." },
    bands: { type: "string", label: "Power in frequency bands (Hz, optional)", default: "", placeholder: "0.5-3, 3-8", description: "Add the signal's power inside each band, written as low-high pairs separated by commas, for example 0.5-3, 3-8. Each becomes a column." },
    labelColumn: { type: "columns", label: "Label column", columnRole: "input", maxColumns: 1, description: "The column that says what was happening (the recorder's label column is used when this is left empty and it exists). Each window gets one label." },
    labelRule: { type: "select", label: "When a window holds several labels", enum: ["majority", "last", "drop_mixed"], default: "majority", options: [{ value: "majority", label: "Use the most common one" }, { value: "last", label: "Use the last one" }, { value: "drop_mixed", label: "Drop the window (keep only clean ones)" }], description: "Windows that straddle a change from one label to another can be given the main label or dropped. Dropping gives cleaner training data." },
    onlyLabeled: { type: "boolean", label: "Keep only labelled windows", default: false, description: "Drop windows that have no label, so the table can be used for training straight away." },
    minCoverage: { type: "number", label: "Least share of samples present (0–1)", minimum: 0, maximum: 1, default: 0.8, advanced: true, description: "A window with fewer samples than this share of what it should hold (the board stalled, readings are missing) is dropped." },
    timeColumn: COMMON_PARAMS.timeColumn,
    sessionColumn: COMMON_PARAMS.sessionColumn,
    sampleRateHz: COMMON_PARAMS.sampleRateHz,
  },
  validateParams: (p) => {
    if (names(p.columns).length === 0) return "Pick at least one channel.";
    if (!(numberOr(p.windowSeconds, 2) > 0)) return "The window length must be above 0 seconds.";
    if (!(numberOr(p.hopSeconds, 1) > 0)) return "The step must be above 0 seconds.";
    if (names(p.features).length === 0 && text(p.bands).trim() === "") return "Choose at least one feature or a frequency band.";
    try {
      parseBands(text(p.bands));
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return null;
  },
  transform(df, p) {
    const channels = names(p.columns);
    const features = names(p.features).filter((f): f is WindowFeature => (ALL_FEATURES as readonly string[]).includes(f));
    const bands = parseBands(text(p.bands));
    const prepared = prepare(df, p);
    if (prepared.sessions.length === 0) throw new Error("There are no rows with a time to cut into windows.");
    const labelName = first(p.labelColumn) || (df.columns.some((c) => c.name === "label") ? "label" : "");
    const labelCol = labelName ? find(df, labelName) : null;
    const rule = text(p.labelRule, "majority");
    const onlyLabeled = flag(p.onlyLabeled);
    const minCoverage = numberOr(p.minCoverage, 0.8);
    const channelValues = channels.map((c) => ({ name: c, values: numericValues(find(df, c)) }));

    const outSession: string[] = [], outStart: number[] = [], outEnd: number[] = [], outSamples: number[] = [], outLabel: CellValue[] = [];
    const feat = new Map<string, number[]>();
    const featureNames: { channel: string; key: string; name: string }[] = [];
    for (const c of channels) {
      for (const f of features) featureNames.push({ channel: c, key: f, name: `${c}_${f}` });
      for (const [a, b] of bands) featureNames.push({ channel: c, key: `power_${a}_${b}`, name: `${c}_power_${a}_${b}` });
    }
    for (const f of featureNames) feat.set(f.name, []);
    let dropped = 0;
    let droppedUnlabeled = 0;
    const slices = new Map<string, ReturnType<typeof sliceChannel>>();
    for (const session of prepared.sessions) {
      const fs = session.fs!;
      const size = Math.max(2, Math.round(numberOr(p.windowSeconds, 2) * fs));
      const hop = Math.max(1, Math.round(numberOr(p.hopSeconds, 1) * fs));
      const n = session.rows.length;
      if (n < size) {
        dropped++;
        continue;
      }
      for (const c of channelValues) slices.set(c.name, sliceChannel(c.values, session));
      for (let start = 0; start + size <= n; start += hop) {
        const end = start + size;
        // How much of the window was really measured, and what it was called.
        let present = 0;
        for (let k = start; k < end; k++) if (channelValues.every((c) => Number.isFinite(c.values[session.rows[k]]))) present++;
        if (present / size < minCoverage) {
          dropped++;
          continue;
        }
        let label: CellValue = null;
        if (labelCol) {
          const counts = new Map<string, number>();
          let lastLabel: string | null = null;
          for (let k = start; k < end; k++) {
            const v = labelCol.values[session.rows[k]];
            if (v === null || v === undefined || v === "") continue;
            const s = String(v);
            counts.set(s, (counts.get(s) ?? 0) + 1);
            lastLabel = s;
          }
          const labelled = [...counts.values()].reduce((a, b) => a + b, 0);
          if (rule === "drop_mixed" && (counts.size > 1 || (counts.size === 1 && labelled < size))) {
            dropped++;
            continue;
          }
          if (rule === "last") label = lastLabel;
          else if (counts.size > 0) label = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
        }
        if (onlyLabeled && label === null) {
          droppedUnlabeled++;
          continue;
        }
        outSession.push(session.key);
        outStart.push(session.t0 + session.t[start]);
        outEnd.push(session.t0 + session.t[end - 1]);
        outSamples.push(present);
        outLabel.push(label);
        for (const c of channelValues) {
          const x = slices.get(c.name)!.x.subarray(start, end);
          const kept = Float64Array.from(x).filter((v) => Number.isFinite(v));
          const computed = windowFeatures(kept, features, { sampleRateHz: fs, bands });
          for (const f of featureNames.filter((f) => f.channel === c.name)) feat.get(f.name)!.push(computed[f.key] ?? NaN);
        }
      }
    }
    const hasSession = prepared.sessionColumn !== null;
    const columns: Column[] = [
      ...(hasSession ? [{ name: "session", type: "string" as ColumnType, values: outSession as CellValue[] }] : []),
      { name: "window_start", type: "float64", values: outStart },
      { name: "window_end", type: "float64", values: outEnd },
      { name: "samples", type: "int64", values: outSamples },
      ...(labelCol ? [{ name: "label", type: "string" as ColumnType, values: outLabel }] : []),
      ...featureNames.map((f): Column => ({ name: f.name, type: "float64", values: feat.get(f.name)!.map((v) => (Number.isFinite(v) ? v : null)) })),
    ];
    const rowCount = outStart.length;
    return {
      df: { columns, rowCount },
      diagnostics: [
        `${rowCount.toLocaleString()} window${rowCount === 1 ? "" : "s"} of ${numberOr(p.windowSeconds, 2)} s every ${numberOr(p.hopSeconds, 1)} s from ${sessionNames(prepared)} at ${rateSummary(prepared)}, ${featureNames.length} feature column${featureNames.length === 1 ? "" : "s"}.`,
        ...(dropped ? [`${dropped} window${dropped === 1 ? "" : "s"} dropped (too few samples${rule === "drop_mixed" ? " or more than one label" : ""}).`] : []),
        ...(droppedUnlabeled ? [`${droppedUnlabeled} window${droppedUnlabeled === 1 ? "" : "s"} dropped for having no label.`] : []),
        ...(labelCol ? [] : ["There is no label column, so the table has no label to learn from."]),
      ],
    };
  },
});

