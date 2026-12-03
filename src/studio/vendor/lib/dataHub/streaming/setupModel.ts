// The recorder's setup form as plain data: what the student chooses, the defaults, and how the choices become a recording. Kept
// apart from the screen so every rule (what is refused, what a label list means) is tested without a browser.

import type { StartOptions } from "./recorderService";
import { frameChannels, frameProblem, parseFields, parseHeader, type ChecksumKind, type FrameSpec } from "./binary";
import { bleProblem, type BleProfile, type BleSettings } from "./ble";
import { DEFAULT_SERIAL, type DeviceConfig } from "./device";
import { mqttProblem, type MqttOptions } from "./mqtt";
import type { FormatSpec } from "./parsers";
import { websocketProblem } from "./records";
import { SCENARIO_BY_ID, type SimulatorScenario } from "./simulator";
import { defaultSessionName } from "./recordingFrame";
import type { DeviceTimeUnit, TimebaseConfig } from "./timebase";

export type SourceKind = "serial" | "bluetooth" | "simulator" | "websocket" | "mqtt";

/** What says which board to read: one of these per board. */
export interface BoardFields {
  source: SourceKind;
  // USB serial
  baudRate: number;
  /** A port the browser already allows (its key), or "" to be asked. */
  knownPort: string;
  /** Which of several allowed boards with that key. */
  knownPortIndex: number;
  // simulated board
  scenario: SimulatorScenario;
  simulatorRateHz: number;
  simulatorClock: boolean;
  // WebSocket
  url: string;
  // Bluetooth
  bleProfile: BleProfile;
  bleName: string;
  bleService: string;
  bleNotify: string;
  bleWrite: string;
  /** A device chosen on this page (never saved: the browser forgets it with the page). */
  bleDeviceId: string;
  bleDeviceName: string;
  // MQTT
  mqttUrl: string;
  mqttTopic: string;
  mqttUsername: string;
  /** Never saved. */
  mqttPassword: string;
  mqttSendTopic: string;
}

export interface BoardSetup extends BoardFields {
  name: string;
}

export interface SetupState extends BoardFields {
  // USB serial, the same for every USB board
  dataBits: 7 | 8;
  stopBits: 1 | 2;
  parity: "none" | "even" | "odd";
  flowControl: "none" | "hardware";
  /** Ask the browser to list only common student boards. */
  boardsOnly: boolean;
  settleSeconds: number;
  sendOnConnect: string;
  // reading what arrives
  format: "auto" | "plotter" | "csv" | "jsonl" | "binary";
  delimiter: "," | "\t" | ";" | " ";
  columns: string;
  hasHeader: boolean;
  // binary frames
  frameHeader: string;
  frameFields: string;
  frameLittleEndian: boolean;
  frameChecksum: ChecksumKind;
  frameChecksumCovers: "fields" | "frame";
  // time
  time: "auto" | "device" | "rate" | "computer";
  deviceColumn: string;
  deviceUnit: DeviceTimeUnit;
  declaredRateHz: number;
  // saving
  datasetName: string;
  appendTo: string;
  session: string;
  labels: string;
  /** Write the recording out in pieces as it goes, so it is not limited by memory and the dataset can be read while it runs. */
  longRecording: boolean;
  /** With a long recording: make the dataset current every this many minutes. 0 leaves it to the Publish button and the end. */
  publishEveryMinutes: number;
  // several boards at once
  /** What the first board is called in the session names when there are others. */
  boardName: string;
  moreBoards: BoardSetup[];
}

export const MAX_LABELS = 9;
/** The most boards one recording reads. */
export const MAX_BOARDS = 4;

const boardDefaults = (): BoardFields => ({
  source: "serial",
  baudRate: DEFAULT_SERIAL.baudRate,
  knownPort: "",
  knownPortIndex: 0,
  scenario: "motion",
  simulatorRateHz: SCENARIO_BY_ID.motion.defaultRateHz,
  simulatorClock: true,
  url: "",
  bleProfile: "uart",
  bleName: "",
  bleService: "",
  bleNotify: "",
  bleWrite: "",
  bleDeviceId: "",
  bleDeviceName: "",
  mqttUrl: "",
  mqttTopic: "",
  mqttUsername: "",
  mqttPassword: "",
  mqttSendTopic: "",
});

