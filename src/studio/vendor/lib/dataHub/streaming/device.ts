// Talking to a board. One connection type for the ways a student's data arrives:
//   serial     USB (Web Serial), read and write, with the port options a sketch might need
//   bluetooth  Bluetooth Low Energy (ble.ts)
//   mqtt       a topic on an MQTT broker, over WebSocket (mqtt.ts)
//   websocket  a wss:// feed, or a bridge on ws://localhost
//   simulator  a board that needs no hardware (simulator.ts)
// Opening a port needs the person's click (the browser asks which port); remembered ports can be reopened without a prompt,
// which is what lets a pipeline record unattended. Plain-language errors are made here, because the same few things go wrong
// for everyone: the port is busy, the board was unplugged, nothing was chosen.

import { connectBle, type BleSettings } from "./ble";
import { connectMqtt, type MqttOptions } from "./mqtt";
import { websocketProblem } from "./records";
import { createSimulator, SCENARIO_BY_ID, type Simulator, type SimulatorConfig } from "./simulator";

// Web Serial is not in TypeScript's DOM declarations.
interface SerialPortLike {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open(options: SerialOpenOptions): Promise<void>;
  close(): Promise<void>;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
  setSignals?(signals: { dataTerminalReady?: boolean; requestToSend?: boolean; break?: boolean }): Promise<void>;
  forget?(): Promise<void>;
}
interface SerialOpenOptions {
  baudRate: number;
  dataBits?: number;
  stopBits?: number;
  parity?: "none" | "even" | "odd";
  bufferSize?: number;
  flowControl?: "none" | "hardware";
}
interface SerialLike {
  requestPort(options?: { filters?: { usbVendorId: number; usbProductId?: number }[] }): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
  addEventListener(type: "disconnect", listener: (event: Event) => void): void;
  removeEventListener(type: "disconnect", listener: (event: Event) => void): void;
}

function serialApi(): SerialLike | undefined {
  return typeof navigator === "undefined" ? undefined : (navigator as Navigator & { serial?: SerialLike }).serial;
}

/** Why USB serial cannot be used here, or null when it can. */
export function serialSupport(): string | null {
  if (typeof window === "undefined") return "USB serial needs a browser.";
  if (!window.isSecureContext) return "USB serial needs a secure page (https or localhost).";
  if (!serialApi()) return "This browser cannot talk to USB serial devices. Use Chrome or Edge, or Firefox 151 or newer, on a computer.";
  return null;
}

export interface SerialSettings {
  baudRate: number;
  dataBits: 7 | 8;
  stopBits: 1 | 2;
  parity: "none" | "even" | "odd";
  flowControl: "none" | "hardware";
}

export const DEFAULT_SERIAL: SerialSettings = { baudRate: 115200, dataBits: 8, stopBits: 1, parity: "none", flowControl: "none" };
export const BAUD_RATES: readonly number[] = [300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 74880, 115200, 230400, 250000, 460800, 500000, 921600, 1000000, 2000000];

