// When each sample was taken. Signal processing needs a regular time axis, so a recording says where its time comes from:
//   device    one of the printed numbers is the board's own clock (millis() or micros()): the most accurate
//   rate      the sketch samples at a known rate, so t = sample number / rate
//   computer  the moment the line arrived. USB delivers lines in bursts, so this one has jitter of a few milliseconds
// The measured rate, jitter and gaps are what tell the student which source to trust.

export type TimeSource = "device" | "rate" | "computer";
export type DeviceTimeUnit = "s" | "ms" | "us";

export interface TimebaseConfig {
  source: TimeSource;
  /** device: which channel holds the board's clock. */
  deviceColumn?: string;
  deviceUnit?: DeviceTimeUnit;
  /** rate: samples per second the sketch is written to produce. */
  declaredRateHz?: number;
}

export const TIME_COLUMN_NAMES: readonly string[] = ["t", "time", "ms", "millis", "micros", "us", "timestamp", "elapsed"];

/** The unit a clock column is probably in, from its name. */
export function guessTimeUnit(name: string): DeviceTimeUnit {
  const n = name.toLowerCase();
  if (n === "micros" || n === "us" || n.endsWith("_us")) return "us";
  if (n === "ms" || n === "millis" || n.endsWith("_ms")) return "ms";
  return "s";
}

/** The channel that looks like a clock, or undefined. */
export function guessTimeColumn(channels: readonly string[]): string | undefined {
  return channels.find((c) => TIME_COLUMN_NAMES.includes(c.toLowerCase()));
}

const SCALE: Record<DeviceTimeUnit, number> = { s: 1, ms: 1e-3, us: 1e-6 };
const WRAP = 2 ** 32;

export interface Timebase {
  /** Seconds since the start for one sample, or null when this line carries no usable clock. */
  assign(input: { seq: number; arrivalMs: number; deviceTime?: number }): number | null;
  readonly config: TimebaseConfig;
}

export function timebaseProblem(config: TimebaseConfig): string | null {
  if (config.source === "rate" && !(config.declaredRateHz && config.declaredRateHz > 0 && config.declaredRateHz <= 1_000_000)) return "Give the sample rate in Hz, above 0.";
  if (config.source === "device" && !config.deviceColumn) return "Choose which channel holds the board's clock.";
  return null;
}

export function createTimebase(config: TimebaseConfig): Timebase {
  let firstArrival: number | null = null;
  let firstRaw: number | null = null;
  let lastRaw = 0;
  let lastT = 0;
  let lastStep = 0;
  let offset = 0;
  const scale = SCALE[config.deviceUnit ?? "s"];

  return {
    config,
    assign({ seq, arrivalMs, deviceTime }) {
      if (config.source === "rate") return seq / (config.declaredRateHz ?? 1);
      if (config.source === "computer") {
        if (firstArrival === null) firstArrival = arrivalMs;
        return (arrivalMs - firstArrival) / 1000;
      }
      if (deviceTime === undefined || !Number.isFinite(deviceTime)) return null;
      if (firstRaw === null) {
        firstRaw = deviceTime;
        lastRaw = deviceTime;
        lastT = 0;
        return 0;
      }
      const raw = deviceTime;
      if (raw < lastRaw) {
        // A 32-bit counter (millis(), micros()) wraps from near 2³² to 0; any other drop is the board restarting.
        if (lastRaw - raw > WRAP / 2 && config.deviceUnit !== "s") offset += WRAP * scale;
        else offset = lastT - (raw - firstRaw) * scale + lastStep;
      }
      const t = offset + (raw - firstRaw) * scale;
      if (t > lastT) lastStep = t - lastT;
      lastRaw = deviceTime;
      lastT = t;
      return t;
    },
  };
}