/** Another board, starting as a copy of the kind the first is. */
export function newBoard(like: Pick<BoardFields, "source" | "baudRate">, number: number): BoardSetup {
  return { ...boardDefaults(), source: like.source, baudRate: like.baudRate, name: `board ${number}` };
}

export function defaultSetup(now: Date = new Date()): SetupState {
  return {
    ...boardDefaults(),
    dataBits: 8,
    stopBits: 1,
    parity: "none",
    flowControl: "none",
    boardsOnly: false,
    settleSeconds: 1,
    sendOnConnect: "",
    format: "auto",
    delimiter: ",",
    columns: "",
    hasHeader: false,
    frameHeader: "AA 55",
    frameFields: "",
    frameLittleEndian: true,
    frameChecksum: "none",
    frameChecksumCovers: "fields",
    time: "auto",
    deviceColumn: "ms",
    deviceUnit: "ms",
    declaredRateHz: 100,
    datasetName: "Sensor recording",
    appendTo: "",
    session: defaultSessionName(now),
    labels: "",
    longRecording: false,
    publishEveryMinutes: 10,
    boardName: "board 1",
    moreBoards: [],
  };
}

/** The label buttons from what was typed: split on commas, trimmed, no repeats, at most nine (keys 1–9). */
export function parseLabels(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[,\n]/)) {
    const label = part.trim().slice(0, 40);
    if (label && !seen.has(label)) {
      seen.add(label);
      out.push(label);
    }
  }
  return out.slice(0, MAX_LABELS);
}

export function parseChannelNames(text: string): string[] {
  return text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
}

export const bleSettingsOf = (board: BoardFields): BleSettings => ({ profile: board.bleProfile, namePrefix: board.bleName.trim() || undefined, serviceUuid: board.bleService.trim() || undefined, notifyUuid: board.bleNotify.trim() || undefined, writeUuid: board.bleWrite.trim() || undefined });

export const mqttOptionsOf = (board: BoardFields): MqttOptions => ({ url: board.mqttUrl.trim(), topic: board.mqttTopic.trim(), username: board.mqttUsername.trim() || undefined, password: board.mqttPassword || undefined, publishTopic: board.mqttSendTopic.trim() || undefined });

/** The frame the form describes, or why it cannot be used. */
export function frameOf(state: Pick<SetupState, "frameHeader" | "frameFields" | "frameLittleEndian" | "frameChecksum" | "frameChecksumCovers">): FrameSpec | { problem: string } {
  const header = parseHeader(state.frameHeader);
  if (!Array.isArray(header)) return header;
  const fields = parseFields(state.frameFields);
  if (!Array.isArray(fields)) return fields;
  return { header, fields, littleEndian: state.frameLittleEndian, checksum: state.frameChecksum, checksumCovers: state.frameChecksumCovers };
}

type DeviceResult = { ok: true; device: DeviceConfig } | { ok: false; problem: string };

