// Named palette presets — Tableau/Power BI-style "pick a palette" system.
// A chart's `colorMode` (see MarksPanel.tsx) decides which list is relevant:
// categorical charts (bars, donut, treemap…) get CATEGORICAL_PALETTES,
// intensity charts (heatmap, highlight-table) get SEQUENTIAL_PALETTES.
import { DEFAULT_PALETTE } from "./theme";

export type PaletteKind = "categorical" | "sequential" | "diverging";

export interface PalettePreset {
  id: string;
  label: string;
  kind: PaletteKind;
  colors: string[];
}

export const CATEGORICAL_PALETTES: PalettePreset[] = [
  { id: "default", label: "Default", kind: "categorical", colors: DEFAULT_PALETTE },
  { id: "tableau10", label: "Tableau 10", kind: "categorical", colors: ["#4e79a7", "#f28e2b", "#e15759", "#76b7b2", "#59a14f", "#edc948", "#b07aa1", "#ff9da7", "#9c755f", "#bab0ac"] },
  { id: "powerbi", label: "Power BI", kind: "categorical", colors: ["#118dff", "#12239e", "#e66c37", "#6b007b", "#e044a7", "#744ec2", "#d9b300", "#d64550"] },
  { id: "bold", label: "Bold", kind: "categorical", colors: ["#e60049", "#0bb4ff", "#50e991", "#e6d800", "#9b19f5", "#ffa300", "#dc0ab4", "#00bfa0"] },
  { id: "pastel", label: "Pastel", kind: "categorical", colors: ["#a3cef1", "#ffc09f", "#adf7b6", "#fcf5c7", "#d0bfff", "#ffd6e8", "#b8f2e6", "#f4d58d"] },
  { id: "colorblind", label: "Colorblind Safe", kind: "categorical", colors: ["#0072b2", "#e69f00", "#009e73", "#cc79a7", "#56b4e9", "#d55e00", "#f0e442", "#000000"] },
];

export const SEQUENTIAL_PALETTES: PalettePreset[] = [
  { id: "blues", label: "Blues", kind: "sequential", colors: ["#0b1b33", "#1e3a5f", "#2563eb", "#93c5fd", "#eff6ff"] },
  { id: "greens", label: "Greens", kind: "sequential", colors: ["#0b2818", "#166534", "#22c55e", "#86efac", "#f0fdf4"] },
  { id: "oranges", label: "Oranges", kind: "sequential", colors: ["#331a05", "#9a3412", "#f97316", "#fdba74", "#fff7ed"] },
  { id: "purples", label: "Purples", kind: "sequential", colors: ["#1e1033", "#5b21b6", "#8b5cf6", "#c4b5fd", "#f5f3ff"] },
  { id: "viridis", label: "Viridis", kind: "sequential", colors: ["#440154", "#3b528b", "#21908c", "#5dc963", "#fde725"] },
];

export const DIVERGING_PALETTES: PalettePreset[] = [
  { id: "redblue", label: "Red: Blue", kind: "diverging", colors: ["#b91c1c", "#f4f4f5", "#1d4ed8"] },
  { id: "redgreen", label: "Red: Green", kind: "diverging", colors: ["#b91c1c", "#f4f4f5", "#15803d"] },
];

export const ALL_PALETTES: PalettePreset[] = [...CATEGORICAL_PALETTES, ...SEQUENTIAL_PALETTES, ...DIVERGING_PALETTES];

export function getPreset(id: string | undefined): PalettePreset | undefined {
  return ALL_PALETTES.find((p) => p.id === id);
}

/** Resolves a chart's final color list: a custom palette wins if set, else the named preset, else the default. */
export function resolvePalette(paletteId: string | undefined, custom: string[] | undefined): string[] {
  if (paletteId === "custom" && custom && custom.length > 0) return custom;
  return getPreset(paletteId)?.colors ?? CATEGORICAL_PALETTES[0].colors;
}

/** Resolves a sequential/diverging gradient's stop colors for heatmap-style charts. */
export function resolveSequentialColors(paletteId: string | undefined): string[] {
  return getPreset(paletteId)?.colors ?? SEQUENTIAL_PALETTES[0].colors;
}
