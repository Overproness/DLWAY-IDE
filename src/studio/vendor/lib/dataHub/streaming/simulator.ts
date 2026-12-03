// A board that needs no hardware. It prints lines in the Arduino Serial Plotter format, so everything downstream (the parsers, the
// recorder, the filters, the models) sees exactly what a real sketch would send. Students without a board can learn the whole path
// with it, and the tests have a source whose true content is known.

export type SimulatorScenario = "motion" | "mains" | "temperature" | "heartbeat";

export interface SimulatorConfig {
  scenario: SimulatorScenario;
  /** Samples per second. */
  rateHz: number;
  /** Print a millisecond clock (ms:…) first on every line, as many sketches do. */
  withClock: boolean;
  seed?: number;
}

export interface ScenarioInfo {
  id: SimulatorScenario;
  label: string;
  description: string;
  channels: string[];
  defaultRateHz: number;
  /** Names the student can press while recording; the simulator announces which one is happening. */
  gestures?: string[];
}

export const SIMULATOR_SCENARIOS: readonly ScenarioInfo[] = [
  {
    id: "motion",
    label: "Accelerometer: gestures",
    description: "A motion sensor (ax, ay, az in g) that rests, waves, shakes and taps in turn, four seconds each. Label what it is doing and train a model to tell them apart.",
    channels: ["ax", "ay", "az"],
    defaultRateHz: 50,
    gestures: ["idle", "wave", "shake", "tap"],
  },
  {
    id: "mains",
    label: "Noisy signal: filter practice",
    description: "A 3 Hz wave and a 17 Hz wave, 50 Hz mains hum and random noise. A low-pass filter removes the hum; a spectrum shows all three.",
    channels: ["signal"],
    defaultRateHz: 200,
  },
  {
    id: "temperature",
    label: "Temperature and humidity",
    description: "A slow drift with a daily rhythm, small noise and the odd bad reading to clean up (temp in °C, hum in %).",
    channels: ["temp", "hum"],
    defaultRateHz: 5,
  },
  {
    id: "heartbeat",
    label: "Heartbeat (ECG-like)",
    description: "A repeating heartbeat at about 72 beats a minute with baseline wander and noise. Find the peaks and count the beats.",
    channels: ["ecg"],
    defaultRateHz: 125,
  },
];

export const SCENARIO_BY_ID: Readonly<Record<SimulatorScenario, ScenarioInfo>> = Object.fromEntries(SIMULATOR_SCENARIOS.map((s) => [s.id, s])) as Record<SimulatorScenario, ScenarioInfo>;

/** A small deterministic random number generator (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(random: () => number): number {
  let u = 0;
  while (u === 0) u = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

const GESTURE_SECONDS = 4;
const GESTURE_ORDER = ["idle", "wave", "shake", "idle", "tap", "wave", "idle", "shake"];

export interface Simulator {
  readonly config: SimulatorConfig;
  /** The line for sample number `index` (no newline). Call with increasing indices. */
  line(index: number): string;
  /** What the board is doing at that sample (the motion scenario), or null. */
  gestureAt(index: number): string | null;
}

export function createSimulator(config: SimulatorConfig): Simulator {
  const random = seededRandom(config.seed ?? 20260101);
  const rate = config.rateHz;
  const fmt = (v: number, digits = 3): string => v.toFixed(digits);
  const prefix = (index: number): string => (config.withClock ? `ms:${Math.round((index / rate) * 1000)},` : "");

  const gestureAt = (index: number): string | null => {
    if (config.scenario !== "motion") return null;
    const block = Math.floor(index / rate / GESTURE_SECONDS);
    return GESTURE_ORDER[block % GESTURE_ORDER.length];
  };

  return {
    config,
    gestureAt,
    line(index) {
      const t = index / rate;
      switch (config.scenario) {
        case "motion": {
          const gesture = gestureAt(index)!;
          const local = t - Math.floor(t / GESTURE_SECONDS) * GESTURE_SECONDS;
          let ax = 0, ay = 0, az = 1;
          if (gesture === "wave") {
            ax = 0.6 * Math.sin(2 * Math.PI * 1.5 * local);
            az = 1 + 0.15 * Math.sin(2 * Math.PI * 3 * local);
          } else if (gesture === "shake") {
            ax = 1.2 * Math.sin(2 * Math.PI * 7 * local);
            ay = 0.9 * Math.sin(2 * Math.PI * 7 * local + 1.1);
            az = 1 + 0.5 * Math.sin(2 * Math.PI * 7 * local + 2.2);
          } else if (gesture === "tap") {
            // A sharp bump about once a second, decaying in a fifth of a second.
            const since = local - Math.floor(local);
            const bump = since < 0.2 ? Math.exp(-since * 25) * Math.sin(2 * Math.PI * 12 * since) : 0;
            az = 1 + 1.6 * bump;
            ax = 0.3 * bump;
          }
          const n = 0.02;
          return `${prefix(index)}ax:${fmt(ax + n * gaussian(random))},ay:${fmt(ay + n * gaussian(random))},az:${fmt(az + n * gaussian(random))}`;
        }
        case "mains": {
          const value = 1.5 * Math.sin(2 * Math.PI * 3 * t) + 0.7 * Math.sin(2 * Math.PI * 17 * t + 0.4) + 0.5 * Math.sin(2 * Math.PI * 50 * t) + 0.15 * gaussian(random);
          return `${prefix(index)}signal:${fmt(value)}`;
        }
        case "temperature": {
          let temp = 24 + 1.8 * Math.sin((2 * Math.PI * t) / 600) + 0.0004 * t + 0.05 * gaussian(random);
          const hum = 52 - 4 * Math.sin((2 * Math.PI * t) / 600) + 0.3 * gaussian(random);
          // About one reading in a hundred is a glitch, the kind a loose wire makes.
          if (random() < 0.01) temp = random() < 0.5 ? -127 : 85;
          return `${prefix(index)}temp:${fmt(temp, 2)},hum:${fmt(hum, 1)}`;
        }
        case "heartbeat": {
          const period = 60 / 72;
          const phase = (t % period) / period;
          const bump = (center: number, width: number, height: number) => height * Math.exp(-((phase - center) ** 2) / (2 * width * width));
          const beat = bump(0.18, 0.025, 0.15) - bump(0.3, 0.012, 0.12) + bump(0.32, 0.012, 1.0) - bump(0.345, 0.012, 0.25) + bump(0.55, 0.05, 0.3);
          const wander = 0.1 * Math.sin(2 * Math.PI * 0.25 * t);
          return `${prefix(index)}ecg:${fmt(beat + wander + 0.02 * gaussian(random))}`;
        }
      }
    },
  };
}

/** Lines for a number of samples at once (for tests and previews). */
export function simulateLines(config: SimulatorConfig, count: number, from = 0): string[] {
  const sim = createSimulator(config);
  // Advance the generator so a later start continues the same noise.
  for (let i = 0; i < from; i++) sim.line(i);
  return Array.from({ length: count }, (_, i) => sim.line(from + i));
}
