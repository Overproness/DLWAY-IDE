// dashboard/chartGenerators/shared/colorVision.ts
// Accessibility preview — transforms a resolved hex palette to simulate how
// it looks under a color-vision deficiency, or converts it to grayscale.
// Applied once at generation time (not runtime), so every chart type gets it
// for free via the same paletteSnippet() injection point, no per-generator work.
import type { ColorVisionMode } from "../../types";

// Standard Brettel/Viénot-style CVD simulation matrices (sRGB-linear approx,
// applied directly to sRGB for a reasonable approximation without a full
// color-management pipeline).
const CVD_MATRICES: Record<string, number[]> = {
  deuteranomaly: [0.8, 0.2, 0, 0.258, 0.742, 0, 0, 0.142, 0.858],
  protanomaly: [0.817, 0.183, 0, 0.333, 0.667, 0, 0, 0.125, 0.875],
  tritanomaly: [0.967, 0.033, 0, 0, 0.733, 0.267, 0, 0.183, 0.817],
};

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const num = parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[r, g, b].map((v) => clamp(v).toString(16).padStart(2, "0")).join("")}`;
}

function applyMatrix(hex: string, m: number[]): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(
    r * m[0] + g * m[1] + b * m[2],
    r * m[3] + g * m[4] + b * m[5],
    r * m[6] + g * m[7] + b * m[8],
  );
}

function toGrayscale(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  const l = 0.299 * r + 0.587 * g + 0.114 * b;
  return rgbToHex(l, l, l);
}

/** Transforms every color in a palette to simulate the given color-vision mode. */
export function simulateColorVision(colors: string[], mode: ColorVisionMode | undefined): string[] {
  if (!mode || mode === "normal") return colors;
  if (mode === "grayscale") return colors.map(toGrayscale);
  const matrix = CVD_MATRICES[mode];
  if (!matrix) return colors;
  return colors.map((c) => applyMatrix(c, matrix));
}
