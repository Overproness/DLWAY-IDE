// The operation stack: a list of steps (grey, blur, edges, threshold…) applied in order to a picture. One definition serves the
// PrepFlow image steps, Image Lab and the Python export, so what the student sees on screen is what runs on every image and what
// the generated OpenCV code does.

import { canny, autoCannyThresholds } from "./canny";
import { colorMask } from "./color";
import { approxPolyDP, arcLength, contourArea, drawContours, findContours, type Point } from "./contours";
import { bilateralFilter, boxBlur, gaussianBlur, laplacian, medianBlur, scharr, sobel, unsharpMask, gradientMagnitude } from "./filter";
import { brightnessContrast, clahe, equalizeHistogram, gamma, invert } from "./histogram";
import { toGray, type FloatRaster, type Raster } from "./image";
import { drawHoughCircles, drawHoughLines, houghCircles, houghLines } from "./hough";
import { morphology, structuringElement, type KernelShape, type MorphOp } from "./morphology";
import { lbpBins, lbpPicture, type LbpMethod } from "./texture";
import { adaptiveThreshold, otsuThreshold, threshold } from "./threshold";

export type VisionStep =
  | { op: "grayscale" }
  | { op: "gaussian_blur"; size: number; sigma: number }
  | { op: "box_blur"; size: number }
  | { op: "median_blur"; size: number }
  | { op: "unsharp"; size: number; sigma: number; amount: number }
  | { op: "bilateral"; diameter: number; sigmaColor: number; sigmaSpace: number }
  | { op: "sobel"; direction: "magnitude" | "x" | "y"; size: 3 | 5; gain: number }
  | { op: "scharr"; direction: "magnitude" | "x" | "y"; gain: number }
  | { op: "laplacian"; gain: number }
  | { op: "canny"; low: number; high: number; l2: boolean; auto: boolean }
  | { op: "threshold"; mode: "binary" | "binary_inv" | "otsu" | "otsu_inv"; value: number }
  | { op: "adaptive_threshold"; method: "mean" | "gaussian"; blockSize: number; c: number; invert: boolean }
  | { op: "morphology"; kind: MorphOp; shape: KernelShape; size: number; iterations: number }
  | { op: "equalize" }
  | { op: "lbp"; points: number; radius: number; method: LbpMethod }
  | { op: "contours"; mode: "external" | "all"; minArea: number; simplify: number }
  | { op: "hough_lines"; threshold: number; thetaDegrees: number }
  | { op: "hough_circles"; minDist: number; cannyHigh: number; accumulator: number; minRadius: number; maxRadius: number }
  | { op: "clahe"; clipLimit: number; tiles: number }
  | { op: "brightness_contrast"; alpha: number; beta: number }
  | { op: "gamma"; value: number }
  | { op: "invert" }
  | { op: "color_mask"; hue: [number, number]; saturation: [number, number]; value: [number, number] };

export type VisionOp = VisionStep["op"];

export interface ParamSpec {
  key: string;
  label: string;
  type: "number" | "select" | "boolean";
  min?: number;
  max?: number;
  step?: number;
  /** Odd whole numbers only (kernel sizes). */
  odd?: boolean;
  options?: { value: string | number; label: string }[];
  help?: string;
}

export interface OperationInfo {
  op: VisionOp;
  label: string;
  group: "Colour" | "Blur" | "Edges" | "Threshold" | "Shapes" | "Contrast";
  description: string;
  defaults: VisionStep;
  params: ParamSpec[];
  /** The OpenCV call(s) it stands for, shown next to the control. */
  opencv: string;
}

const KERNEL_SHAPES = [{ value: "rect", label: "Rectangle" }, { value: "ellipse", label: "Ellipse" }, { value: "cross", label: "Cross" }];
const DIRECTIONS = [{ value: "magnitude", label: "Both directions (strength)" }, { value: "x", label: "Left–right changes (vertical edges)" }, { value: "y", label: "Up–down changes (horizontal edges)" }];

