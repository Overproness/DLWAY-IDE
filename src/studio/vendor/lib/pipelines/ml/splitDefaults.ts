// What a freshly added Split Dataset step starts with. In its own dependency-free module so the
// editor can use it without importing the adapter (and the transform registry that comes with it).

export type SplitMode = "random" | "stratified" | "sequential";

export const DEFAULT_SPLIT_CONFIG = {
  trainFraction: 0.7,
  valFraction: 0.15,
  splitMode: "random" as SplitMode,
  randomSeed: 42,
};
