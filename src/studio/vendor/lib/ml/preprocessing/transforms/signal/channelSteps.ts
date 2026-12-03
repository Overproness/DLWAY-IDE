// Signal steps that turn each channel of each session into another channel of the same length: remove a trend, calibrate, filter
// (low-pass, high-pass, band-pass, band-stop, notch), smooth, remove spikes, take an envelope, and mark peaks. Each is a few lines
// over lib/signal, which is checked against SciPy, so the numbers here are the numbers a Python notebook gives.

import { hilbertEnvelope, rmsEnvelope } from "@/lib/signal/envelope";
import { butterworth, butterworthProblem, notch, sosfilt, sosfiltZi, sosfiltfilt, sosfiltfiltPadLength, type FilterKind, type Sos } from "@/lib/signal/iir";
import { findPeaks } from "@/lib/signal/peaks";
import { detrend } from "@/lib/signal/resample";
import { hampel, medianFilter, movingAverage, savitzkyGolay, savitzkyGolayProblem } from "@/lib/signal/smooth";
import { flag, numberOr, registerChannelStep, text } from "./common";

/** Runs sections over a channel: forward and back (no delay) or once forward (causal), starting from the first value so there is no start-up jump. */
export function applySections(sos: readonly Sos[], x: Float64Array, zeroPhase: boolean): { y?: Float64Array; skip?: string } {
  if (zeroPhase) {
    const need = sosfiltfiltPadLength(sos);
    if (x.length <= need) return { skip: `only ${x.length} samples, and zero-phase filtering needs more than ${need}. Left unfiltered.` };
    return { y: sosfiltfilt(sos, x) };
  }
  const start = x[0];
  return { y: sosfilt(sos, x, sosfiltZi(sos).map(([a, b]) => [a * start, b * start])).y };
}

registerChannelStep({
  id: "signal-detrend",
  name: "Remove drift (detrend)",
  description: "Take out a slow trend, such as a sensor warming up, so what is left is the signal's movement around zero. Removes the average or the best straight line, in each session on its own.",
  defaultSuffix: "_detrended",
  needsRate: false,
  params: {
    kind: { type: "select", label: "Remove", enum: ["linear", "constant"], default: "linear", options: [{ value: "linear", label: "The best straight line (a steady drift)" }, { value: "constant", label: "The average only (an offset)" }], description: "A straight line takes out a steady rise or fall as well as the offset; the average takes out the offset only." },
  },
  process: (x, { p }) => ({ y: detrend(x, text(p.kind, "linear") === "constant" ? "constant" : "linear") }),
  summary: (p) => `Removed ${text(p.kind, "linear") === "constant" ? "the average" : "the straight-line trend"}`,
});

registerChannelStep({
  id: "signal-calibrate",
  name: "Calibrate to units",
  description: "Turn the board's raw numbers into real units: multiply and add, or give two readings you know (for example 0 °C and 100 °C) and let DLWAY work out the multiplier and offset.",
  defaultSuffix: "_cal",
  needsRate: false,
  params: {
    mode: { type: "select", label: "How", enum: ["gain_offset", "two_point"], default: "gain_offset", options: [{ value: "gain_offset", label: "Multiply and add" }, { value: "two_point", label: "Two known readings" }], description: "Multiply and add uses a gain and an offset you know; two readings works them out from two raw values and what they should be." },
    gain: { type: "number", label: "Multiply by", default: 1, visibleWhen: { field: "mode", in: ["gain_offset"] }, description: "Every value is multiplied by this first, for example 3.3 / 1023 for a 10-bit reading of a 3.3 V sensor." },
    offset: { type: "number", label: "Then add", default: 0, visibleWhen: { field: "mode", in: ["gain_offset"] }, description: "Added after multiplying, for example -273.15 to turn kelvin into degrees Celsius." },
    rawLow: { type: "number", label: "First reading, as the board prints it", default: 0, visibleWhen: { field: "mode", in: ["two_point"] }, description: "The raw value the board gave when the sensor was at its first known state." },
    refLow: { type: "number", label: "First reading should be", default: 0, visibleWhen: { field: "mode", in: ["two_point"] }, description: "What that first state really was, in the units you want." },
    rawHigh: { type: "number", label: "Second reading, as the board prints it", default: 1023, visibleWhen: { field: "mode", in: ["two_point"] }, description: "The raw value the board gave at the second known state." },
    refHigh: { type: "number", label: "Second reading should be", default: 100, visibleWhen: { field: "mode", in: ["two_point"] }, description: "What the second state really was, in the units you want." },
  },
  validateParams: (p) => (text(p.mode, "gain_offset") === "two_point" && numberOr(p.rawLow, 0) === numberOr(p.rawHigh, 1023) ? "The two raw readings must be different." : null),
  process: (x, { p }) => {
    let gain: number;
    let offset: number;
    if (text(p.mode, "gain_offset") === "two_point") {
      const rawLow = numberOr(p.rawLow, 0);
      const rawHigh = numberOr(p.rawHigh, 1023);
      gain = (numberOr(p.refHigh, 100) - numberOr(p.refLow, 0)) / (rawHigh - rawLow);
      offset = numberOr(p.refLow, 0) - gain * rawLow;
    } else {
      gain = numberOr(p.gain, 1);
      offset = numberOr(p.offset, 0);
    }
    return { y: Float64Array.from(x, (v) => gain * v + offset) };
  },
  summary: (p) => (text(p.mode, "gain_offset") === "two_point" ? "Calibrated from two known readings" : `Calibrated (× ${numberOr(p.gain, 1)} + ${numberOr(p.offset, 0)})`),
});

