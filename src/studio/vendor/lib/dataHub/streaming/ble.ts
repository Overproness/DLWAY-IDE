// Bluetooth Low Energy boards, through the browser's Web Bluetooth (Chrome and Edge, on a computer or Android; not Firefox, Safari or iPhones). A board "prints" over BLE by notifying a
// characteristic: most use the Nordic UART service (ESP32 examples, Adafruit, micro:bit), the cheap HM-10 style modules use FFE0, and any other service and characteristic can be named. What
// arrives is the same stream of bytes a USB port gives, cut into small pieces, so it is read the same way (text lines or binary frames). Which characteristic is read and which written is told by
// what each can do, not by its number: the micro:bit uses the Nordic numbers the other way round.
//
// Choosing a device needs the person's click (the browser shows its own list). Classic Bluetooth serial modules (HC-05, HC-06) are not BLE: pair them with the computer and they appear as a
// serial port, which the USB source reads.

export type BleProfile = "uart" | "hm10" | "custom";

export interface BleSettings {
  profile: BleProfile;
  /** Show only devices whose name starts with this. */
  namePrefix?: string;
  /** custom: the service, and the characteristics (found by what they can do when left empty). */
  serviceUuid?: string;
  notifyUuid?: string;
  writeUuid?: string;
}

export const BLE_PROFILES: { id: BleProfile; label: string; hint: string }[] = [
  { id: "uart", label: "Serial over BLE (Nordic UART)", hint: "ESP32 BLE UART sketches, Adafruit boards, micro:bit." },
  { id: "hm10", label: "HM-10 style module (FFE0)", hint: "HM-10, HM-19, AT-09, BT05 and similar modules." },
  { id: "custom", label: "Another service", hint: "Give the service UUID, and the characteristic if the service has several." },
];

const SERVICE: Record<"uart" | "hm10", string> = { uart: "6e400001-b5a3-f393-e0a9-e50e24dcca9e", hm10: "0000ffe0-0000-1000-8000-00805f9b34fb" };
/** The most bytes a write without a negotiated larger packet may carry. */
const WRITE_CHUNK = 20;

/** A UUID as Web Bluetooth takes it: a full one, or the 16-bit short form ("ffe1", "0x180D"). Null when it is neither. */
export function bleUuid(text: string): string | null {
  const t = text.trim().toLowerCase();
  const short = /^(?:0x)?([0-9a-f]{4})$/.exec(t);
  if (short) return `0000${short[1]}-0000-1000-8000-00805f9b34fb`;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(t) ? t : null;
}

export function bleProblem(settings: BleSettings): string | null {
  if (settings.profile !== "custom") return null;
  if (!settings.serviceUuid || !bleUuid(settings.serviceUuid)) return "Give the service UUID, in full or as four hex digits (such as 180d).";
  if (settings.notifyUuid?.trim() && !bleUuid(settings.notifyUuid)) return "The characteristic to read is not a UUID.";
  if (settings.writeUuid?.trim() && !bleUuid(settings.writeUuid)) return "The characteristic to write is not a UUID.";
  return null;
}

const serviceOf = (settings: BleSettings): string => (settings.profile === "custom" ? bleUuid(settings.serviceUuid ?? "")! : SERVICE[settings.profile]);

