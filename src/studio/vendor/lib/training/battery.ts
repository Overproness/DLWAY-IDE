// Battery awareness for long work (a training run, a large download, a tuning search): on a laptop that is not plugged in, below a set charge (20% by default) the work
// saves what it can and pauses itself rather than die with the battery, and goes on by itself when the charger is back. Only Chromium has the Battery Status API; elsewhere
// `watchBattery` does nothing and says so, and the checkpoints written every epoch are the protection.
//
// It pauses through the same PauseGate the job centre's Pause button uses, so whatever honours that button (between epochs, between chunks) honours this, and it only lets
// go of a pause it asked for itself: a person's own pause is never undone by the charger being plugged in.

import type { PauseGate } from "@/lib/jobs/pauseGate";

/** The part of the Battery Status API this uses. */
export interface BatteryLike {
  level: number;
  charging: boolean;
  addEventListener(type: "levelchange" | "chargingchange", listener: () => void): void;
  removeEventListener(type: "levelchange" | "chargingchange", listener: () => void): void;
}

export const DEFAULT_BATTERY_THRESHOLD = 0.2;

export interface WatchBatteryOptions {
  /** `navigator.getBattery`, or a fake. Absent or rejecting (an unsupported browser): the watch does nothing. */
  getBattery: (() => Promise<BatteryLike>) | undefined;
  gate: PauseGate;
  /** Fraction of a full charge. Default 0.2. */
  threshold?: number;
  /** Save what can be saved before pausing (a checkpoint). Awaited; a failure does not stop the pause. */
  checkpoint?: () => Promise<void>;
  /** Tells the person: "Paused to save your work: battery 19%. Plug in to continue, or continue anyway." */
  onPaused?: (message: string, level: number) => void;
  onResumed?: () => void;
}

export interface BatteryWatch {
  /** False in a browser that has no battery information: nothing is watched, and the screen should not offer the setting. */
  supported: boolean;
  /** True while the watch itself is holding the work. */
  paused(): boolean;
  /** Let go of the pause now, whatever the battery says ("continue anyway"). */
  continueAnyway(): void;
  stop(): void;
}

export async function watchBattery(options: WatchBatteryOptions): Promise<BatteryWatch> {
  const none: BatteryWatch = { supported: false, paused: () => false, continueAnyway: () => {}, stop: () => {} };
  if (!options.getBattery) return none;
  let battery: BatteryLike;
  try {
    battery = await options.getBattery();
  } catch {
    return none;
  }
  const threshold = options.threshold ?? DEFAULT_BATTERY_THRESHOLD;
  let ownPause = false;
  let overridden = false;
  let stopped = false;

  const resume = () => {
    if (!ownPause) return;
    ownPause = false;
    options.gate.release();
    options.onResumed?.();
  };
  const check = async () => {
    if (stopped) return;
    const low = !battery.charging && battery.level < threshold;
    if (low && !ownPause && !overridden) {
      // Someone else (the person, with the job centre's Pause) already holds the work: the gate is one flag, so asking again would let the charger undo their pause.
      if (options.gate.requested) return;
      ownPause = true;
      try {
        await options.checkpoint?.();
      } catch {
        // The pause matters more than the checkpoint: the work has its epoch checkpoints.
      }
      if (stopped || !ownPause) return;
      options.gate.request();
      options.onPaused?.(`Paused to save your work: battery ${Math.round(battery.level * 100)}%. Plug in to continue, or continue anyway.`, battery.level);
    } else if (!low) {
      // Charging again, or charged past the line: go on, and forget a "continue anyway" so the next dip is caught.
      overridden = false;
      resume();
    }
  };
  const listener = () => void check();
  battery.addEventListener("levelchange", listener);
  battery.addEventListener("chargingchange", listener);
  await check();
  return {
    supported: true,
    paused: () => ownPause,
    continueAnyway: () => {
      overridden = true;
      resume();
    },
    stop: () => {
      stopped = true;
      battery.removeEventListener("levelchange", listener);
      battery.removeEventListener("chargingchange", listener);
      resume();
    },
  };
}