/** One board's settings as a device to connect. `asked` is whether the browser may still show its own list for it (only the first board can: each list needs its own click). */
function buildDevice(board: BoardFields, state: SetupState, asked: boolean): DeviceResult {
  const refuse = (problem: string): DeviceResult => ({ ok: false, problem });
  if (board.source === "serial") {
    if (!(board.baudRate > 0 && board.baudRate <= 4_000_000)) return refuse("Choose a baud rate between 1 and 4,000,000. It must match Serial.begin(...) in the sketch.");
    if (!asked && !board.knownPort) return refuse("Choose the board first (Choose board…).");
    return {
      ok: true,
      device: {
        kind: "serial",
        settings: { baudRate: board.baudRate, dataBits: state.dataBits, stopBits: state.stopBits, parity: state.parity, flowControl: state.flowControl },
        pick: board.knownPort ? { mode: "known", key: board.knownPort, ...(board.knownPortIndex ? { index: board.knownPortIndex } : {}) } : { mode: "prompt", boardsOnly: state.boardsOnly },
      },
    };
  }
  if (board.source === "bluetooth") {
    const settings = bleSettingsOf(board);
    const problem = bleProblem(settings);
    if (problem) return refuse(problem);
    if (!asked && !board.bleDeviceId) return refuse("Choose the Bluetooth device first (Choose device…).");
    return { ok: true, device: { kind: "bluetooth", settings, ...(board.bleDeviceId ? { deviceId: board.bleDeviceId } : {}) } };
  }
  if (board.source === "mqtt") {
    const options = mqttOptionsOf(board);
    const problem = mqttProblem(options);
    return problem ? refuse(problem) : { ok: true, device: { kind: "mqtt", options, ...(state.format === "binary" ? { binary: true } : {}) } };
  }
  if (board.source === "simulator") {
    if (!(board.simulatorRateHz > 0 && board.simulatorRateHz <= 2000)) return refuse("The simulated board's rate must be from 1 to 2,000 samples per second.");
    if (state.format === "binary") return refuse("The simulated board prints text. Choose another format, or record from a real source.");
    return { ok: true, device: { kind: "simulator", config: { scenario: board.scenario, rateHz: board.simulatorRateHz, withClock: board.simulatorClock }, fragment: true } };
  }
  const problem = websocketProblem(board.url.trim());
  return problem ? refuse(problem) : { ok: true, device: { kind: "websocket", url: board.url.trim() } };
}

/** What would make two devices the same board, or null when they cannot be told apart in advance. */
function sameBoardKey(device: DeviceConfig): string | null {
  if (device.kind === "serial") return device.pick.mode === "known" ? `serial:${device.pick.key}:${device.pick.index ?? 0}` : null;
  if (device.kind === "bluetooth") return device.deviceId ? `bluetooth:${device.deviceId}` : null;
  if (device.kind === "mqtt") return `mqtt:${device.options.url}:${device.options.topic}`;
  if (device.kind === "websocket") return `websocket:${device.url}`;
  return null;
}

export type SetupResult = { ok: true; options: StartOptions } | { ok: false; problem: string };