/** A few of the USB-to-serial chips and boards students use, by vendor and product id. */
const BOARD_NAMES: { vendor: number; product?: number; name: string }[] = [
  { vendor: 0x2341, product: 0x0043, name: "Arduino Uno" },
  { vendor: 0x2341, product: 0x0001, name: "Arduino Uno" },
  { vendor: 0x2341, product: 0x0042, name: "Arduino Mega 2560" },
  { vendor: 0x2341, product: 0x0010, name: "Arduino Mega 2560" },
  { vendor: 0x2341, product: 0x8036, name: "Arduino Leonardo" },
  { vendor: 0x2341, product: 0x0058, name: "Arduino Nano Every" },
  { vendor: 0x2341, name: "Arduino" },
  { vendor: 0x1a86, product: 0x7523, name: "CH340 board (Arduino Nano or ESP clone)" },
  { vendor: 0x1a86, product: 0x55d4, name: "CH9102 board (ESP32)" },
  { vendor: 0x1a86, name: "CH34x USB-serial adapter" },
  { vendor: 0x10c4, product: 0xea60, name: "CP2102 board (ESP32 / ESP8266)" },
  { vendor: 0x10c4, name: "Silicon Labs USB-serial adapter" },
  { vendor: 0x0403, product: 0x6001, name: "FTDI FT232 adapter" },
  { vendor: 0x0403, name: "FTDI USB-serial adapter" },
  { vendor: 0x303a, name: "Espressif ESP32 (USB)" },
  { vendor: 0x2e8a, name: "Raspberry Pi Pico" },
  { vendor: 0x0d28, product: 0x0204, name: "micro:bit" },
  { vendor: 0x239a, name: "Adafruit board" },
  { vendor: 0x16c0, name: "Teensy" },
  { vendor: 0x1b4f, name: "SparkFun board" },
  { vendor: 0x2886, name: "Seeed board" },
  { vendor: 0x0483, name: "STM32 board" },
];

export function boardName(vendorId?: number, productId?: number): string {
  if (vendorId === undefined) return "Serial device";
  const exact = BOARD_NAMES.find((b) => b.vendor === vendorId && b.product === productId);
  const loose = BOARD_NAMES.find((b) => b.vendor === vendorId && b.product === undefined);
  return (exact ?? loose)?.name ?? "USB serial device";
}

export const hex4 = (n: number): string => n.toString(16).toUpperCase().padStart(4, "0");

export interface KnownPort {
  /** "1A86:7523", the key a saved recording setup or a pipeline uses to find the port again. */
  key: string;
  /** Which one of several allowed boards with the same key this is (0 for the first). */
  index: number;
  vendorId?: number;
  productId?: number;
  name: string;
}

function keyOf(info: { usbVendorId?: number; usbProductId?: number }): string {
  return info.usbVendorId === undefined ? "serial" : `${hex4(info.usbVendorId)}:${hex4(info.usbProductId ?? 0)}`;
}

/** Ports this browser was already allowed to open, so a board can be reconnected without the browser's prompt. */
export async function listKnownPorts(): Promise<KnownPort[]> {
  const api = serialApi();
  if (!api) return [];
  const ports = await api.getPorts().catch(() => []);
  const seen = new Map<string, number>();
  return ports.map((port) => {
    const info = port.getInfo();
    const key = keyOf(info);
    const index = seen.get(key) ?? 0;
    seen.set(key, index + 1);
    return { key, index, vendorId: info.usbVendorId, productId: info.usbProductId, name: boardName(info.usbVendorId, info.usbProductId) };
  });
}

/** Asks the browser which board to allow, without opening it, and says which one was chosen. The click that calls this is what shows the prompt. */
export async function chooseSerialPort(boardsOnly = false): Promise<KnownPort | null> {
  const unsupported = serialSupport();
  if (unsupported) throw new Error(unsupported);
  try {
    const port = await serialApi()!.requestPort(boardsOnly ? { filters: COMMON_VENDORS.map((usbVendorId) => ({ usbVendorId })) } : undefined);
    const info = port.getInfo();
    const key = keyOf(info);
    const same = (await serialApi()!.getPorts()).filter((p) => keyOf(p.getInfo()) === key);
    return { key, index: Math.max(0, same.indexOf(port)), vendorId: info.usbVendorId, productId: info.usbProductId, name: boardName(info.usbVendorId, info.usbProductId) };
  } catch (error) {
    const message = describeDeviceError(error);
    if (message === "No port was chosen.") return null;
    throw new Error(message);
  }
}

/** Takes a board off the list of ports this site may open (the browser asks again next time). */
export async function forgetKnownPort(key: string): Promise<boolean> {
  const api = serialApi();
  if (!api) return false;
  for (const port of await api.getPorts().catch(() => [])) {
    if (keyOf(port.getInfo()) === key && port.forget) {
      await port.forget();
      return true;
    }
  }
  return false;
}