const KIND_OPTIONS = [
  { value: "lowpass", label: "Low-pass: keep slow changes, remove fast ones" },
  { value: "highpass", label: "High-pass: keep fast changes, remove slow ones" },
  { value: "bandpass", label: "Band-pass: keep only a band of frequencies" },
  { value: "bandstop", label: "Band-stop: remove a band of frequencies" },
];

function cutoffs(p: Record<string, unknown>): number | [number, number] {
  const kind = text(p.kind, "lowpass");
  return kind === "bandpass" || kind === "bandstop" ? [numberOr(p.lowCutoffHz, 5), numberOr(p.highCutoffHz, 20)] : numberOr(p.cutoffHz, 10);
}

registerChannelStep({
  id: "signal-filter",
  name: "Filter (Butterworth)",
  description: "Keep or remove a range of frequencies with a Butterworth filter, the standard smooth-response design. Low-pass removes noise and hum, high-pass removes drift, band-pass keeps one band such as a heartbeat, band-stop removes one band.",
  defaultSuffix: "_filtered",
  params: {
    kind: { type: "select", label: "Type", enum: ["lowpass", "highpass", "bandpass", "bandstop"], default: "lowpass", options: KIND_OPTIONS, description: "Which frequencies the filter lets through. The plot in Signal Lab shows the response of the filter you choose." },
    cutoffHz: { type: "number", label: "Cutoff (Hz)", minimum: 0, default: 10, visibleWhen: { field: "kind", in: ["lowpass", "highpass"] }, description: "The frequency where the filter starts to cut, in Hz. It must be below half the sample rate." },
    lowCutoffHz: { type: "number", label: "Lower cutoff (Hz)", minimum: 0, default: 5, visibleWhen: { field: "kind", in: ["bandpass", "bandstop"] }, description: "The lower edge of the band, in Hz." },
    highCutoffHz: { type: "number", label: "Upper cutoff (Hz)", minimum: 0, default: 20, visibleWhen: { field: "kind", in: ["bandpass", "bandstop"] }, description: "The upper edge of the band, in Hz. It must be below half the sample rate." },
    order: { type: "number", label: "Order", minimum: 1, maximum: 8, default: 4, description: "How steeply the filter cuts. A higher order cuts faster but can ring more; 2 to 4 suits most sensors." },
    zeroPhase: { type: "boolean", label: "Zero phase (filter forward and back)", default: true, description: "Filters forwards and then backwards so nothing is delayed in time. Turn off to filter the way a live device would, which delays the signal slightly." },
  },
  validateParams: (p) => {
    const kind = text(p.kind, "lowpass");
    const order = numberOr(p.order, 4);
    if (!Number.isInteger(order) || order < 1 || order > 8) return "The order must be a whole number from 1 to 8.";
    if ((kind === "bandpass" || kind === "bandstop") && numberOr(p.lowCutoffHz, 5) >= numberOr(p.highCutoffHz, 20)) return "The lower cutoff must be below the upper cutoff.";
    return null;
  },
  checkRate: (p, fs) => butterworthProblem({ kind: text(p.kind, "lowpass") as FilterKind, order: numberOr(p.order, 4), cutoffHz: cutoffs(p), sampleRate: fs }),
  process: (x, { p, fs }) => applySections(butterworth({ kind: text(p.kind, "lowpass") as FilterKind, order: numberOr(p.order, 4), cutoffHz: cutoffs(p), sampleRate: fs }), x, flag(p.zeroPhase, true)),
  summary: (p) => {
    const kind = text(p.kind, "lowpass") as FilterKind;
    const where = kind === "bandpass" || kind === "bandstop" ? `${numberOr(p.lowCutoffHz, 5)}–${numberOr(p.highCutoffHz, 20)} Hz` : `${numberOr(p.cutoffHz, 10)} Hz`;
    return `${{ lowpass: "Low-pass", highpass: "High-pass", bandpass: "Band-pass", bandstop: "Band-stop" }[kind]} ${where}, order ${numberOr(p.order, 4)}${flag(p.zeroPhase, true) ? ", zero phase" : ", causal"}`;
  },
});

