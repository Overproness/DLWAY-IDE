// The result code of "Speed on this device". A published page can time its own model on whatever device opens it (the author turns this on, and it sends
// nothing anywhere); the page shows the result as a short code the visitor can read out or paste into a message. The author pastes it into the Studio's
// Size & speed table, which then has a column for "iPhone, Safari: 7 ms". No server is involved: the code IS the transfer.
//
// Format:  DL1~<device>~<browser>~<backend>~<first>~<median>~<runs>~<cores>~<memory>~<check>
//   device    android | ios | desktop | other        browser  chrome | safari | firefox | edge | other      (coarse classes: never a user-agent string)
//   backend   the engine that ran: webgl, webgpu, wasm, cpu, onnx-wasm, onnx-webgpu, classical, …     first/median  tenths of a millisecond, whole numbers
//   runs      how many predictions the median is of       cores  logical processors (0 when not reported)       memory  device memory in GB, as the browser rounds it (0 when not reported)
//   check     two letters from the rest of the code, so a mistyped digit is noticed instead of believed

export const RESULT_CODE_VERSION = 1;

export const DEVICE_CLASSES = ["android", "ios", "desktop", "other"] as const;
export const BROWSER_CLASSES = ["chrome", "safari", "firefox", "edge", "other"] as const;
export type DeviceClass = (typeof DEVICE_CLASSES)[number];
export type BrowserClass = (typeof BROWSER_CLASSES)[number];

export interface DeviceResult {
  device: DeviceClass;
  browser: BrowserClass;
  backend: string;
  /** The first prediction, which on a graphics back end includes compiling its shaders, in milliseconds. */
  firstMs: number;
  /** The middle one of `runs` later predictions, in milliseconds. */
  medianMs: number;
  runs: number;
  /** Logical processors; 0 when the browser does not say. */
  cores: number;
  /** Device memory in GB, as the browser rounds it; 0 when not reported. */
  memoryGb: number;
}

const BACKEND = /^[a-z][a-z0-9-]{0,23}$/;
const MAX_TENTHS = 99_999_9;

const toTenths = (ms: number): number => Math.min(MAX_TENTHS, Math.max(0, Math.round(ms * 10)));

/** Two letters (A–Z) that depend on every character before them (an FNV-1a hash), so one wrong character almost always changes them. */
function checkOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return String.fromCharCode(65 + (h % 26), 65 + (Math.floor(h / 26) % 26));
}

/** A back end name as the code spells it: lower case, letters digits and hyphens, starting with a letter. */
function backendName(name: string): string {
  const clean = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^[^a-z]+/, "").slice(0, 24).replace(/-+$/, "");
  return clean || "unknown";
}

/** The code for a result. */
export function encodeResultCode(result: DeviceResult): string {
  const body = ["DL" + RESULT_CODE_VERSION, result.device, result.browser, backendName(result.backend), toTenths(result.firstMs), toTenths(result.medianMs), Math.max(0, Math.min(999, Math.round(result.runs))), Math.max(0, Math.min(999, Math.round(result.cores))), Math.max(0, Math.min(999, Math.round(result.memoryGb)))].join("~");
  return `${body}~${checkOf(body)}`;
}

export type DecodedCode = { ok: true; result: DeviceResult } | { ok: false; reason: string };

const whole = (text: string, max: number): number | null => (/^\d{1,7}$/.test(text) && Number(text) <= max ? Number(text) : null);

/** Reads a code, tolerating the spaces and line breaks a message adds around it. Anything that is not a whole, unaltered code of this version is refused with the reason. */
export function decodeResultCode(input: string): DecodedCode {
  const text = input.trim().replace(/\s+/g, "");
  const parts = text.split("~");
  if (parts.length < 2 || !/^DL\d+$/i.test(parts[0])) return { ok: false, reason: "That is not a speed code. It starts with DL1~." };
  const version = Number(parts[0].slice(2));
  if (version !== RESULT_CODE_VERSION) return { ok: false, reason: `This code is version ${version}; this Studio reads version ${RESULT_CODE_VERSION}.` };
  if (parts.length !== 10) return { ok: false, reason: "The code is cut short or has extra parts. Copy the whole line from the page." };
  const body = parts.slice(0, 9).join("~");
  if (parts[9] !== checkOf(body)) return { ok: false, reason: "The code's check letters do not match, so a character was changed. Copy it again." };
  const [, device, browser, backend, first, median, runs, cores, memory] = parts;
  if (!(DEVICE_CLASSES as readonly string[]).includes(device)) return { ok: false, reason: `Unknown device "${device}".` };
  if (!(BROWSER_CLASSES as readonly string[]).includes(browser)) return { ok: false, reason: `Unknown browser "${browser}".` };
  if (!BACKEND.test(backend)) return { ok: false, reason: "The back end name is not valid." };
  const firstTenths = whole(first, MAX_TENTHS);
  const medianTenths = whole(median, MAX_TENTHS);
  const runCount = whole(runs, 999);
  const coreCount = whole(cores, 999);
  const memoryGb = whole(memory, 999);
  if (firstTenths === null || medianTenths === null || runCount === null || coreCount === null || memoryGb === null) return { ok: false, reason: "A number in the code is out of range." };
  if (runCount < 1) return { ok: false, reason: "The code says no predictions were timed." };
  return { ok: true, result: { device: device as DeviceClass, browser: browser as BrowserClass, backend, firstMs: firstTenths / 10, medianMs: medianTenths / 10, runs: runCount, cores: coreCount, memoryGb } };
}

/** "iPhone, Safari": how a device is named in the table. */
export function describeDevice(result: Pick<DeviceResult, "device" | "browser">): string {
  const device = { android: "Android", ios: "iPhone or iPad", desktop: "Computer", other: "Device" }[result.device];
  const browser = { chrome: "Chrome", safari: "Safari", firefox: "Firefox", edge: "Edge", other: "browser" }[result.browser];
  return `${device}, ${browser}`;
}

/** The coarse device and browser class of a user agent, for the page to put in its code. Two classes, never the string itself. */
export function classifyAgent(userAgent: string, maxTouchPoints = 0): Pick<DeviceResult, "device" | "browser"> {
  const ua = userAgent;
  // An iPad asks for the desktop site and says it is a Mac, but has a touch screen.
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
  const android = /Android/.test(ua);
  const device: DeviceClass = ios ? "ios" : android ? "android" : /Windows|Macintosh|Linux|CrOS|X11/.test(ua) ? "desktop" : "other";
  // Every browser on an iPhone is Safari's engine; the name is still the one the person knows it by (CriOS, FxiOS, EdgiOS).
  const browser: BrowserClass = /Edg(e|A|iOS)?\//.test(ua) ? "edge" : /Firefox\/|FxiOS\//.test(ua) ? "firefox" : /Chrome\/|CriOS\//.test(ua) ? "chrome" : /Safari\//.test(ua) ? "safari" : "other";
  return { device, browser };
}