/** A plain sentence for what went wrong with a device. */
export function describeDeviceError(error: unknown): string {
  const name = error instanceof DOMException || (error && typeof error === "object" && "name" in error) ? String((error as { name: unknown }).name) : "";
  const message = error instanceof Error ? error.message : String(error);
  if (name === "NotFoundError" || /no port selected/i.test(message)) return "No port was chosen.";
  if (name === "SecurityError" || /permission|not allowed|blocked/i.test(message)) return "The browser did not allow access to the port. Allow USB access for this site and try again.";
  if (name === "InvalidStateError" || /already open/i.test(message)) return "This port is already open here. Stop the other recording first.";
  if (/failed to open serial port|access denied|resource busy|in use/i.test(message) || name === "NetworkError") {
    return /lost|disconnect|unplug/i.test(message)
      ? "The board was unplugged. The samples recorded so far are kept."
      : "Could not open the port. Close the Arduino IDE's Serial Monitor or any other program using it, then try again.";
  }
  if (/device has been lost|disconnected|unplug/i.test(message)) return "The board was unplugged. The samples recorded so far are kept.";
  return message || "The device stopped sending.";
}

export type DeviceConfig =
  | { kind: "serial"; /** Read the port in a worker when the browser can (the default); false reads it on the page. */ worker?: boolean; settings: SerialSettings; pick: { mode: "prompt"; boardsOnly?: boolean } | { mode: "known"; key: string; /** Which of several boards with the same key. */ index?: number }; /** Seconds to wait after opening for a board that resets, before any line is trusted. */ settleSeconds?: number }
  | { kind: "websocket"; url: string }
  | { kind: "bluetooth"; settings: BleSettings; /** A device already chosen on this page; without it the browser's list is shown. */ deviceId?: string }
  | { kind: "mqtt"; options: MqttOptions; /** Each message holds binary frames rather than a line of text. */ binary?: boolean }
  | { kind: "simulator"; config: SimulatorConfig; /** Cut the stream at arbitrary bytes, as a real port does. */ fragment?: boolean };

export interface DeviceInfo {
  kind: DeviceConfig["kind"];
  label: string;
  /** The port is read in a worker, off the page's thread. */
  worker?: boolean;
  key?: string;
  vendorId?: number;
  productId?: number;
}

export type DeviceEnd = { reason: "closed" } | { reason: "disconnected"; message: string } | { reason: "error"; message: string };

export interface DeviceCallbacks {
  onBytes(bytes: Uint8Array, arrivalMs: number): void;
  /** A whole message (WebSocket, MQTT): one line of text. */
  onMessage(text: string, arrivalMs: number): void;
  /** A whole message of bytes (binary frames over MQTT or WebSocket). Without it, such messages are given to `onBytes`. */
  onPacket?(bytes: Uint8Array, arrivalMs: number): void;
}

