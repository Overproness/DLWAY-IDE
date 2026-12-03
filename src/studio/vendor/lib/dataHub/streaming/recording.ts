// One recording from a board, in memory: the bytes in, the samples out. It splits the stream into lines, works out the line format,
// gives every sample a time, keeps one growing column of numbers per channel and answers the questions the live view asks (the
// last few seconds, the measured rate, how many lines could not be read). It touches no DOM and no storage, so it is tested with
// scripted byte streams; recorderService.ts joins it to a real port and to the project.

import { estimateRate } from "@/lib/signal/resample";
import { FrameDecoder, frameSize, hexBytes } from "./binary";
import { createLineParser, detectFormat, isFormatGuess, type FormatSpec, type LineParser } from "./parsers";
import { createTimebase, guessTimeColumn, guessTimeUnit, timebaseProblem, type Timebase, type TimebaseConfig } from "./timebase";

export interface RecordingConfig {
  /** The session name saved in the `session` column. */
  session: string;
  format: FormatSpec | "auto";
  time: TimebaseConfig | "auto";
  /** Lines to drop at the start: the first can be cut off where the port opened, and some boards print a banner. Default 1. */
  skipLines?: number;
  /** Seconds after the first byte in which every line is dropped (a board that resets when the port opens). Default 0. */
  skipSeconds?: number;
  /** The recording stops taking samples at this many. Default 1,000,000. */
  maxRows?: number;
}

export const DEFAULT_MAX_ROWS = 1_000_000;
const MAX_BAD_LINES_KEPT = 200;
const DETECT_AFTER_LINES = 5;
const GIVE_UP_AFTER_LINES = 40;
const BURST_SPREAD_MS = 100;

export type RecordingPhase = "detecting" | "recording" | "unreadable";

export interface BadLine {
  /** The sample number the line would have had. */
  afterRow: number;
  line: string;
  reason: string;
}

export interface RecordingStats {
  phase: RecordingPhase;
  rows: number;
  parseErrors: number;
  skipped: number;
  bytes: number;
  channels: string[];
  /** The last sample's time, in seconds. */
  elapsedSeconds: number;
  sampleRateHz: number | null;
  /** The spread of the sample intervals relative to the median: 0 is a perfect clock. */
  jitter: number | null;
  gaps: number;
  full: boolean;
}

/** A piece of the recording copied out for safekeeping in storage. */
export interface RecordingChunk {
  fromRow: number;
  toRow: number;
  t: Float64Array;
  received: Float64Array;
  labelIdx: Uint16Array;
  markerIdx: Uint16Array;
  columns: { name: string; data: Float64Array }[];
}

export interface RecordingMeta {
  session: string;
  format: FormatSpec | null;
  time: TimebaseConfig;
  labels: string[];
  markers: string[];
  channels: string[];
}

export interface RecordingColumns {
  rows: number;
  /** The number of the first row held, in the whole recording: 0 until the earliest rows have been released (a long recording written in pieces). */
  firstRow?: number;
  t: Float64Array;
  received: Float64Array;
  labelIdx: Uint16Array;
  markerIdx: Uint16Array;
  labels: string[];
  markers: string[];
  channels: { name: string; data: Float64Array }[];
}

const INITIAL_CAPACITY = 4096;

export class Recording {
  readonly session: string;
  private config: RecordingConfig;
  private parser: LineParser | null = null;
  private spec: FormatSpec | null = null;
  private timebase: Timebase | null = null;
  private timeConfig: TimebaseConfig | null = null;
  phase: RecordingPhase;
  /** Why the format could not be worked out, when `phase` is "unreadable". */
  failure: string | null = null;

  private capacity = INITIAL_CAPACITY;
  /** Rows held in the arrays below. The recording has `base + rows` in all: a long recording writes its earliest rows out and releases them. */
  private rows = 0;
  private base = 0;
  private t = new Float64Array(INITIAL_CAPACITY);
  private received = new Float64Array(INITIAL_CAPACITY);
  private labelIdx = new Uint16Array(INITIAL_CAPACITY);
  private markerIdx = new Uint16Array(INITIAL_CAPACITY);
  private columns = new Map<string, Float64Array>();
  private channelOrder: string[] = [];

  readonly labels: string[] = [""];
  readonly markers: string[] = [""];
  private currentLabel = 0;
  private pendingMarker = 0;