registerChannelStep({
  id: "signal-notch",
  name: "Remove mains hum (notch)",
  description: "Cut out one narrow frequency, usually the 50 Hz (or 60 Hz) hum that mains power adds to sensor wires, and leave everything around it.",
  defaultSuffix: "_notched",
  params: {
    frequencyHz: { type: "select", label: "Hum frequency", enum: [50, 60], default: 50, options: [{ value: 50, label: "50 Hz (Pakistan, Europe, most countries)" }, { value: 60, label: "60 Hz (North America, parts of Asia)" }], description: "The frequency of the electrical supply where the sensor is." },
    quality: { type: "number", label: "Sharpness (Q)", minimum: 1, maximum: 100, default: 30, advanced: true, description: "How narrow the cut is. A higher number removes only the hum; a lower one removes a wider band around it." },
    zeroPhase: { type: "boolean", label: "Zero phase (filter forward and back)", default: true, advanced: true, description: "Filters forwards and then backwards so nothing is delayed in time." },
  },
  checkRate: (p, fs) => (numberOr(p.frequencyHz, 50) >= fs / 2 ? `A ${numberOr(p.frequencyHz, 50)} Hz notch needs a sample rate above ${numberOr(p.frequencyHz, 50) * 2} Hz; this signal is sampled at ${fs.toFixed(1)} Hz.` : null),
  process: (x, { p, fs }) => applySections(notch(numberOr(p.frequencyHz, 50), numberOr(p.quality, 30), fs), x, flag(p.zeroPhase, true)),
  summary: (p) => `Notch at ${numberOr(p.frequencyHz, 50)} Hz`,
});

registerChannelStep({
  id: "signal-smooth",
  name: "Smooth",
  description: "Average out jitter: a moving average, a median (best against single bad readings) or a Savitzky–Golay filter (smooths without flattening peaks).",
  defaultSuffix: "_smooth",
  needsRate: false,
  params: {
    method: { type: "select", label: "Method", enum: ["moving_average", "median", "savgol"], default: "moving_average", options: [{ value: "moving_average", label: "Moving average" }, { value: "median", label: "Median (ignores single spikes)" }, { value: "savgol", label: "Savitzky–Golay (keeps peak shape)" }], description: "A moving average smooths evenly, a median removes isolated bad readings, Savitzky–Golay follows peaks more faithfully." },
    windowSamples: { type: "number", label: "Window (samples)", minimum: 3, maximum: 1001, default: 9, description: "How many neighbouring samples are used for each value. Median and Savitzky–Golay need an odd number." },
    polyorder: { type: "number", label: "Polynomial order", minimum: 0, maximum: 8, default: 2, visibleWhen: { field: "method", in: ["savgol"] }, description: "The degree of the curve fitted in each window. Higher keeps sharper peaks and smooths less." },
  },
  validateParams: (p) => {
    const method = text(p.method, "moving_average");
    const window = numberOr(p.windowSamples, 9);
    if (!Number.isInteger(window) || window < 3) return "The window must be a whole number of samples, 3 or more.";
    if (method === "median" && window % 2 === 0) return "The median window must be an odd number of samples.";
    if (method === "savgol") return savitzkyGolayProblem(window, numberOr(p.polyorder, 2));
    return null;
  },
  process: (x, { p }) => {
    const method = text(p.method, "moving_average");
    const window = numberOr(p.windowSamples, 9);
    if (method === "median") return { y: medianFilter(x, window) };
    if (method === "savgol") {
      if (x.length < window) return { skip: `only ${x.length} samples, fewer than the window of ${window}.` };
      return { y: savitzkyGolay(x, window, numberOr(p.polyorder, 2), "interp") };
    }
    return { y: movingAverage(x, window) };
  },
  summary: (p) => `${{ moving_average: "Moving average", median: "Median filter", savgol: "Savitzky–Golay" }[text(p.method, "moving_average")] ?? "Smoothed"} over ${numberOr(p.windowSamples, 9)} samples`,
});