export interface DeviceConnection {
  readonly info: DeviceInfo;
  readonly canWrite: boolean;
  /** Reads until the device stops or `close` is called. Resolves with why it ended; never throws. */
  read(callbacks: DeviceCallbacks): Promise<DeviceEnd>;
  write(data: string | Uint8Array): Promise<void>;
  setSignals(signals: { dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>;
  /** What the simulated board is doing right now, for a hint beside the label buttons. */
  hint(): string | null;
  close(): Promise<void>;
}

/** Boards sold for students: asking the browser to show only these makes the prompt's list short. */
const COMMON_VENDORS = [0x2341, 0x1a86, 0x10c4, 0x0403, 0x303a, 0x2e8a, 0x0d28, 0x239a, 0x16c0, 0x1b4f, 0x2886, 0x0483];

/** What the page needs of a Worker: the serial worker (public/serial-worker.js) is spoken to in plain messages. */
export interface SerialWorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((event: { data: any }) => void) | null; // eslint-disable-line @typescript-eslint/no-explicit-any -- the worker's own messages, checked by `type`
  onerror: ((event: unknown) => void) | null;
}

let serialWorkerFactory: (() => SerialWorkerLike) | null | undefined;

/** For tests: how the serial worker is made. `null` means there is none, so the page reads the port. */
export function setSerialWorkerFactoryForTests(factory: (() => SerialWorkerLike) | null | undefined): void {
  serialWorkerFactory = factory;
}

function makeSerialWorker(): SerialWorkerLike | null {
  if (serialWorkerFactory !== undefined) return serialWorkerFactory ? serialWorkerFactory() : null;
  return typeof Worker === "undefined" ? null : (new Worker("/serial-worker.js") as unknown as SerialWorkerLike);
}

/** The port cannot be read in a worker here; nothing was opened, and the page reads it. */
class WorkerUnavailable extends Error {}

const sameBoard = (a: { usbVendorId?: number; usbProductId?: number }, b: { usbVendorId?: number; usbProductId?: number }) => a.usbVendorId === b.usbVendorId && a.usbProductId === b.usbProductId;

/**
 * Opens the port in a worker and reads it there. A SerialPort cannot be handed to a worker, so the worker is told which of the ports this site is allowed to open to take: the board's USB ids and,
 * for several boards with the same ids, which one of them (their place among the allowed ports). Throws WorkerUnavailable, with nothing opened, when it cannot.
 */
async function connectSerialViaWorker(api: SerialLike, port: SerialPortLike, raw: { usbVendorId?: number; usbProductId?: number }, s: SerialSettings, info: DeviceInfo): Promise<DeviceConnection> {
  const worker = makeSerialWorker();
  if (!worker) throw new WorkerUnavailable("This browser cannot start a worker here.");
  let failed: Error | null = null;
  const giveUp = (error: Error): never => {
    worker.terminate();
    throw error;
  };
  const same = (await api.getPorts()).filter((p) => sameBoard(p.getInfo(), raw));
  const at = same.indexOf(port);
  if (at < 0 && same.length > 1) return giveUp(new WorkerUnavailable("Which of several identical boards this is cannot be told."));
  const settings = { baudRate: s.baudRate, dataBits: s.dataBits, stopBits: s.stopBits, parity: s.parity, flowControl: s.flowControl, bufferSize: 65536 };
  const reply = await new Promise<{ type: string; reason?: string; name?: string; message?: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new WorkerUnavailable("The worker did not answer.")), 8000);
    worker.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data);
    };
    worker.onerror = () => {
      clearTimeout(timer);
      reject(new WorkerUnavailable("The worker could not start."));
    };
    worker.postMessage({ type: "open", vendorId: raw.usbVendorId, productId: raw.usbProductId, index: Math.max(0, at), settings });
  }).catch((error) => giveUp(error instanceof Error ? error : new WorkerUnavailable(String(error))));
  if (reply.type === "open-error") {
    const error = new Error(reply.message || "Failed to open serial port.");
    error.name = reply.name || "Error";
    return giveUp(error);
  }
  if (reply.type !== "opened") return giveUp(new WorkerUnavailable(reply.reason || "The worker could not open the port."));

  // From here the worker owns the port. What it sends before the page starts reading is kept, in order.
  let onBytes: ((bytes: Uint8Array, arrivalMs: number) => void) | null = null;
  const early: { bytes: Uint8Array; at: number }[] = [];
  let ended: DeviceEnd | null = null;
  let waitingForEnd: ((end: DeviceEnd) => void) | null = null;
  let closed: (() => void) | null = null;
  let calls = 0;
  const pending = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
  const finish = (end: DeviceEnd) => {
    ended ??= end;
    waitingForEnd?.(ended);
  };
  worker.onmessage = (event) => {
    const m = event.data;
    if (m.type === "bytes") {
      const bytes = new Uint8Array(m.buffer);
      if (onBytes) onBytes(bytes, m.at);
      else early.push({ bytes, at: m.at });
    } else if (m.type === "end") finish(m.reason === "closed" ? { reason: "closed" } : { reason: "disconnected", message: m.message || "The port closed." });
    else if (m.type === "done") {
      const call = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) call?.reject(new Error(m.error));
      else call?.resolve();
    } else if (m.type === "closed") closed?.();
  };
  worker.onerror = () => {
    failed = new Error("The reader of the port stopped unexpectedly.");
    finish({ reason: "disconnected", message: "The reader of the port stopped unexpectedly. The samples recorded so far are kept." });
  };
  const call = (message: Record<string, unknown>): Promise<void> =>
    new Promise((resolve, reject) => {
      if (failed) return reject(failed);
      const id = ++calls;
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...message, id });
    });

  return {
    info: { ...info, worker: true },
    canWrite: true,
    hint: () => null,
    read(callbacks) {
      onBytes = callbacks.onBytes;
      for (const chunk of early.splice(0)) callbacks.onBytes(chunk.bytes, chunk.at);
      return ended ? Promise.resolve(ended) : new Promise<DeviceEnd>((resolve) => void (waitingForEnd = resolve));
    },
    write: (data) => call({ type: "write", data }),
    setSignals: (signals) => call({ type: "signals", signals }),
    async close() {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2000);
        closed = () => {
          clearTimeout(timer);
          resolve();
        };
        worker.postMessage({ type: "close" });
      });
      finish({ reason: "closed" });
      worker.terminate();
    },
  };
}