// Web Bluetooth is not in TypeScript's DOM declarations.
export interface BleCharacteristic {
  uuid: string;
  properties: { notify?: boolean; indicate?: boolean; write?: boolean; writeWithoutResponse?: boolean };
  value?: DataView | null;
  startNotifications(): Promise<unknown>;
  stopNotifications(): Promise<unknown>;
  writeValueWithoutResponse?(data: Uint8Array): Promise<void>;
  writeValueWithResponse?(data: Uint8Array): Promise<void>;
  writeValue?(data: Uint8Array): Promise<void>;
  addEventListener(type: "characteristicvaluechanged", listener: () => void): void;
  removeEventListener(type: "characteristicvaluechanged", listener: () => void): void;
}
interface BleService {
  getCharacteristic(uuid: string): Promise<BleCharacteristic>;
  getCharacteristics(): Promise<BleCharacteristic[]>;
}
export interface BleDevice {
  id: string;
  name?: string;
  gatt?: { connect(): Promise<{ getPrimaryService(uuid: string): Promise<BleService> }>; disconnect(): void };
  addEventListener(type: "gattserverdisconnected", listener: () => void): void;
  removeEventListener(type: "gattserverdisconnected", listener: () => void): void;
}
export interface BluetoothLike {
  requestDevice(options: { acceptAllDevices?: boolean; filters?: { namePrefix?: string }[]; optionalServices: string[] }): Promise<BleDevice>;
}

let bluetoothForTests: BluetoothLike | null | undefined;
export function setBluetoothForTests(api: BluetoothLike | null | undefined): void {
  bluetoothForTests = api;
}

function bluetoothApi(): BluetoothLike | undefined {
  if (bluetoothForTests !== undefined) return bluetoothForTests ?? undefined;
  return typeof navigator === "undefined" ? undefined : (navigator as Navigator & { bluetooth?: BluetoothLike }).bluetooth;
}

/** Why Bluetooth cannot be used here, or null when it can. */
export function bluetoothSupport(): string | null {
  if (bluetoothForTests !== undefined) return bluetoothForTests ? null : "This browser cannot talk to Bluetooth devices.";
  if (typeof window === "undefined") return "Bluetooth needs a browser.";
  if (!window.isSecureContext) return "Bluetooth needs a secure page (https or localhost).";
  if (!bluetoothApi()) return "This browser cannot talk to Bluetooth devices. Use Chrome or Edge on a computer or an Android phone (not Firefox, Safari or an iPhone).";
  return null;
}

/** Devices the person has chosen while this page has been open, so a recording (or several boards) can be started without asking again. */
const chosen = new Map<string, BleDevice>();

const nameOf = (device: BleDevice): string => device.name?.trim() || "unnamed device";