export const OPERATIONS: readonly OperationInfo[] = [
  { op: "grayscale", label: "Grey", group: "Colour", description: "Drops colour and keeps brightness. Most of the steps below work on grey.", defaults: { op: "grayscale" }, params: [], opencv: "cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)" },
  { op: "color_mask", label: "Colour mask", group: "Colour", description: "Keeps the pixels inside a range of hue, saturation and value as white. Hue runs 0–179 (red is near 0 and 179).", defaults: { op: "color_mask", hue: [35, 85], saturation: [60, 255], value: [40, 255] }, params: [], opencv: "cv2.inRange(cv2.cvtColor(img, cv2.COLOR_RGB2HSV), lower, upper)" },
  { op: "gaussian_blur", label: "Gaussian blur", group: "Blur", description: "Smooths noise before looking for edges. A bigger size or sigma blurs more.", defaults: { op: "gaussian_blur", size: 5, sigma: 0 }, params: [{ key: "size", label: "Size (odd)", type: "number", min: 1, max: 31, step: 2, odd: true }, { key: "sigma", label: "Sigma (0 = from size)", type: "number", min: 0, max: 10, step: 0.1 }], opencv: "cv2.GaussianBlur(img, (size, size), sigma)" },
  { op: "box_blur", label: "Box blur", group: "Blur", description: "Replaces each pixel with the mean of its neighbourhood.", defaults: { op: "box_blur", size: 5 }, params: [{ key: "size", label: "Size (odd)", type: "number", min: 1, max: 31, step: 2, odd: true }], opencv: "cv2.blur(img, (size, size))" },
  { op: "median_blur", label: "Median blur", group: "Blur", description: "Replaces each pixel with the median of its neighbourhood. Removes salt-and-pepper noise and keeps edges sharp.", defaults: { op: "median_blur", size: 5 }, params: [{ key: "size", label: "Size (odd)", type: "number", min: 3, max: 31, step: 2, odd: true }], opencv: "cv2.medianBlur(img, size)" },
  { op: "unsharp", label: "Sharpen", group: "Blur", description: "Adds back the difference from a blurred copy, which makes edges crisper.", defaults: { op: "unsharp", size: 5, sigma: 1.5, amount: 1 }, params: [{ key: "size", label: "Blur size (odd)", type: "number", min: 3, max: 31, step: 2, odd: true }, { key: "sigma", label: "Blur sigma", type: "number", min: 0.1, max: 10, step: 0.1 }, { key: "amount", label: "Amount", type: "number", min: 0, max: 5, step: 0.1 }], opencv: "cv2.addWeighted(img, 1 + amount, blurred, -amount, 0)" },
  { op: "bilateral", label: "Edge-keeping blur", group: "Blur", description: "Smooths flat areas and leaves edges sharp: a pixel is averaged only with neighbours that are close in place and close in brightness. Slower than the other blurs.", defaults: { op: "bilateral", diameter: 9, sigmaColor: 75, sigmaSpace: 75 }, params: [{ key: "diameter", label: "Size (odd)", type: "number", min: 3, max: 25, step: 2, odd: true, help: "How far each pixel looks for neighbours. Bigger is slower." }, { key: "sigmaColor", label: "Colour tolerance", type: "number", min: 1, max: 250, step: 1, help: "How different in brightness a neighbour may be and still count. Larger lets edges blur." }, { key: "sigmaSpace", label: "Distance tolerance", type: "number", min: 1, max: 250, step: 1, help: "How quickly a neighbour's weight fades with distance." }], opencv: "cv2.bilateralFilter(img, d, sigmaColor, sigmaSpace)" },
  { op: "lbp", label: "Texture (local binary patterns)", group: "Edges", description: "Replaces each pixel with a code for how its neighbours compare with it (brighter or darker, round a small circle). Flat, edge and corner textures get different codes, and the share of each code is a descriptor a classical model can learn from.", defaults: { op: "lbp", points: 8, radius: 1, method: "uniform" }, params: [{ key: "points", label: "Neighbours", type: "number", min: 2, max: 16, step: 1, help: "How many points on the circle are compared with the centre." }, { key: "radius", label: "Circle radius (pixels)", type: "number", min: 1, max: 8, step: 1 }, { key: "method", label: "Kind of pattern", type: "select", options: [{ value: "uniform", label: "Uniform (few codes, the usual choice)" }, { value: "ror", label: "Rotation invariant" }, { value: "default", label: "Every pattern" }] }], opencv: "skimage.feature.local_binary_pattern(img, P, R, method)" },
  { op: "sobel", label: "Sobel edges", group: "Edges", description: "Measures how fast brightness changes, in x, in y or both. Bright means a strong edge.", defaults: { op: "sobel", direction: "magnitude", size: 3, gain: 0.25 }, params: [{ key: "direction", label: "Direction", type: "select", options: DIRECTIONS }, { key: "size", label: "Kernel size", type: "select", options: [{ value: 3, label: "3 × 3" }, { value: 5, label: "5 × 5" }] }, { key: "gain", label: "Brightness gain", type: "number", min: 0.01, max: 4, step: 0.01 }], opencv: "cv2.Sobel(gray, cv2.CV_32F, dx, dy, ksize=size)" },
  { op: "scharr", label: "Scharr edges", group: "Edges", description: "A more accurate 3 × 3 version of Sobel.", defaults: { op: "scharr", direction: "magnitude", gain: 0.0625 }, params: [{ key: "direction", label: "Direction", type: "select", options: DIRECTIONS }, { key: "gain", label: "Brightness gain", type: "number", min: 0.005, max: 1, step: 0.005 }], opencv: "cv2.Scharr(gray, cv2.CV_32F, dx, dy)" },
  { op: "laplacian", label: "Laplacian edges", group: "Edges", description: "Responds to brightness changes in every direction. Also the basis of the blur check: a sharp picture has a high Laplacian variance.", defaults: { op: "laplacian", gain: 1 }, params: [{ key: "gain", label: "Brightness gain", type: "number", min: 0.05, max: 8, step: 0.05 }], opencv: "cv2.Laplacian(gray, cv2.CV_32F, ksize=1)" },
  { op: "canny", label: "Canny edges", group: "Edges", description: "Thin, connected edges: gradients, then thinning to one pixel, then keeping weak edges only when they touch strong ones.", defaults: { op: "canny", low: 50, high: 150, l2: false, auto: false }, params: [{ key: "auto", label: "Choose thresholds automatically", type: "boolean", help: "Uses 0.66 and 1.33 times the median brightness." }, { key: "low", label: "Low threshold", type: "number", min: 0, max: 500, step: 1 }, { key: "high", label: "High threshold", type: "number", min: 0, max: 1000, step: 1 }, { key: "l2", label: "Exact gradient length (L2)", type: "boolean" }], opencv: "cv2.Canny(gray, low, high, L2gradient=l2)" },
  { op: "threshold", label: "Threshold", group: "Threshold", description: "Turns grey into black and white at one brightness. Otsu picks the value for you.", defaults: { op: "threshold", mode: "otsu", value: 128 }, params: [{ key: "mode", label: "Mode", type: "select", options: [{ value: "binary", label: "White above the value" }, { value: "binary_inv", label: "White below the value" }, { value: "otsu", label: "Otsu (automatic), white above" }, { value: "otsu_inv", label: "Otsu (automatic), white below" }] }, { key: "value", label: "Value", type: "number", min: 0, max: 255, step: 1 }], opencv: "cv2.threshold(gray, value, 255, cv2.THRESH_BINARY [+ cv2.THRESH_OTSU])" },
  { op: "adaptive_threshold", label: "Adaptive threshold", group: "Threshold", description: "Compares each pixel with its own neighbourhood, so uneven lighting does not ruin the result.", defaults: { op: "adaptive_threshold", method: "gaussian", blockSize: 11, c: 2, invert: false }, params: [{ key: "method", label: "Neighbourhood mean", type: "select", options: [{ value: "mean", label: "Plain mean" }, { value: "gaussian", label: "Gaussian-weighted" }] }, { key: "blockSize", label: "Neighbourhood size (odd)", type: "number", min: 3, max: 99, step: 2, odd: true }, { key: "c", label: "Subtract", type: "number", min: -30, max: 30, step: 1 }, { key: "invert", label: "White below", type: "boolean" }], opencv: "cv2.adaptiveThreshold(gray, 255, method, cv2.THRESH_BINARY, blockSize, C)" },
  { op: "contours", label: "Outlines (contour tracing)", group: "Shapes", description: "Follows the border of every white shape and draws it white on black. Use it on a black-and-white picture (after a threshold, a colour mask or Canny): every pixel above 0 counts as shape.", defaults: { op: "contours", mode: "external", minArea: 0, simplify: 0 }, params: [{ key: "mode", label: "Which outlines", type: "select", options: [{ value: "external", label: "Outer outlines only" }, { value: "all", label: "Outer outlines and holes" }] }, { key: "minArea", label: "Smallest area to keep (pixels)", type: "number", min: 0, max: 100000, step: 1, help: "The area inside the outline. A thin line has area 0, so leave this at 0 to keep lines." }, { key: "simplify", label: "Simplify (% of the outline's length)", type: "number", min: 0, max: 20, step: 0.5, help: "Straightens the outline into fewer corners. 0 keeps every turn; 2 is the usual value for telling triangles, squares and circles apart." }], opencv: "cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)" },
  { op: "hough_lines", label: "Straight lines (Hough)", group: "Shapes", description: "Finds the straight lines in an edge picture (use it after Canny) and draws them white on black. A line needs more edge pixels than the threshold to count.", defaults: { op: "hough_lines", threshold: 40, thetaDegrees: 1 }, params: [{ key: "threshold", label: "Votes needed", type: "number", min: 1, max: 1000, step: 1, help: "Edge pixels that must lie on a line for it to count. Lower finds more lines." }, { key: "thetaDegrees", label: "Angle step (degrees)", type: "number", min: 0.1, max: 10, step: 0.1 }], opencv: "cv2.HoughLines(edges, 1, theta, threshold)" },
  { op: "hough_circles", label: "Circles (Hough)", group: "Shapes", description: "Finds circles in a grey picture and draws their outlines white on black. Edges vote along their gradient for where a centre could be; the best-voted points that are far enough apart are the circles.", defaults: { op: "hough_circles", minDist: 20, cannyHigh: 100, accumulator: 25, minRadius: 5, maxRadius: 60 }, params: [{ key: "minDist", label: "Least distance between centres", type: "number", min: 1, max: 500, step: 1 }, { key: "cannyHigh", label: "Edge strength (Canny high)", type: "number", min: 2, max: 500, step: 1, help: "The edge finder inside; the low threshold is half." }, { key: "accumulator", label: "Votes needed", type: "number", min: 1, max: 1000, step: 1, help: "Lower finds more circles, and partial ones." }, { key: "minRadius", label: "Smallest radius", type: "number", min: 0, max: 500, step: 1 }, { key: "maxRadius", label: "Largest radius", type: "number", min: 1, max: 500, step: 1 }], opencv: "cv2.HoughCircles(img, cv2.HOUGH_GRADIENT, 1, minDist, param1=high, param2=votes)" },
  { op: "morphology", label: "Morphology", group: "Shapes", description: "Grows, shrinks, opens or closes white regions. Opening removes specks; closing fills small holes.", defaults: { op: "morphology", kind: "open", shape: "ellipse", size: 3, iterations: 1 }, params: [{ key: "kind", label: "Operation", type: "select", options: [{ value: "erode", label: "Erode (shrink)" }, { value: "dilate", label: "Dilate (grow)" }, { value: "open", label: "Open (remove specks)" }, { value: "close", label: "Close (fill holes)" }, { value: "gradient", label: "Outline" }, { value: "tophat", label: "Top-hat (small bright things)" }, { value: "blackhat", label: "Black-hat (small dark things)" }] }, { key: "shape", label: "Shape", type: "select", options: KERNEL_SHAPES }, { key: "size", label: "Size (odd)", type: "number", min: 1, max: 31, step: 2, odd: true }, { key: "iterations", label: "Repeat", type: "number", min: 1, max: 10, step: 1 }], opencv: "cv2.morphologyEx(img, op, cv2.getStructuringElement(shape, (size, size)), iterations=n)" },
  { op: "equalize", label: "Equalise contrast", group: "Contrast", description: "Spreads brightness over the whole range, which brings out detail in dull pictures.", defaults: { op: "equalize" }, params: [], opencv: "cv2.equalizeHist(gray)" },
  { op: "clahe", label: "Local contrast (CLAHE)", group: "Contrast", description: "Equalises contrast tile by tile and caps how much any tile is stretched, so detail in shadows and highlights shows without blowing up noise.", defaults: { op: "clahe", clipLimit: 2, tiles: 8 }, params: [{ key: "clipLimit", label: "Limit", type: "number", min: 1, max: 40, step: 0.5, help: "How much any tile's contrast may be stretched. Higher is stronger and noisier." }, { key: "tiles", label: "Tiles across", type: "number", min: 1, max: 16, step: 1, help: "The picture is cut into this many tiles in each direction." }], opencv: "cv2.createCLAHE(clipLimit, (tiles, tiles)).apply(gray)" },
  { op: "brightness_contrast", label: "Brightness and contrast", group: "Contrast", description: "out = contrast × pixel + brightness.", defaults: { op: "brightness_contrast", alpha: 1.2, beta: 10 }, params: [{ key: "alpha", label: "Contrast (×)", type: "number", min: 0, max: 4, step: 0.05 }, { key: "beta", label: "Brightness (+)", type: "number", min: -255, max: 255, step: 1 }], opencv: "cv2.convertScaleAbs(img, alpha=alpha, beta=beta)" },
  { op: "gamma", label: "Gamma", group: "Contrast", description: "Above 1 brightens shadows, below 1 darkens them.", defaults: { op: "gamma", value: 1.5 }, params: [{ key: "value", label: "Gamma", type: "number", min: 0.1, max: 5, step: 0.05 }], opencv: "cv2.LUT(img, table)" },
  { op: "invert", label: "Invert", group: "Contrast", description: "Swaps light and dark.", defaults: { op: "invert" }, params: [], opencv: "cv2.bitwise_not(img)" },
];