async function connectSerial(config: Extract<DeviceConfig, { kind: "serial" }>): Promise<DeviceConnection> {
  const unsupported = serialSupport();
  if (unsupported) throw new Error(unsupported);
  const api = serialApi()!;
  let port: SerialPortLike;
  if (config.pick.mode === "known") {
    const key = config.pick.key;
    const match = (await api.getPorts()).filter((p) => keyOf(p.getInfo()) === key)[config.pick.index ?? 0];
    if (!match) throw new Error(`The board (USB ${key}) is not plugged in or was never allowed here. Plug it in, or choose the port again.`);
    port = match;
  } else {
    // Called straight from the person's click: the browser needs that to show its prompt.
    port = await api.requestPort(config.pick.boardsOnly ? { filters: COMMON_VENDORS.map((usbVendorId) => ({ usbVendorId })) } : undefined);
  }
  const s = config.settings;
  const raw = port.getInfo();
  const info: DeviceInfo = { kind: "serial", key: keyOf(raw), vendorId: raw.usbVendorId, productId: raw.usbProductId, label: `${boardName(raw.usbVendorId, raw.usbProductId)}${raw.usbVendorId !== undefined ? ` (USB ${keyOf(raw)})` : ""} at ${s.baudRate} baud` };

  // Reading the port in a worker keeps the page's busy moments from delaying the bytes the port has buffered. Anything that stops that BEFORE the port is opened (no serial API in a worker,
  // a port the worker cannot find, no worker at all) leaves the page to read it, as it always could; a port that will not open is an error either way.
  if (config.worker !== false) {
    try {
      return await connectSerialViaWorker(api, port, raw, s, info);
    } catch (error) {
      if (!(error instanceof WorkerUnavailable)) throw error;
    }
  }
  await port.open({ baudRate: s.baudRate, dataBits: s.dataBits, stopBits: s.stopBits, parity: s.parity, flowControl: s.flowControl, bufferSize: 65536 });

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let closing = false;
  let unplugged = false;
  const onDisconnect = (event: Event) => {
    const target: unknown = (event as { target?: unknown }).target;
    if (target === (port as unknown) || target === undefined || target === null) {
      unplugged = true;
      void reader?.cancel().catch(() => {});
    }
  };
  api.addEventListener("disconnect", onDisconnect);

  return {
    info,
    canWrite: true,
    hint: () => null,
    async read(callbacks) {
      try {
        while (port.readable && !closing && !unplugged) {
          reader = port.readable.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.byteLength) callbacks.onBytes(value, Date.now());
            }
          } catch (error) {
            // Framing and overrun errors leave the port readable: carry on with a fresh reader. Anything else ends the recording.
            const name = error instanceof Error ? error.name : "";
            const recoverable = ["BreakError", "FramingError", "ParityError", "BufferOverrunError"].includes(name);
            if (!recoverable) {
              if (closing) return { reason: "closed" };
              return { reason: "disconnected", message: describeDeviceError(error) };
            }
          } finally {
            reader.releaseLock();
            reader = null;
          }
        }
        if (closing) return { reason: "closed" };
        return unplugged ? { reason: "disconnected", message: "The board was unplugged. The samples recorded so far are kept." } : { reason: "disconnected", message: "The port closed." };
      } finally {
        api.removeEventListener("disconnect", onDisconnect);
      }
    },
    async write(data) {
      if (!port.writable) throw new Error("This port cannot be written to right now.");
      const writer = port.writable.getWriter();
      try {
        await writer.write(typeof data === "string" ? new TextEncoder().encode(data) : data);
      } finally {
        writer.releaseLock();
      }
    },
    async setSignals(signals) {
      if (!port.setSignals) throw new Error("This browser cannot set the DTR and RTS lines.");
      await port.setSignals(signals);
    },
    async close() {
      closing = true;
      await reader?.cancel().catch(() => {});
      // The read loop releases its lock when it ends; closing must wait for that.
      for (let i = 0; i < 50 && reader; i++) await new Promise((r) => setTimeout(r, 10));
      await port.close().catch(() => {});
      api.removeEventListener("disconnect", onDisconnect);
    },
  };
}