  private partial = "";
  private decoder = new TextDecoder();
  /** Set when the board sends binary frames. */
  private frames: FrameDecoder | null = null;
  private lastBytes: number[] = [];
  private held: { line: string; arrivalMs: number }[] = [];
  private lastChunkArrival: number | null = null;
  private firstByteAt: number | null = null;
  private skippedLines = 0;
  parseErrors = 0;
  badLines: BadLine[] = [];
  private bytes = 0;
  private stagedUpTo = 0;
  /** The last lines seen while the format was unknown, for the screen to show. */
  sampleLines: string[] = [];

  constructor(config: RecordingConfig) {
    this.config = config;
    this.session = config.session;
    if (config.format === "auto") this.phase = "detecting";
    else {
      this.phase = "recording";
      this.useFormat(config.format);
    }
    if (config.time !== "auto") this.useTime(config.time);
  }

  private useFormat(spec: FormatSpec): void {
    this.spec = spec;
    if (spec.format === "binary") {
      if (!spec.frame) throw new Error("Describe the binary frame.");
      this.frames = new FrameDecoder(spec.frame);
      for (const name of this.frames.channels) this.column(name);
      return;
    }
    this.parser = createLineParser(spec);
    if (spec.format === "csv" && spec.columns) for (const name of spec.columns) this.column(name);
  }

  private useTime(config: TimebaseConfig): void {
    const problem = timebaseProblem(config);
    if (problem) throw new Error(problem);
    this.timeConfig = config;
    this.timebase = createTimebase(config);
  }

  get timeSource(): TimebaseConfig | null {
    return this.timeConfig;
  }
  get format(): FormatSpec | null {
    return this.spec;
  }
  /** Samples in the whole recording, released ones included. */
  get rowCount(): number {
    return this.base + this.rows;
  }
  /** The number of the first sample still held in memory. */
  get firstHeldRow(): number {
    return this.base;
  }
  get full(): boolean {
    return this.base + this.rows >= (this.config.maxRows ?? DEFAULT_MAX_ROWS);
  }
  get channels(): readonly string[] {
    return this.channelOrder;
  }
  get currentLabelName(): string | null {
    return this.currentLabel === 0 ? null : this.labels[this.currentLabel];
  }

  private ensureCapacity(needed: number): void {
    if (needed <= this.capacity) return;
    let next = this.capacity;
    while (next < needed) next *= 2;
    const grow = <T extends Float64Array | Uint16Array>(array: T, fill?: number): T => {
      const bigger = new (array.constructor as new (n: number) => T)(next);
      bigger.set(array as never);
      if (fill !== undefined) (bigger as Float64Array).fill(fill, this.capacity);
      return bigger;
    };
    this.t = grow(this.t);
    this.received = grow(this.received);
    this.labelIdx = grow(this.labelIdx);
    this.markerIdx = grow(this.markerIdx);
    for (const [name, data] of this.columns) this.columns.set(name, grow(data, NaN));
    this.capacity = next;
  }

  private column(name: string): Float64Array {
    let data = this.columns.get(name);
    if (!data) {
      data = new Float64Array(this.capacity).fill(NaN);
      this.columns.set(name, data);
      this.channelOrder.push(name);
    }
    return data;
  }

  /** Bytes from the port, with the time they arrived (milliseconds since 1970). */
  push(bytes: Uint8Array, arrivalMs: number): void {
    this.bytes += bytes.byteLength;
    if (this.firstByteAt === null) this.firstByteAt = arrivalMs;
    if (this.frames) this.feedFrames(bytes, arrivalMs, false);
    else this.feedText(this.decoder.decode(bytes, { stream: true }), arrivalMs);
  }

  /**
   * A message of bytes from a source that sends messages (WebSocket, MQTT). Frames with a header are found wherever the messages are cut (a bridge may cut them anywhere); frames without one can only
   * be told apart by the message holding whole frames. Anything else is read as the stream of bytes it is.
   */
  pushPacket(bytes: Uint8Array, arrivalMs: number): void {
    if (!this.frames) return this.push(bytes, arrivalMs);
    this.bytes += bytes.byteLength;
    if (this.firstByteAt === null) this.firstByteAt = arrivalMs;
    this.feedFrames(bytes, arrivalMs, this.spec!.frame!.header.length === 0);
  }