export const OPERATION_BY_ID: Readonly<Record<string, OperationInfo>> = Object.fromEntries(OPERATIONS.map((o) => [o.op, o]));

export function defaultStep(op: VisionOp): VisionStep {
  return structuredClone(OPERATION_BY_ID[op].defaults);
}

/** Why a step cannot run, in plain words, or null. */
export function stepProblem(step: VisionStep): string | null {
  const odd = (n: number, min: number, what: string) => (!Number.isInteger(n) || n < min || n % 2 === 0 ? `${what} must be an odd whole number, ${min} or more.` : null);
  switch (step.op) {
    case "gaussian_blur":
      return odd(step.size, 1, "The blur size") ?? (step.sigma < 0 ? "Sigma cannot be negative." : null);
    case "box_blur":
      return odd(step.size, 1, "The blur size");
    case "median_blur":
      return odd(step.size, 3, "The median size");
    case "unsharp":
      return odd(step.size, 3, "The blur size") ?? (step.sigma <= 0 ? "Sigma must be above 0." : null);
    case "bilateral":
      return odd(step.diameter, 3, "The size") ?? (step.sigmaColor > 0 && step.sigmaSpace > 0 ? null : "Both tolerances must be above 0.");
    case "clahe":
      return step.clipLimit > 0 && Number.isInteger(step.tiles) && step.tiles >= 1 ? null : "The limit must be above 0 and the tiles a whole number, 1 or more.";
    case "lbp":
      return !Number.isInteger(step.points) || step.points < 2 || step.points > 16 ? "Use from 2 to 16 neighbours." : step.radius > 0 && step.radius <= 8 ? null : "The radius must be above 0 and at most 8.";
    case "contours":
      return step.minArea >= 0 && step.simplify >= 0 && step.simplify <= 20 ? null : "The smallest area cannot be negative, and the simplification runs from 0 to 20 %.";
    case "hough_lines":
      return step.threshold >= 1 && step.thetaDegrees > 0 && step.thetaDegrees <= 10 ? null : "Ask for at least 1 vote, and an angle step above 0 and at most 10 degrees.";
    case "hough_circles":
      return step.minDist > 0 && step.cannyHigh >= 2 && step.accumulator >= 1 && step.maxRadius > step.minRadius && step.minRadius >= 0 ? null : "The least distance must be above 0, the edge strength at least 2, the votes at least 1, and the largest radius above the smallest.";
    case "sobel":
      return step.size === 3 || step.size === 5 ? null : "Sobel works with a kernel size of 3 or 5.";
    case "adaptive_threshold":
      return odd(step.blockSize, 3, "The neighbourhood size");
    case "morphology":
      return odd(step.size, 1, "The size") ?? (!Number.isInteger(step.iterations) || step.iterations < 1 ? "Repeat must be a whole number, 1 or more." : null);
    case "gamma":
      return step.value > 0 ? null : "Gamma must be above 0.";
    case "canny":
      return step.auto || (step.low >= 0 && step.high >= step.low) ? null : "The high threshold must not be below the low one.";
    default:
      return null;
  }
}