registerChannelStep({
  id: "signal-despike",
  name: "Remove spikes (Hampel)",
  description: "Find readings far from their neighbours (a loose wire, a bad conversion) and replace them with the local median. Adds a true / false column that says which readings were replaced.",
  defaultSuffix: "_clean",
  needsRate: false,
  flagSuffix: "_spike",
  params: {
    windowSamples: { type: "number", label: "Window (samples)", minimum: 3, maximum: 501, default: 11, description: "How many samples around each reading are compared with it." },
    sigmas: { type: "number", label: "How far counts as a spike", minimum: 0.5, maximum: 20, default: 3, description: "A reading further than this many robust standard deviations from the local median is replaced. 3 is the usual choice." },
  },
  validateParams: (p) => (numberOr(p.windowSamples, 11) < 3 ? "The window must be 3 samples or more." : null),
  process: (x, { p }) => {
    const { y, flags } = hampel(x, numberOr(p.windowSamples, 11), numberOr(p.sigmas, 3));
    return { y, flags };
  },
  summary: (p) => `Hampel filter (window ${numberOr(p.windowSamples, 11)}, ${numberOr(p.sigmas, 3)} sigmas)`,
});

registerChannelStep({
  id: "signal-envelope",
  name: "Envelope",
  description: "The outline of an oscillating signal: how big the swings are over time. The Hilbert envelope follows each swing closely; the RMS envelope averages the energy over a window.",
  defaultSuffix: "_envelope",
  needsRate: false,
  params: {
    method: { type: "select", label: "Method", enum: ["hilbert", "rms"], default: "hilbert", options: [{ value: "hilbert", label: "Hilbert (follows each swing)" }, { value: "rms", label: "RMS over a window" }], description: "Hilbert uses the analytic signal and works best on a signal with a clear single oscillation; RMS works on anything." },
    windowSamples: { type: "number", label: "Window (samples)", minimum: 2, maximum: 5001, default: 25, visibleWhen: { field: "method", in: ["rms"] }, description: "How many samples the RMS is taken over. Use about one oscillation period or more." },
  },
  process: (x, { p }) => ({ y: text(p.method, "hilbert") === "rms" ? rmsEnvelope(x, numberOr(p.windowSamples, 25)) : hilbertEnvelope(x) }),
  summary: (p) => (text(p.method, "hilbert") === "rms" ? `RMS envelope over ${numberOr(p.windowSamples, 25)} samples` : "Hilbert envelope"),
});

registerChannelStep({
  id: "signal-peaks",
  name: "Find peaks",
  description: "Mark the peaks of a signal in a true / false column: heartbeats in an ECG, steps in an accelerometer trace, pulses in a flow sensor. Filter by height, spacing, prominence and width to ignore noise.",
  defaultSuffix: "_peak",
  flagSuffix: "_peak",
  flagsOnly: true,
  params: {
    minHeight: { type: "number", label: "Lowest height (empty = any)", description: "A peak must reach at least this value. Leave empty to accept any height." },
    minDistanceSeconds: { type: "number", label: "Least time between peaks (s)", minimum: 0, default: 0, description: "Peaks closer together than this are not both kept; the taller one wins. About half the shortest expected period works well." },
    minProminence: { type: "number", label: "Least prominence (empty = any)", description: "How far a peak must stand out from the surrounding signal. The best defence against noise: set it to a few times the noise level." },
    minWidthSeconds: { type: "number", label: "Least width (s)", minimum: 0, default: 0, advanced: true, description: "A peak must be at least this wide, measured halfway down from its top." },
  },
  process: (x, { p, fs }) => {
    const optional = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const distance = numberOr(p.minDistanceSeconds, 0) * fs;
    const width = numberOr(p.minWidthSeconds, 0) * fs;
    const found = findPeaks(x, { height: optional(p.minHeight), distance: distance > 1 ? distance : undefined, prominence: optional(p.minProminence), width: width > 0 ? width : undefined });
    const flags = new Uint8Array(x.length);
    for (const peak of found) flags[peak.index] = 1;
    return { flags };
  },
  summary: () => "Marked the peaks",
});