export function buildStartOptions(state: SetupState): SetupResult {
  const first = buildDevice(state, state, true);
  if (!first.ok) return first;
  const device = first.device;

  const extra: NonNullable<StartOptions["extra"]> = [];
  if (state.moreBoards.length > 0) {
    if (state.moreBoards.length + 1 > MAX_BOARDS) return { ok: false, problem: `At most ${MAX_BOARDS} boards at once.` };
    const names = new Set([state.boardName.trim()]);
    if (!state.boardName.trim()) return { ok: false, problem: "Give each board a name." };
    const used = new Set([sameBoardKey(device)].filter((k): k is string => k !== null));
    for (const board of state.moreBoards) {
      const name = board.name.trim().slice(0, 40);
      if (!name) return { ok: false, problem: "Give each board a name." };
      if (names.has(name)) return { ok: false, problem: `Two boards are called "${name}".` };
      names.add(name);
      const built = buildDevice(board, state, false);
      if (!built.ok) return { ok: false, problem: `${name}: ${built.problem}` };
      const key = sameBoardKey(built.device);
      if (key && used.has(key)) return { ok: false, problem: `${name} is the same source as another board.` };
      if (key) used.add(key);
      extra.push({ name, device: built.device });
    }
  }

  let format: FormatSpec | "auto" = "auto";
  if (state.format === "plotter") format = { format: "plotter" };
  else if (state.format === "jsonl") format = { format: "jsonl" };
  else if (state.format === "csv") {
    const columns = parseChannelNames(state.columns);
    if (columns.length === 0) return { ok: false, problem: "Name the channels, in order and separated by commas (for example t, ax, ay, az), or let DLWAY work the format out." };
    format = { format: "csv", delimiter: state.delimiter, columns, hasHeader: state.hasHeader };
  } else if (state.format === "binary") {
    const frame = frameOf(state);
    if ("problem" in frame) return { ok: false, problem: frame.problem };
    // Only a broker or a WebSocket sends messages that can each hold whole frames; anything else is a stream.
    const streamed = [device, ...extra.map((b) => b.device)].some((d) => d.kind !== "mqtt" && d.kind !== "websocket");
    const problem = frameProblem(frame, streamed);
    if (problem) return { ok: false, problem };
    if (state.time === "device" && !frameChannels(frame).includes(state.deviceColumn.trim())) return { ok: false, problem: `The frame has no field called "${state.deviceColumn.trim()}" to take the time from.` };
    format = { format: "binary", frame };
  }

  let time: TimebaseConfig | "auto" = "auto";
  if (state.time === "device") {
    if (!state.deviceColumn.trim()) return { ok: false, problem: "Say which channel holds the board's clock." };
    time = { source: "device", deviceColumn: state.deviceColumn.trim(), deviceUnit: state.deviceUnit };
  } else if (state.time === "rate") {
    if (!(state.declaredRateHz > 0)) return { ok: false, problem: "Give the sample rate in Hz, above 0." };
    time = { source: "rate", declaredRateHz: state.declaredRateHz };
  } else if (state.time === "computer") time = { source: "computer" };

  const session = state.session.trim() || defaultSessionName();
  if (state.appendTo === "" && !state.datasetName.trim()) return { ok: false, problem: "Give the dataset a name." };
  if (state.longRecording && !(state.publishEveryMinutes >= 0 && state.publishEveryMinutes <= 720)) return { ok: false, problem: "Make the dataset current every 1 to 720 minutes, or 0 to do it only with the Publish button." };

  return {
    ok: true,
    options: {
      device,
      format,
      time,
      session,
      datasetName: state.datasetName.trim() || "Sensor recording",
      appendToDatasetId: state.appendTo || undefined,
      labels: parseLabels(state.labels),
      sendOnConnect: (state.source === "serial" || state.source === "bluetooth") && state.sendOnConnect.trim() ? state.sendOnConnect : undefined,
      settleSeconds: state.settleSeconds,
      long: state.longRecording ? { publishEveryMinutes: state.publishEveryMinutes > 0 ? state.publishEveryMinutes : null } : undefined,
      ...(extra.length > 0 ? { boardName: state.boardName.trim(), extra } : {}),
    },
  };
}

const STORAGE_KEY = "dlway:recorder-setup";

/** A board without the things that are chosen afresh, or must not be kept: a port, a device the browser forgets, a password. */
const forKeeping = <T extends BoardFields>(board: T): T => ({ ...board, knownPort: "", knownPortIndex: 0, bleDeviceId: "", bleDeviceName: "", mqttPassword: "" });

/** What the student chose last time, so a second recording starts where the first ended. Never holds a port or a password. */
export function loadSetup(): SetupState {
  const base = defaultSetup();
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw) as Partial<SetupState>;
    const moreBoards = Array.isArray(saved.moreBoards) ? saved.moreBoards.slice(0, MAX_BOARDS - 1).map((b, i) => forKeeping({ ...newBoard(base, i + 2), ...b })) : [];
    // The session name is always fresh, and adding to a dataset is chosen each time.
    return forKeeping({ ...base, ...saved, moreBoards, session: base.session, appendTo: "" });
  } catch {
    return base;
  }
}

export function saveSetup(state: SetupState): void {
  try {
    const { session: _session, appendTo: _appendTo, ...rest } = forKeeping(state);
    void _session; void _appendTo;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...rest, moreBoards: state.moreBoards.map(forKeeping) }));
  } catch {
    /* storage blocked: the next recording simply starts from the defaults */
  }
}