async function connectWebSocket(config: Extract<DeviceConfig, { kind: "websocket" }>): Promise<DeviceConnection> {
  const problem = websocketProblem(config.url);
  if (problem) throw new Error(problem);
  const socket = new WebSocket(config.url);
  socket.binaryType = "arraybuffer";
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The WebSocket did not connect within 15 seconds. Check the address and that the server allows this site.")), 15_000);
    socket.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error("The WebSocket connection failed. Check the address, network access and that the server allows this site."));
    };
  });
  const host = new URL(config.url).host;
  let end: ((value: DeviceEnd) => void) | null = null;
  let closing = false;
  return {
    info: { kind: "websocket", label: `WebSocket ${host}` },
    canWrite: true,
    hint: () => null,
    read(callbacks) {
      return new Promise<DeviceEnd>((resolve) => {
        end = resolve;
        socket.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
          const at = Date.now();
          if (typeof event.data === "string") callbacks.onMessage(event.data, at);
          else (callbacks.onPacket ?? callbacks.onBytes)(new Uint8Array(event.data), at);
        };
        socket.onerror = () => resolve({ reason: "error", message: "The WebSocket connection failed." });
        socket.onclose = (event) => resolve(closing ? { reason: "closed" } : { reason: "disconnected", message: `The WebSocket closed (code ${event.code}). The samples recorded so far are kept.` });
      });
    },
    async write(data) {
      socket.send(typeof data === "string" ? data : (data.buffer as ArrayBuffer).slice(data.byteOffset, data.byteOffset + data.byteLength));
    },
    async setSignals() {
      throw new Error("A WebSocket has no DTR or RTS lines.");
    },
    async close() {
      closing = true;
      socket.close();
      end?.({ reason: "closed" });
    },
  };
}

