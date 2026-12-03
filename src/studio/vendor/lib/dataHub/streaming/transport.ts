import { websocketProblem, type StreamTransport } from "./records";

// Web Serial and WebUSB are not in TypeScript's standard DOM declarations.
interface SerialPort {
  readable: ReadableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
}
interface UsbDevice {
  configuration: { configurationValue: number } | null;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(value: number): Promise<void>;
  releaseInterface(value: number): Promise<void>;
  selectAlternateInterface(value: number, alternate: number): Promise<void>;
  transferIn(endpoint: number, length: number): Promise<{ status: string; data?: DataView }>;
}
type HardwareNavigator = Navigator & {
  serial?: { requestPort(): Promise<SerialPort> };
  usb?: { requestDevice(options: { filters: { vendorId: number; productId?: number }[] }): Promise<UsbDevice> };
};
export interface StreamConfig {
  transport: StreamTransport;
  url?: string;
  baudRate?: number;
  vendorId?: number;
  productId?: number;
  configuration?: number;
  interfaceNumber?: number;
  alternateSetting?: number;
  endpoint?: number;
  packetSize?: number;
}
export interface StreamCallbacks {
  onOpen(): void;
  onData(bytes: Uint8Array, completeMessage: boolean): void;
}

export function hardwareSupport(transport: StreamTransport): string | null {
  if (transport === "websocket") return null;
  if (typeof window === "undefined" || !window.isSecureContext) return "Hardware connections need HTTPS or localhost.";
  if (!(navigator as HardwareNavigator)[transport === "serial" ? "serial" : "usb"]) return `This browser does not expose Web${transport === "serial" ? " Serial" : "USB"}. Use a supported Chrome or Edge browser on HTTPS.`;
  return null;
}

/** Resolves on a clean disconnect or cancellation; rejects on transport/parser errors. */
export async function readStream(config: StreamConfig, callbacks: StreamCallbacks, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  if (config.transport === "websocket") return readSocket(config.url ?? "", callbacks, signal);
  const unsupported = hardwareSupport(config.transport);
  if (unsupported) throw new Error(unsupported);
  const nav = navigator as HardwareNavigator;
  if (config.transport === "serial") {
    if (!Number.isInteger(config.baudRate) || config.baudRate! < 1 || config.baudRate! > 4_000_000) throw new Error("Choose a baud rate between 1 and 4,000,000.");
    // This call stays before the first await so the browser sees the user's click.
    const port = await nav.serial!.requestPort();
    if (signal.aborted) return;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const cancel = () => { void reader?.cancel().catch(() => {}); };
    try {
      await port.open({ baudRate: config.baudRate! });
      if (signal.aborted) return;
      if (!port.readable) throw new Error("The selected port has no readable data stream.");
      reader = port.readable.getReader();
      signal.addEventListener("abort", cancel, { once: true });
      callbacks.onOpen();
      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) callbacks.onData(value, false);
      }
    } finally {
      signal.removeEventListener("abort", cancel);
      if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      await port.close().catch(() => {});
    }
    return;
  }
  const valid = (value: number | undefined, min: number, max: number) => Number.isInteger(value) && value! >= min && value! <= max;
  if (!valid(config.vendorId, 1, 65535) || (config.productId !== undefined && !valid(config.productId, 0, 65535))) throw new Error("Enter the USB vendor ID and optional product ID from your device documentation.");
  if (!valid(config.configuration, 1, 255) || !valid(config.interfaceNumber, 0, 255) || !valid(config.alternateSetting, 0, 255) || !valid(config.endpoint, 1, 15) || !valid(config.packetSize, 1, 65536)) throw new Error("Check the USB configuration, interface, alternate setting, IN endpoint and transfer size.");
  const device = await nav.usb!.requestDevice({ filters: [{ vendorId: config.vendorId!, ...(config.productId === undefined ? {} : { productId: config.productId }) }] });
  if (signal.aborted) return;
  let claimed = false;
  // Closing the device releases a pending transferIn, which has no AbortSignal API.
  const cancel = () => { void device.close().catch(() => {}); };
  try {
    await device.open();
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) return;
    if (device.configuration?.configurationValue !== config.configuration) await device.selectConfiguration(config.configuration!);
    await device.claimInterface(config.interfaceNumber!);
    claimed = true;
    await device.selectAlternateInterface(config.interfaceNumber!, config.alternateSetting!);
    callbacks.onOpen();
    while (!signal.aborted) {
      const result = await device.transferIn(config.endpoint!, config.packetSize!);
      if (result.status !== "ok") throw new Error(`USB transfer ${result.status}. Check the IN endpoint and device protocol.`);
      if (result.data?.byteLength) callbacks.onData(new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength), false);
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    if (claimed) await device.releaseInterface(config.interfaceNumber!).catch(() => {});
    await device.close().catch(() => {});
  }
}

function readSocket(url: string, callbacks: StreamCallbacks, signal: AbortSignal): Promise<void> {
  const problem = websocketProblem(url);
  if (problem) return Promise.reject(new Error(problem));
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    let finished = false;
    let opened = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      if (socket.readyState < WebSocket.CLOSING) socket.close();
      if (error) reject(error); else resolve();
    };
    const abort = () => finish();
    const timer = setTimeout(() => finish(new Error("The WebSocket did not connect within 15 seconds. Check the address and server origin permissions.")), 15_000);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) { finish(); return; }
    socket.onopen = () => {
      opened = true;
      clearTimeout(timer);
      try { callbacks.onOpen(); } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
    };
    socket.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
      try { callbacks.onData(typeof event.data === "string" ? new TextEncoder().encode(event.data) : new Uint8Array(event.data), true); }
      catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
    };
    socket.onerror = () => finish(new Error("The WebSocket connection failed. Check network access, server origin permissions and authentication."));
    socket.onclose = (event) => finish(opened && event.wasClean ? undefined : new Error(`The WebSocket disconnected unexpectedly (code ${event.code}). Captured records are kept.`));
  });
}