  private feedFrames(bytes: Uint8Array, arrivalMs: number, wholeMessage: boolean): void {
    if (this.config.skipSeconds && this.firstByteAt !== null && arrivalMs - this.firstByteAt < this.config.skipSeconds * 1000) return;
    const decoded = this.frames!.push(bytes, wholeMessage);
    for (const byte of bytes.subarray(Math.max(0, bytes.length - 32))) this.lastBytes.push(byte);
    this.lastBytes = this.lastBytes.slice(-32);
    this.sampleLines = [hexBytes(this.lastBytes)];
    for (const bad of decoded.bad) {
      this.parseErrors++;
      if (this.badLines.length < MAX_BAD_LINES_KEPT) this.badLines.push({ afterRow: this.base + this.rows, line: bad.hex, reason: bad.reason });
    }
    const times = this.arrivalTimes(decoded.frames.length, arrivalMs);
    if (decoded.frames.length > 0) this.useClockFor(this.frames!.channels);
    for (let i = 0; i < decoded.frames.length && !this.full; i++) this.store(this.frames!.channels, decoded.frames[i], times[i], () => `frame ${this.base + this.rows + 1}`);
    // Plenty of bytes and not one frame: the description does not fit what the board sends.
    const enough = Math.max(2000, 20 * frameSize(this.spec!.frame!));
    this.failure = this.base + this.rows === 0 && this.bytes > enough ? "No frame has matched yet. Check the header bytes, the types of the fields, the byte order and the checksum." : null;
  }

  /** Text from a source that already delivers whole messages (a WebSocket), one line per message. */
  pushMessage(text: string, arrivalMs: number): void {
    this.bytes += text.length;
    if (this.firstByteAt === null) this.firstByteAt = arrivalMs;
    if (this.frames) {
      // Frames are bytes; a text message cannot hold them.
      this.parseErrors++;
      if (this.badLines.length < MAX_BAD_LINES_KEPT) this.badLines.push({ afterRow: this.base + this.rows, line: text.slice(0, 120), reason: "a text message arrived where binary frames were expected" });
      return;
    }
    this.feedText(text.endsWith("\n") ? text : text + "\n", arrivalMs);
  }

  /** The last, unfinished line when the connection ends. */
  finish(arrivalMs: number): void {
    // A frame cut off at the end is simply not there.
    if (this.frames) return;
    const rest = this.partial + this.decoder.decode();
    this.partial = "";
    if (rest.trim()) this.handleLines([rest], arrivalMs);
    if (this.phase === "detecting") this.tryDetect(true);
  }

  private feedText(text: string, arrivalMs: number): void {
    this.partial += text;
    const lines = this.partial.split(/\r\n|\n|\r/);
    this.partial = lines.pop() ?? "";
    if (this.partial.length > 1_000_000) {
      this.partial = "";
      this.parseErrors++;
    }
    if (lines.length > 0) this.handleLines(lines, arrivalMs);
  }

  /** The arrival time of each of `count` samples delivered together. */
  private arrivalTimes(count: number, arrivalMs: number): number[] {
    if (count === 0) return [];
    const previous = this.lastChunkArrival;
    this.lastChunkArrival = arrivalMs;
    // A burst delivered together was produced one after another: spread it over the time since the last delivery, so the
    // computer's clock does not stamp ten samples with one instant.
    const spread = previous !== null && count > 1 && arrivalMs - previous < BURST_SPREAD_MS && arrivalMs > previous;
    return Array.from({ length: count }, (_, i) => (spread ? previous! + ((i + 1) * (arrivalMs - previous!)) / count : arrivalMs));
  }

  private handleLines(lines: string[], arrivalMs: number): void {
    const times = this.arrivalTimes(lines.length, arrivalMs);
    for (let i = 0; i < lines.length; i++) this.handleLine(lines[i], times[i]);
  }

  /** With the time left to work out: a channel that looks like a clock is used, else the computer's. */
  private useClockFor(channels: readonly string[]): void {
    if (this.timebase || this.config.time !== "auto") return;
    const clock = guessTimeColumn(channels);
    this.useTime(clock ? { source: "device", deviceColumn: clock, deviceUnit: guessTimeUnit(clock) } : { source: "computer" });
  }

  private handleLine(line: string, arrivalMs: number): void {
    if (line.trim() === "") return;
    if (this.firstByteAt !== null && this.config.skipSeconds && arrivalMs - this.firstByteAt < this.config.skipSeconds * 1000) {
      this.skippedLines++;
      return;
    }
    if (this.skippedLines < (this.config.skipLines ?? 1)) {
      this.skippedLines++;
      return;
    }
    if (this.phase === "detecting") {
      this.held.push({ line, arrivalMs });
      this.sampleLines = this.held.slice(-8).map((h) => h.line);
      if (this.held.length >= DETECT_AFTER_LINES) this.tryDetect(false);
      return;
    }
    if (this.phase === "unreadable") return;
    this.record(line, arrivalMs);
  }