export interface SimulatorClock {
  now(): number;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

const REAL_CLOCK: SimulatorClock = {
  now: () => Date.now(),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

/** The simulated board as a connection. The clock is a parameter so tests can run it faster than real time. */
export function connectSimulator(config: Extract<DeviceConfig, { kind: "simulator" }>, clock: SimulatorClock = REAL_CLOCK): DeviceConnection {
  const sim: Simulator = createSimulator(config.config);
  const info = SCENARIO_BY_ID[config.config.scenario];
  const started = clock.now();
  let emitted = 0;
  let handle: unknown = null;
  let finish: ((value: DeviceEnd) => void) | null = null;
  let carry = "";
  let toggle = 0;

  const tick = (callbacks: DeviceCallbacks) => {
    const due = Math.floor(((clock.now() - started) / 1000) * config.config.rateHz);
    const count = Math.min(due - emitted, Math.ceil(config.config.rateHz));
    if (count <= 0) return;
    let text = carry;
    for (let i = 0; i < count; i++) text += sim.line(emitted + i) + "\n";
    emitted += count;
    carry = "";
    if (config.fragment && text.length > 12) {
      // Hold back the end of the text, as a port that delivers in pieces does; the next tick completes the line.
      toggle++;
      const cut = text.length - ((toggle * 7) % 11) - 1;
      carry = text.slice(cut);
      text = text.slice(0, cut);
    }
    callbacks.onBytes(new TextEncoder().encode(text), clock.now());
  };

  return {
    info: { kind: "simulator", label: `Simulated board · ${info.label}` },
    canWrite: false,
    hint: () => sim.gestureAt(emitted),
    read(callbacks) {
      return new Promise<DeviceEnd>((resolve) => {
        finish = resolve;
        handle = clock.setInterval(() => tick(callbacks), 20);
      });
    },
    async write() {
      throw new Error("The simulated board does not listen.");
    },
    async setSignals() {
      throw new Error("The simulated board has no DTR or RTS lines.");
    },
    async close() {
      if (handle !== null) clock.clearInterval(handle);
      handle = null;
      finish?.({ reason: "closed" });
    },
  };
}

async function connectBluetooth(config: Extract<DeviceConfig, { kind: "bluetooth" }>): Promise<DeviceConnection> {
  const link = await connectBle(config.settings, config.deviceId);
  return {
    info: { kind: "bluetooth", label: `Bluetooth · ${link.name}`, key: link.deviceId },
    canWrite: link.canWrite,
    hint: () => null,
    read: (callbacks) => link.listen(callbacks.onBytes),
    write: (data) => link.write(typeof data === "string" ? new TextEncoder().encode(data) : data),
    async setSignals() {
      throw new Error("A Bluetooth device has no DTR or RTS lines.");
    },
    close: () => link.close(),
  };
}

async function connectBroker(config: Extract<DeviceConfig, { kind: "mqtt" }>): Promise<DeviceConnection> {
  const client = await connectMqtt(config.options);
  const text = new TextDecoder();
  const topic = config.options.publishTopic?.trim();
  return {
    info: { kind: "mqtt", label: `MQTT ${new URL(config.options.url).host} · ${config.options.topic.trim()}` },
    canWrite: !!topic,
    hint: () => null,
    // One message is one reading (or one run of binary frames).
    read: (callbacks) =>
      client.listen((payload, _topic, at) => {
        if (config.binary) (callbacks.onPacket ?? callbacks.onBytes)(payload, at);
        else callbacks.onMessage(text.decode(payload), at);
      }),
    async write(data) {
      if (!topic) throw new Error("No topic was given to send answers to.");
      // A message needs no line ending.
      client.publish(topic, typeof data === "string" ? data.replace(/\r?\n$/, "") : data);
    },
    async setSignals() {
      throw new Error("A broker has no DTR or RTS lines.");
    },
    async close() {
      client.close();
    },
  };
}

/** Opens a device. Rejects, with a plain message, when it cannot be opened. */
export async function connectDevice(config: DeviceConfig, clock?: SimulatorClock): Promise<DeviceConnection> {
  // These two already say what went wrong in plain words; the translation below is for USB and WebSocket errors.
  if (config.kind === "bluetooth") return connectBluetooth(config);
  if (config.kind === "mqtt") return connectBroker(config);
  try {
    if (config.kind === "serial") return await connectSerial(config);
    if (config.kind === "websocket") return await connectWebSocket(config);
    return connectSimulator(config, clock);
  } catch (error) {
    throw new Error(describeDeviceError(error));
  }
}