function absScaled(values: FloatRaster, gain: number): Raster {
  const out = new Uint8ClampedArray(values.data.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.abs(values.data[i]) * gain;
  return { width: values.width, height: values.height, channels: 1, data: out };
}

function gradientPicture(direction: "magnitude" | "x" | "y", compute: (d: "x" | "y") => FloatRaster, gain: number): Raster {
  if (direction === "magnitude") return absScaled(gradientMagnitude(compute("x"), compute("y")), gain);
  return absScaled(compute(direction), gain);
}

/** The outlines a contours step keeps: traced, then those enclosing less than the smallest area dropped, then each simplified when asked. */
export function outlinesOf(image: Raster, step: Extract<VisionStep, { op: "contours" }>): Point[][] {
  const kept = findContours(toGray(image), step.mode === "all" ? "list" : "external", "simple").contours.map((c) => c.points).filter((points) => contourArea(points) >= step.minArea);
  return step.simplify > 0 ? kept.map((points) => approxPolyDP(points, (step.simplify / 100) * arcLength(points, true), true)) : kept;
}

/** Applies one step. Steps that need grey convert a colour picture first; the result may be grey or colour. */
export function applyStep(image: Raster, step: VisionStep): Raster {
  const problem = stepProblem(step);
  if (problem) throw new Error(problem);
  switch (step.op) {
    case "grayscale": return toGray(image);
    case "gaussian_blur": return gaussianBlur(image, step.size, step.sigma);
    case "box_blur": return boxBlur(image, step.size);
    case "median_blur": return medianBlur(image, step.size);
    case "unsharp": return unsharpMask(image, step.size, step.sigma, step.amount);
    case "bilateral": return bilateralFilter(image, step.diameter, step.sigmaColor, step.sigmaSpace);
    case "sobel": {
      const g = toGray(image);
      return gradientPicture(step.direction, (d) => sobel(g, d, step.size), step.gain);
    }
    case "scharr": {
      const g = toGray(image);
      return gradientPicture(step.direction, (d) => scharr(g, d), step.gain);
    }
    case "laplacian": return absScaled(laplacian(toGray(image)), step.gain);
    case "canny": {
      const g = toGray(image);
      const t = step.auto ? autoCannyThresholds(g) : { low: step.low, high: step.high };
      return canny(g, { ...t, l2: step.l2 });
    }
    case "threshold": {
      const g = toGray(image);
      if (step.mode === "otsu" || step.mode === "otsu_inv") return threshold(g, otsuThreshold(g), step.mode === "otsu" ? "binary" : "binary_inv");
      return threshold(g, step.value, step.mode);
    }
    case "adaptive_threshold": return adaptiveThreshold(toGray(image), step.method, step.blockSize, step.c, step.invert);
    case "morphology": return morphology(toGray(image), step.kind, structuringElement(step.shape, step.size), step.iterations);
    case "lbp": return lbpPicture(toGray(image), step.points, step.radius, step.method);
    case "contours": return drawContours(image.width, image.height, outlinesOf(image, step));
    case "hough_lines": {
      const g = toGray(image);
      return drawHoughLines(g.width, g.height, houghLines(g, 1, (step.thetaDegrees * Math.PI) / 180, step.threshold));
    }
    case "hough_circles": {
      const g = toGray(image);
      return drawHoughCircles(g.width, g.height, houghCircles(g, { dp: 1, minDist: step.minDist, cannyHigh: step.cannyHigh, accumulatorThreshold: step.accumulator, minRadius: step.minRadius, maxRadius: step.maxRadius }));
    }
    case "equalize": return equalizeHistogram(toGray(image));
    case "clahe": return clahe(toGray(image), step.clipLimit, step.tiles);
    case "brightness_contrast": return brightnessContrast(image, step.alpha, step.beta);
    case "gamma": return gamma(image, step.value);
    case "invert": return invert(image);
    case "color_mask": {
      if (image.channels !== 4) throw new Error("A colour mask needs a colour picture, before any grey step.");
      return colorMask(image, { hue: step.hue, saturation: step.saturation, value: step.value });
    }
  }
}

export function applyStack(image: Raster, steps: readonly VisionStep[]): Raster {
  let current = image;
  for (const step of steps) current = applyStep(current, step);
  return current;
}

/** Python that does the same to a picture held as `img` (RGB) with OpenCV, one list entry per line. */
export function toOpenCvPython(steps: readonly VisionStep[]): string[] {
  const lines: string[] = ["import cv2", "import numpy as np", ""];
  let isGray = false;
  const needGray = () => {
    if (!isGray) {
      lines.push("img = cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)");
      isGray = true;
    }
  };
  const abs = (name: string, gain: number) => lines.push(`img = cv2.convertScaleAbs(${name}, alpha=${gain})`);
  for (const step of steps) {
    switch (step.op) {
      case "grayscale": needGray(); break;
      case "gaussian_blur": lines.push(`img = cv2.GaussianBlur(img, (${step.size}, ${step.size}), ${step.sigma})`); break;
      case "box_blur": lines.push(`img = cv2.blur(img, (${step.size}, ${step.size}))`); break;
      case "median_blur": lines.push(`img = cv2.medianBlur(img, ${step.size})`); break;
      case "bilateral": lines.push(`img = cv2.bilateralFilter(img, ${step.diameter}, ${step.sigmaColor}, ${step.sigmaSpace})`); break;
      case "unsharp":
        lines.push(`blurred = cv2.GaussianBlur(img, (${step.size}, ${step.size}), ${step.sigma})`, `img = cv2.addWeighted(img, ${1 + step.amount}, blurred, ${-step.amount}, 0)`);
        break;
      case "sobel":
        needGray();
        if (step.direction === "magnitude") lines.push(`gx = cv2.Sobel(img, cv2.CV_32F, 1, 0, ksize=${step.size})`, `gy = cv2.Sobel(img, cv2.CV_32F, 0, 1, ksize=${step.size})`, "magnitude = cv2.magnitude(gx, gy)");
        else lines.push(`magnitude = cv2.Sobel(img, cv2.CV_32F, ${step.direction === "x" ? "1, 0" : "0, 1"}, ksize=${step.size})`);
        abs("magnitude", step.gain);
        break;
      case "scharr":
        needGray();
        if (step.direction === "magnitude") lines.push("gx = cv2.Scharr(img, cv2.CV_32F, 1, 0)", "gy = cv2.Scharr(img, cv2.CV_32F, 0, 1)", "magnitude = cv2.magnitude(gx, gy)");
        else lines.push(`magnitude = cv2.Scharr(img, cv2.CV_32F, ${step.direction === "x" ? "1, 0" : "0, 1"})`);
        abs("magnitude", step.gain);
        break;
      case "laplacian":
        needGray();
        lines.push("edges = cv2.Laplacian(img, cv2.CV_32F, ksize=1)");
        abs("edges", step.gain);
        break;
      case "canny":
        needGray();
        if (step.auto) lines.push("median = float(np.median(img))", "low, high = int(max(0, 0.66 * median)), int(min(255, 1.33 * median))");
        else lines.push(`low, high = ${step.low}, ${step.high}`);
        lines.push(`img = cv2.Canny(img, low, high, L2gradient=${step.l2 ? "True" : "False"})`);
        break;
      case "threshold":
        needGray();
        if (step.mode === "otsu" || step.mode === "otsu_inv") lines.push(`_, img = cv2.threshold(img, 0, 255, cv2.THRESH_${step.mode === "otsu" ? "BINARY" : "BINARY_INV"} + cv2.THRESH_OTSU)`);
        else lines.push(`_, img = cv2.threshold(img, ${step.value}, 255, cv2.THRESH_${step.mode === "binary" ? "BINARY" : "BINARY_INV"})`);
        break;
      case "adaptive_threshold":
        needGray();
        lines.push(`img = cv2.adaptiveThreshold(img, 255, cv2.ADAPTIVE_THRESH_${step.method === "mean" ? "MEAN" : "GAUSSIAN"}_C, cv2.THRESH_BINARY${step.invert ? "_INV" : ""}, ${step.blockSize}, ${step.c})`);
        break;
      case "morphology":
        needGray();
        lines.push(`kernel = cv2.getStructuringElement(cv2.MORPH_${step.shape.toUpperCase()}, (${step.size}, ${step.size}))`);
        lines.push(step.kind === "erode" ? `img = cv2.erode(img, kernel, iterations=${step.iterations})` : step.kind === "dilate" ? `img = cv2.dilate(img, kernel, iterations=${step.iterations})` : `img = cv2.morphologyEx(img, cv2.MORPH_${step.kind.toUpperCase()}, kernel, iterations=${step.iterations})`);
        break;
      case "lbp":
        needGray();
        lines.push("from skimage.feature import local_binary_pattern", `codes = local_binary_pattern(img, ${step.points}, ${step.radius}, "${step.method}")`, `img = (codes / ${lbpBins(step.points, step.method) - 1} * 255).astype("uint8")`);
        break;
      case "contours":
        needGray();
        lines.push(`found, _ = cv2.findContours(img, cv2.RETR_${step.mode === "all" ? "LIST" : "EXTERNAL"}, cv2.CHAIN_APPROX_SIMPLE)`, `found = [c for c in found if cv2.contourArea(c) >= ${step.minArea}]`);
        if (step.simplify > 0) lines.push(`found = [cv2.approxPolyDP(c, ${step.simplify / 100} * cv2.arcLength(c, True), True) for c in found]`);
        lines.push("canvas = np.zeros_like(img)", "cv2.drawContours(canvas, found, -1, 255, 1)", "img = canvas");
        break;
      case "hough_lines":
        needGray();
        lines.push(`found = cv2.HoughLines(img, 1, np.pi * ${step.thetaDegrees} / 180, ${step.threshold})`, "canvas = np.zeros_like(img)", "for rho, theta in (found[:, 0] if found is not None else []):", "    a, b = np.cos(theta), np.sin(theta)", "    x0, y0 = a * rho, b * rho", "    cv2.line(canvas, (int(x0 - 2000 * b), int(y0 + 2000 * a)), (int(x0 + 2000 * b), int(y0 - 2000 * a)), 255, 1)", "img = canvas");
        break;
      case "hough_circles":
        needGray();
        lines.push(`found = cv2.HoughCircles(img, cv2.HOUGH_GRADIENT, 1, ${step.minDist}, param1=${step.cannyHigh}, param2=${step.accumulator}, minRadius=${step.minRadius}, maxRadius=${step.maxRadius})`, "canvas = np.zeros_like(img)", "for x, y, r in (found[0] if found is not None else []):", "    cv2.circle(canvas, (int(x), int(y)), int(r), 255, 1)", "img = canvas");
        break;
      case "equalize": needGray(); lines.push("img = cv2.equalizeHist(img)"); break;
      case "clahe": needGray(); lines.push(`img = cv2.createCLAHE(clipLimit=${step.clipLimit}, tileGridSize=(${step.tiles}, ${step.tiles})).apply(img)`); break;
      case "brightness_contrast": lines.push(`img = cv2.convertScaleAbs(img, alpha=${step.alpha}, beta=${step.beta})`); break;
      case "gamma": lines.push(`table = (255 * (np.arange(256) / 255) ** (1 / ${step.value})).astype("uint8")`, "img = cv2.LUT(img, table)"); break;
      case "invert": lines.push("img = cv2.bitwise_not(img)"); break;
      case "color_mask":
        lines.push("hsv = cv2.cvtColor(img, cv2.COLOR_RGB2HSV)", `lower = np.array([${step.hue[0]}, ${step.saturation[0]}, ${step.value[0]}])`, `upper = np.array([${step.hue[1]}, ${step.saturation[1]}, ${step.value[1]}])`, "img = cv2.inRange(hsv, lower, upper)");
        isGray = true;
        break;
    }
  }
  return lines;
}
