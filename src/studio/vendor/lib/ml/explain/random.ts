// A small seeded random generator (mulberry32), so an explanation made twice with the same seed gives the same numbers.
export function makeRandom(seed: number): () => number {
  let state = (Math.trunc(seed) >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleInPlace<T>(items: T[], random: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

/** `count` distinct positions out of `size`, in a seeded random order (all of them, shuffled, when count >= size). */
export function sampleIndices(size: number, count: number, random: () => number): number[] {
  const all = shuffleInPlace(Array.from({ length: size }, (_, i) => i), random);
  return all.slice(0, Math.min(count, size));
}
