// Seeds for a run that can be done again (M4). One number, the run's seed, decides everything a TensorFlow.js run draws at random:
//
//  - the starting weights of each layer, from a seed of the layer's own (`slotSeed`), so adding a layer somewhere else does not change the weights of the others;
//  - dropout, the shuffle of the rows each epoch and anything else TensorFlow.js asks `Math.random` for, which the worker replaces for the length of the run
//    with the generator below (`seededRandom`). A seed given to a dropout layer would not do: TensorFlow.js makes a new generator from it at every step, so every
//    step would drop the same units.
//
// public/tfjs-worker.js holds a copy of `mulberry32` (it cannot import this file); __tests__/repro/seed.test.ts holds the two to the same numbers.

/** The largest seed: the seed is kept as a positive 31-bit whole number, so it reads the same in every language a run is written in. */
export const SEED_MAX = 2147483647;

/** A seed for a run that did not pin one: random, and recorded with the run, so the run can be done again. */
export function freshSeed(random: () => number = Math.random): number {
  return 1 + Math.floor(random() * (SEED_MAX - 1));
}

/** A seed as the generated code and the worker use it: a whole number from 0 to 2^32 - 1. Anything else is not a seed. */
export function asSeed(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) >>> 0 : undefined;
}

/** mulberry32: a small, fast generator that gives the same numbers from the same seed on every machine (it uses 32-bit integer arithmetic only). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A seed for one weight of one layer: the run's seed, the layer's id and the weight's name, mixed (FNV-1a). Never 0, which TensorFlow.js reads as "no seed". */
export function slotSeed(runSeed: number, nodeId: string, slot: string): number {
  let h = 0x811c9dc5;
  for (const ch of `${runSeed >>> 0}:${nodeId}:${slot}`) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193);
  }
  return ((h >>> 0) % SEED_MAX) + 1;
}

/** Makes `Math.random` the seeded generator until the returned function is called. For a test host that runs generated code in this process; the worker does the same for itself. */
export function seededRandom(seed: number): () => void {
  const original = Math.random;
  Math.random = mulberry32(seed);
  return () => {
    Math.random = original;
  };
}