async function request(settings: BleSettings): Promise<BleDevice> {
  const unsupported = bluetoothSupport();
  if (unsupported) throw new Error(unsupported);
  const optionalServices = [serviceOf(settings)];
  const prefix = settings.namePrefix?.trim();
  try {
    const device = await bluetoothApi()!.requestDevice(prefix ? { filters: [{ namePrefix: prefix }], optionalServices } : { acceptAllDevices: true, optionalServices });
    chosen.set(device.id, device);
    return device;
  } catch (error) {
    if (error instanceof Error && error.name === "NotFoundError") throw new Error("No device was chosen.");
    throw new Error(`The browser could not list Bluetooth devices. Is Bluetooth switched on? ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Shows the browser's list and remembers the device picked. Must be called from a click. Null when nothing was picked. */
export async function chooseBluetoothDevice(settings: BleSettings): Promise<{ id: string; name: string } | null> {
  const problem = bleProblem(settings);
  if (problem) throw new Error(problem);
  try {
    const device = await request(settings);
    return { id: device.id, name: nameOf(device) };
  } catch (error) {
    if (error instanceof Error && error.message === "No device was chosen.") return null;
    throw error;
  }
}

export type BleEnd = { reason: "closed" } | { reason: "disconnected"; message: string };

export interface BleLink {
  name: string;
  deviceId: string;
  canWrite: boolean;
  /** The bytes the device notifies, including any that came in before this was called. */
  listen(onBytes: (bytes: Uint8Array, arrivalMs: number) => void): Promise<BleEnd>;
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

/** Connects and starts listening. With `deviceId` (a device already chosen on this page) nothing is asked; without it the browser's list is shown, which needs the click that led here. */
export async function connectBle(settings: BleSettings, deviceId?: string): Promise<BleLink> {
  const problem = bleProblem(settings);
  if (problem) throw new Error(problem);
  let device: BleDevice;
  if (deviceId) {
    const known = chosen.get(deviceId);
    if (!known) throw new Error("Choose the Bluetooth device again: the browser forgets it when the page is reloaded.");
    device = known;
  } else device = await request(settings);
  if (!device.gatt) throw new Error(`${nameOf(device)} cannot be connected to.`);

  const early: { bytes: Uint8Array; at: number }[] = [];
  let deliver: ((bytes: Uint8Array, arrivalMs: number) => void) | null = null;
  let ended: BleEnd | null = null;
  let waiting: ((end: BleEnd) => void) | null = null;
  let closing = false;
  const finish = (end: BleEnd) => {
    if (ended) return;
    ended = closing ? { reason: "closed" } : end;
    waiting?.(ended);
  };
  const onGone = () => finish({ reason: "disconnected", message: `${nameOf(device)} disconnected (out of range, switched off or its battery ran out). The samples recorded so far are kept.` });

  let read: BleCharacteristic;
  let writer: BleCharacteristic | null = null;
  const onValue = () => {
    const view = read.value;
    if (!view || view.byteLength === 0) return;
    // The browser reuses the buffer: take a copy.
    const bytes = new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
    if (deliver) deliver(bytes, Date.now());
    else if (early.length < 10_000) early.push({ bytes, at: Date.now() });
  };

  try {
    device.addEventListener("gattserverdisconnected", onGone);
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(serviceOf(settings)).catch(() => {
      throw new Error(`${nameOf(device)} does not offer that service. Check which kind of board it is, or name its service under "Another service".`);
    });
    const all = settings.notifyUuid?.trim() && settings.writeUuid?.trim() ? [] : await service.getCharacteristics();
    const readable = settings.profile === "custom" && settings.notifyUuid?.trim() ? await service.getCharacteristic(bleUuid(settings.notifyUuid)!) : all.find((c) => c.properties.notify || c.properties.indicate);
    if (!readable) throw new Error(`${nameOf(device)} has no characteristic that sends readings (none can notify).`);
    read = readable;
    writer = (settings.profile === "custom" && settings.writeUuid?.trim() ? await service.getCharacteristic(bleUuid(settings.writeUuid)!) : all.find((c) => c.properties.writeWithoutResponse || c.properties.write)) ?? null;
    read.addEventListener("characteristicvaluechanged", onValue);
    await read.startNotifications();
  } catch (error) {
    closing = true;
    device.removeEventListener("gattserverdisconnected", onGone);
    device.gatt.disconnect();
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.startsWith(nameOf(device)) ? message : `Could not connect to ${nameOf(device)}. Move it closer, make sure nothing else is connected to it, and try again. (${message})`);
  }

  return {
    name: nameOf(device),
    deviceId: device.id,
    canWrite: writer !== null,
    listen(onBytes) {
      deliver = onBytes;
      for (const chunk of early.splice(0)) onBytes(chunk.bytes, chunk.at);
      return ended ? Promise.resolve(ended) : new Promise<BleEnd>((resolve) => void (waiting = resolve));
    },
    async write(data) {
      if (!writer) throw new Error("This device has nothing that can be written to.");
      for (let at = 0; at < data.length; at += WRITE_CHUNK) {
        const part = data.slice(at, at + WRITE_CHUNK);
        if (writer.properties.writeWithoutResponse && writer.writeValueWithoutResponse) await writer.writeValueWithoutResponse(part);
        else if (writer.writeValueWithResponse) await writer.writeValueWithResponse(part);
        else await writer.writeValue?.(part);
      }
    },
    async close() {
      closing = true;
      finish({ reason: "closed" });
      read.removeEventListener("characteristicvaluechanged", onValue);
      device.removeEventListener("gattserverdisconnected", onGone);
      await read.stopNotifications().catch(() => {});
      device.gatt?.disconnect();
    },
  };
}