  private tryDetect(final: boolean): void {
    // Silence is not a format problem: nothing has been printed, so there is nothing to say about how it is written.
    if (this.held.length === 0) return;
    const guess = detectFormat(this.held.map((h) => h.line));
    if (!isFormatGuess(guess)) {
      this.failure = guess.failure;
      if (this.held.length >= GIVE_UP_AFTER_LINES || final) this.phase = "unreadable";
      return;
    }
    this.failure = null;
    this.useFormat(guess.spec);
    this.useClockFor(guess.channels);
    this.phase = "recording";
    const held = this.held;
    this.held = [];
    for (const h of held) this.record(h.line, h.arrivalMs);
  }

  private record(line: string, arrivalMs: number): void {
    if (this.full) return;
    const result = this.parser!(line);
    if (!result.ok) {
      if (result.skip) return;
      this.parseErrors++;
      if (this.badLines.length < MAX_BAD_LINES_KEPT) this.badLines.push({ afterRow: this.base + this.rows, line: line.slice(0, 120), reason: result.reason });
      return;
    }
    this.store(result.names, result.values, arrivalMs, () => line);
  }

  /** One sample: its time, its numbers, and the label and marker of the moment. */
  private store(names: readonly string[], values: readonly number[], arrivalMs: number, source: () => string): void {
    const tb = this.timebase ?? (this.timebase = createTimebase((this.timeConfig = { source: "computer" })));
    const cfg = tb.config;
    let deviceTime: number | undefined;
    if (cfg.source === "device") {
      const i = names.indexOf(cfg.deviceColumn!);
      deviceTime = i >= 0 ? values[i] : undefined;
    }
    let t = tb.assign({ seq: this.base + this.rows, arrivalMs, deviceTime });
    if (t === null) {
      // The line had no clock value: carry on from the last sample rather than inventing a time.
      this.parseErrors++;
      if (this.badLines.length < MAX_BAD_LINES_KEPT) this.badLines.push({ afterRow: this.base + this.rows, line: source().slice(0, 120), reason: `no value for the clock channel "${cfg.deviceColumn}"` });
      return;
    }
    if (Number.isNaN(t)) t = this.rows > 0 ? this.t[this.rows - 1] : 0;

    this.ensureCapacity(this.rows + 1);
    const r = this.rows;
    for (let i = 0; i < names.length; i++) this.column(names[i])[r] = values[i];
    this.t[r] = t;
    this.received[r] = arrivalMs;
    this.labelIdx[r] = this.currentLabel;
    this.markerIdx[r] = this.pendingMarker;
    this.pendingMarker = 0;
    this.rows++;
  }

  /** Every sample from now on carries this label; null clears it. */
  setLabel(name: string | null): void {
    if (name === null || name === "") {
      this.currentLabel = 0;
      return;
    }
    let i = this.labels.indexOf(name);
    if (i < 0) i = this.labels.push(name) - 1;
    this.currentLabel = i;
  }

  /** Marks the next sample ("door opened"). */
  mark(text: string): void {
    const clean = text.trim().slice(0, 80);
    if (!clean) return;
    let i = this.markers.indexOf(clean);
    if (i < 0) i = this.markers.push(clean) - 1;
    this.pendingMarker = i;
  }

  /** The last `count` samples of one channel and their times, as views into the recording (copy them to keep them). */
  tail(channel: string, count: number): { t: Float64Array; values: Float64Array } {
    const from = Math.max(0, this.rows - count);
    const data = this.columns.get(channel);
    return { t: this.t.subarray(from, this.rows), values: data ? data.subarray(from, this.rows) : new Float64Array(0) };
  }

  /** The labels over the last `count` samples, as indices into `labels`. */
  tailLabels(count: number): Uint16Array {
    return this.labelIdx.subarray(Math.max(0, this.rows - count), this.rows);
  }

  stats(): RecordingStats {
    const recent = this.t.subarray(Math.max(0, this.rows - 600), this.rows);
    const rate = recent.length >= 3 ? estimateRate(recent) : null;
    return {
      phase: this.phase,
      rows: this.base + this.rows,
      parseErrors: this.parseErrors,
      skipped: this.skippedLines,
      bytes: this.bytes,
      channels: [...this.channelOrder],
      elapsedSeconds: this.rows > 0 ? this.t[this.rows - 1] : 0,
      sampleRateHz: rate ? rate.sampleRateHz : null,
      jitter: rate ? rate.jitter : null,
      gaps: rate ? rate.gaps : 0,
      full: this.full,
    };
  }

