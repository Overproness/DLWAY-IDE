// The battery setting and its use on long work (module plan M14 §3.2, decision D4: on by default at 20%, adjustable, hidden where the browser has no battery information).
// `watchBattery` (battery.ts) does the pausing; this is what says whether to, and at what charge, and starts it for a job that can pause.

import type { PauseGate } from "@/lib/jobs/pauseGate";
import { DEFAULT_BATTERY_THRESHOLD, watchBattery, type BatteryLike, type BatteryWatch } from "./battery";

export const BATTERY_PAUSE_KEY = "dlway:battery-pause";

export interface BatteryPolicy {
  on: boolean;
  /** A fraction of a full charge: 0.2 is 20%. */
  threshold: number;
}

export const DEFAULT_BATTERY_POLICY: BatteryPolicy = { on: true, threshold: DEFAULT_BATTERY_THRESHOLD };
export const BATTERY_THRESHOLDS = [0.1, 0.15, 0.2, 0.3] as const;

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
function browserStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function getBatteryPolicy(storage: Storage | null = browserStorage()): BatteryPolicy {
  try {
    const raw = storage?.getItem(BATTERY_PAUSE_KEY);
    if (!raw) return DEFAULT_BATTERY_POLICY;
    const parsed = JSON.parse(raw) as Partial<BatteryPolicy>;
    const threshold = typeof parsed.threshold === "number" && parsed.threshold >= 0.05 && parsed.threshold <= 0.5 ? parsed.threshold : DEFAULT_BATTERY_POLICY.threshold;
    return { on: parsed.on !== false, threshold };
  } catch {
    return DEFAULT_BATTERY_POLICY;
  }
}

const listeners = new Set<() => void>();
/** For a screen that shows the setting: called after it changes in this tab. */
export function subscribeBatteryPolicy(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function setBatteryPolicy(patch: Partial<BatteryPolicy>, storage: Storage | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(BATTERY_PAUSE_KEY, JSON.stringify({ ...getBatteryPolicy(storage), ...patch }));
  } catch {
    return false;
  }
  for (const listener of listeners) listener();
  return true;
}

/** The browser's battery information, or undefined where it has none (only Chromium has it). */
export function browserGetBattery(): (() => Promise<BatteryLike>) | undefined {
  const nav = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { getBattery?: () => Promise<BatteryLike> });
  return typeof nav?.getBattery === "function" ? () => nav.getBattery!() : undefined;
}

export interface GuardOptions {
  /** Tells the person why the work paused or went on (the job's log). */
  onMessage?: (message: string) => void;
  policy?: BatteryPolicy;
  getBattery?: (() => Promise<BatteryLike>) | undefined;
  checkpoint?: () => Promise<void>;
}

/** Starts watching the battery for work that can pause through `gate`. Returns what stops the watch. Does nothing when the setting is off or the browser has no battery information. */
export async function guardWithBattery(gate: PauseGate, options: GuardOptions = {}): Promise<{ watch: BatteryWatch | null; stop: () => void }> {
  const policy = options.policy ?? getBatteryPolicy();
  const getBattery = "getBattery" in options ? options.getBattery : browserGetBattery();
  if (!policy.on || !getBattery) return { watch: null, stop: () => {} };
  const watch = await watchBattery({
    getBattery,
    gate,
    threshold: policy.threshold,
    checkpoint: options.checkpoint,
    onPaused: (message) => options.onMessage?.(message),
    onResumed: () => options.onMessage?.("Battery is charging again: continuing."),
  });
  return { watch, stop: () => watch.stop() };
}