  /** Everything recorded so far, as views (do not keep them across further pushes). */
  snapshot(): RecordingColumns {
    return {
      rows: this.rows,
      firstRow: this.base,
      t: this.t.subarray(0, this.rows),
      received: this.received.subarray(0, this.rows),
      labelIdx: this.labelIdx.subarray(0, this.rows),
      markerIdx: this.markerIdx.subarray(0, this.rows),
      labels: [...this.labels],
      markers: [...this.markers],
      channels: this.channelOrder.map((name) => ({ name, data: this.columns.get(name)!.subarray(0, this.rows) })),
    };
  }

  meta(): RecordingMeta {
    return { session: this.session, format: this.spec, time: this.timeConfig ?? { source: "computer" }, labels: [...this.labels], markers: [...this.markers], channels: [...this.channelOrder] };
  }

  /** Samples taken since the last chunk was taken, copied so storage can keep them. Null when there are none. */
  takeChunk(): RecordingChunk | null {
    const total = this.base + this.rows;
    if (total <= this.stagedUpTo) return null;
    const from = this.stagedUpTo;
    const to = total;
    this.stagedUpTo = to;
    // The arrays start at row `base`.
    const a = from - this.base;
    const b = to - this.base;
    return {
      fromRow: from,
      toRow: to,
      t: this.t.slice(a, b),
      received: this.received.slice(a, b),
      labelIdx: this.labelIdx.slice(a, b),
      markerIdx: this.markerIdx.slice(a, b),
      columns: this.channelOrder.map((name) => ({ name, data: this.columns.get(name)!.slice(a, b) })),
    };
  }

  /**
   * Lets go of the earliest samples, up to (not including) row `upTo` of the whole recording, keeping at least the last `keep` and never fewer than one. Rows not yet taken as a chunk
   * for safekeeping are kept unless `force` says there is no safekeeping to wait for. Returns how many were released.
   */
  release(upTo: number, options: { keep?: number; force?: boolean } = {}): number {
    const keep = Math.max(1, options.keep ?? 1);
    const limit = Math.min(upTo, options.force ? upTo : this.stagedUpTo, this.base + this.rows - keep);
    const drop = limit - this.base;
    if (drop <= 0) return 0;
    const left = this.rows - drop;
    this.t.copyWithin(0, drop, this.rows);
    this.received.copyWithin(0, drop, this.rows);
    this.labelIdx.copyWithin(0, drop, this.rows);
    this.markerIdx.copyWithin(0, drop, this.rows);
    for (const data of this.columns.values()) data.copyWithin(0, drop, this.rows);
    this.rows = left;
    this.base += drop;
    if (this.stagedUpTo < this.base) this.stagedUpTo = this.base;
    return drop;
  }

  /** Puts chunks taken earlier back, in order, as a recording that is already finished. */
  static restore(meta: RecordingMeta, chunks: readonly RecordingChunk[], options: { firstRow?: number } = {}): Recording {
    const recording = new Recording({ session: meta.session, format: meta.format ?? "auto", time: meta.time, maxRows: Number.MAX_SAFE_INTEGER });
    recording.phase = "recording";
    recording.labels.splice(0, recording.labels.length, ...meta.labels);
    recording.markers.splice(0, recording.markers.length, ...meta.markers);
    for (const name of meta.channels) recording.column(name);
    const ordered = [...chunks].sort((a, b) => a.fromRow - b.fromRow);
    // Chunks for rows that were already written out (and let go) are gone from safekeeping: what is left starts where it starts.
    recording.base = options.firstRow ?? ordered[0]?.fromRow ?? 0;
    for (const chunk of ordered) {
      if (chunk.fromRow !== recording.base + recording.rows) continue; // a gap or a repeat: stop at the first discontinuity
      const n = chunk.toRow - chunk.fromRow;
      recording.ensureCapacity(recording.rows + n);
      const at = recording.rows;
      recording.t.set(chunk.t, at);
      recording.received.set(chunk.received, at);
      recording.labelIdx.set(chunk.labelIdx, at);
      recording.markerIdx.set(chunk.markerIdx, at);
      for (const c of chunk.columns) recording.column(c.name).set(c.data, at);
      recording.rows += n;
    }
    recording.stagedUpTo = recording.base + recording.rows;
    return recording;
  }
}
