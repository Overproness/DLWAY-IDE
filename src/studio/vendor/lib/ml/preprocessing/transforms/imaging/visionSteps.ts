// The computer-vision steps of PrepFlow: blur, edges (Sobel, Scharr, Laplacian, Canny), threshold, morphology, contrast, colour mask,
// and a step that only measures. Each reads the pictures of one column, runs lib/vision on them (checked against OpenCV), and can
// write the result as a new picture column, over the original, and/or as numbers a model can learn from: how much of the picture is
// edge, how many objects, how sharp. Image Lab builds the same steps with sliders and shows the OpenCV code for them.

import { applyStep, stepProblem, type VisionStep } from "@/lib/vision/pipeline";
import { IMAGE_FEATURES, IMAGE_FEATURE_LABELS, OUTLINE_FEATURES, imageFeatures, isOutlineFeature, type ImageFeature } from "@/lib/vision/features";
import type { Raster } from "@/lib/vision/image";
import type { CellValue, Column, ColumnType, ParamsFieldSchema, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { readPicture, writePicture } from "./visionIO";

type Params = Record<string, unknown>;

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);
const bool = (v: unknown, fallback = false): boolean => (typeof v === "boolean" ? v : fallback);
const first = (v: unknown): string => (Array.isArray(v) ? text(v[0]) : text(v));
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : typeof v === "string" && v !== "" ? [v] : []);

const IMAGE_COLUMN: ParamsFieldSchema = { type: "columns", label: "Image column", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1, description: "The column that holds the pictures: files imported with a folder of images, or the camera source's pictures." };

const featureParams = (): Record<string, ParamsFieldSchema> => ({
  features: { type: "multiselect", label: "Also measure (numbers for a model)", enum: [...IMAGE_FEATURES], default: [], options: IMAGE_FEATURES.map((f) => ({ value: f, label: IMAGE_FEATURE_LABELS[f] })), description: "Add a number column for each choice, measured on the picture this step produces. For an edge map, the share of white pixels is the edge density. A classical model can learn from these without a neural network." },
  minObjectArea: { type: "number", label: "Smallest object to count (pixels)", minimum: 1, default: 20, advanced: true, visibleWhen: { field: "features", in: ["object_count", "largest_object_fraction", ...OUTLINE_FEATURES] }, description: "White regions smaller than this many pixels are treated as noise and not counted as objects." },
});

const outputParams = (suffix: string): Record<string, ParamsFieldSchema> => ({
  output: { type: "select", label: "Result", enum: ["new", "replace", "numbers"], default: "new", options: [{ value: "new", label: "Add a new picture column" }, { value: "replace", label: "Replace the pictures" }, { value: "numbers", label: "Only add the measured numbers" }], description: "Keep the originals and add the processed pictures beside them, replace the originals, or leave the pictures alone and add only the numbers measured on the result." },
  outputColumn: { type: "string", label: "New column name", default: suffix, allowNewColumn: true, visibleWhen: { field: "output", in: ["new"] }, description: "The name of the column that holds the processed pictures." },
  ...featureParams(),
});

interface VisionDefinition {
  id: string;
  name: string;
  description: string;
  suffix: string;
  params: Record<string, ParamsFieldSchema>;
  required?: string[];
  /** The step in lib/vision the settings stand for, or null when the step only measures. */
  toStep: (p: Params) => VisionStep | null;
  validateParams?: (p: Params) => string | null;
  summary: (p: Params) => string;
  /** Which measured numbers are read from the picture going in rather than the one the step makes. */
  measureInput?: (feature: ImageFeature, p: Params) => boolean;
}

export function featuresOf(p: Params): ImageFeature[] {
  return list(p.features).filter((f): f is ImageFeature => (IMAGE_FEATURES as readonly string[]).includes(f));
}

/** The columns an image step adds for a measured feature (histogram_8 is eight columns). */
export function featureColumnNames(base: string, features: readonly ImageFeature[]): string[] {
  const widths: Record<string, number> = { histogram_8: 8, lbp_10: 10, hog_36: 36 };
  return features.flatMap((f) => (widths[f] ? Array.from({ length: widths[f] }, (_, i) => `${base}_${f}_${i}`) : [`${base}_${f}`]));
}

function registerVisionStep(def: VisionDefinition): void {
  const tool: Transform<Params, Record<string, never>> = {
    id: def.id,
    name: def.name,
    category: "imaging",
    priority: 7,
    description: def.description,
    workerRequired: true,
    trainingOnly: false,
    paramsSchema: { properties: { column: IMAGE_COLUMN, ...def.params, ...(def.suffix ? outputParams(def.suffix) : {}) }, required: ["column", ...(def.required ?? [])] },
    validateParams: (p) => {
      if (!first(p.column)) return "Choose the image column.";
      const own = def.validateParams?.(p);
      if (own) return own;
      const step = def.toStep(p);
      if (step === null) return featuresOf(p).length === 0 ? "Choose at least one number to measure." : null;
      return stepProblem(step);
    },
    fit: () => ({}),
    // The pictures are read and written through the browser's canvas, so the work is in transformAsync. Here the table is only checked.
    transform(df, p): TransformResult {
      const column = first(p.column);
      if (!df.columns.some((c) => c.name === column)) return { df, diagnostics: [`Column "${column}" not found`] };
      return { df, diagnostics: [`${def.summary(p)}: the pictures are processed in the browser when the flow runs.`] };
    },
    fitTransform(df, p) {
      return { result: this.transform(df, p, {}), state: {} };
    },
    async transformAsync(df, p): Promise<TransformResult> {
      const problem = this.validateParams?.(p);
      if (problem) throw new Error(problem);
      const columnName = first(p.column);
      const source = df.columns.find((c) => c.name === columnName);
      if (!source) return { df, diagnostics: [`Column "${columnName}" not found`] };
      const step = def.toStep(p);
      // A step that only measures leaves the pictures alone, whatever "Result" says.
      const placing = step ? text(p.output, "new") : "numbers";
      const features = featuresOf(p);
      const base = placing === "new" ? text(p.outputColumn, def.suffix) || def.suffix : columnName;
      const names = featureColumnNames(base, features);
      const measured = new Map<string, CellValue[]>(names.map((n) => [n, []]));
      const pictures: CellValue[] = [];
      let failed = 0;
      for (const cell of source.values) {
        const raster = typeof cell === "string" && cell ? await readPicture(cell) : null;
        if (!raster) {
          if (typeof cell === "string" && cell) failed++;
          pictures.push(null);
          for (const values of measured.values()) values.push(null);
          continue;
        }
        const result: Raster = step ? applyStep(raster, step) : raster;
        if (features.length > 0) {
          const options = { minObjectArea: num(p.minObjectArea, 20), whiteAbove: num(p.whiteAbove, 127) };
          const fromInput = step && def.measureInput ? features.filter((f) => def.measureInput!(f, p)) : [];
          const numbers = { ...imageFeatures(result, features.filter((f) => !fromInput.includes(f)), options), ...(fromInput.length > 0 ? imageFeatures(raster, fromInput, options) : {}) };
          for (const n of names) measured.get(n)!.push(numbers[n.slice(base.length + 1)] ?? null);
        }
        pictures.push(step && placing !== "numbers" ? await writePicture(result, `prepflow-${def.id}`) : null);
      }
      const columns = [...df.columns];
      if (step && placing !== "numbers") {
        const col: Column = { name: base, type: "string" as ColumnType, values: pictures };
        const existing = columns.findIndex((c) => c.name === base);
        if (existing >= 0) columns[existing] = col;
        else columns.splice(columns.findIndex((c) => c.name === columnName) + 1, 0, col);
      }
      let at = columns.findIndex((c) => c.name === (placing === "new" ? base : columnName));
      for (const n of names) {
        const col: Column = { name: n, type: "float64", values: measured.get(n)! };
        const existing = columns.findIndex((c) => c.name === n);
        if (existing >= 0) columns[existing] = col;
        else columns.splice(++at, 0, col);
      }
      const done = source.values.filter((v) => typeof v === "string" && v).length - failed;
      return {
        df: { ...df, columns },
        diagnostics: [
          `${def.summary(p)}: ${done} picture${done === 1 ? "" : "s"}${names.length ? `, ${names.length} measured column${names.length === 1 ? "" : "s"}` : ""}.`,
          ...(failed ? [`${failed} picture${failed === 1 ? "" : "s"} could not be read and were left empty.`] : []),
        ],
      };
    },
    async fitAsync(df, p) {
      const result = await this.transformAsync!(df, p, {});
      return { result, state: {} };
    },
  };
  registerTransform(tool);
}

const KERNEL_SHAPES = [{ value: "rect", label: "Rectangle" }, { value: "ellipse", label: "Ellipse" }, { value: "cross", label: "Cross" }];

registerVisionStep({
  id: "image-blur",
  name: "Blur or sharpen images",
  description: "Smooth pictures before looking for edges: a Gaussian or box blur, a median (best against speckle), or sharpen to make edges crisper.",
  suffix: "blurred",
  params: {
    method: { type: "select", label: "Method", enum: ["gaussian", "box", "median", "bilateral", "sharpen"], default: "gaussian", options: [{ value: "gaussian", label: "Gaussian blur" }, { value: "box", label: "Box blur (plain average)" }, { value: "median", label: "Median blur (removes speckle)" }, { value: "bilateral", label: "Edge-keeping blur (smooths, keeps edges)" }, { value: "sharpen", label: "Sharpen" }], description: "Gaussian is the usual first step before edge detection; median removes salt-and-pepper noise without softening edges." },
    size: { type: "number", label: "Size (odd number of pixels)", minimum: 1, maximum: 31, default: 5, description: "How wide the neighbourhood is. Bigger blurs more. Must be odd." },
    sigma: { type: "number", label: "Sigma (0 = from the size)", minimum: 0, maximum: 10, default: 0, visibleWhen: { field: "method", in: ["gaussian", "sharpen"] }, description: "How quickly a Gaussian blur fades with distance. 0 picks a value from the size, as OpenCV does." },
    sigmaColor: { type: "number", label: "Colour tolerance", minimum: 1, maximum: 250, default: 75, visibleWhen: { field: "method", in: ["bilateral"] }, description: "How different in brightness a neighbour may be and still be averaged in. Larger lets edges blur." },
    sigmaSpace: { type: "number", label: "Distance tolerance", minimum: 1, maximum: 250, default: 75, visibleWhen: { field: "method", in: ["bilateral"] }, description: "How quickly a neighbour's weight fades with distance." },
    amount: { type: "number", label: "Sharpen amount", minimum: 0, maximum: 5, default: 1, visibleWhen: { field: "method", in: ["sharpen"] }, description: "How strongly the difference from the blurred copy is added back." },
  },
  toStep: (p) => {
    const method = text(p.method, "gaussian");
    const size = num(p.size, 5);
    if (method === "box") return { op: "box_blur", size };
    if (method === "median") return { op: "median_blur", size };
    if (method === "bilateral") return { op: "bilateral", diameter: size, sigmaColor: num(p.sigmaColor, 75), sigmaSpace: num(p.sigmaSpace, 75) };
    if (method === "sharpen") return { op: "unsharp", size, sigma: num(p.sigma, 0) || 1.5, amount: num(p.amount, 1) };
    return { op: "gaussian_blur", size, sigma: num(p.sigma, 0) };
  },
  summary: (p) => ({ gaussian: "Gaussian blur", box: "Box blur", median: "Median blur", bilateral: "Edge-keeping blur", sharpen: "Sharpen" })[text(p.method, "gaussian")] ?? "Blur",
});

registerVisionStep({
  id: "image-edges",
  name: "Detect edges",
  description: "Find where brightness changes sharply: Canny (thin, connected edges: the classic), Sobel or Scharr (the strength of change), or Laplacian. The result is an edge picture, and the share of edge pixels can be measured as a number.",
  suffix: "edges",
  params: {
    method: { type: "select", label: "Method", enum: ["canny", "sobel", "scharr", "laplacian"], default: "canny", options: [{ value: "canny", label: "Canny (thin connected edges)" }, { value: "sobel", label: "Sobel (strength of change)" }, { value: "scharr", label: "Scharr (more accurate Sobel)" }, { value: "laplacian", label: "Laplacian (change in any direction)" }], description: "Canny gives clean one-pixel edges; the others give a grey picture where brighter means a stronger edge." },
    auto: { type: "boolean", label: "Choose Canny thresholds automatically", default: false, visibleWhen: { field: "method", in: ["canny"] }, description: "Uses 0.66 and 1.33 times the median brightness as the low and high thresholds, a common rule of thumb." },
    low: { type: "number", label: "Canny low threshold", minimum: 0, maximum: 500, default: 50, visibleWhen: { field: "method", in: ["canny"] }, description: "Edges weaker than this are dropped. Edges between the two thresholds are kept only when they touch a strong edge." },
    high: { type: "number", label: "Canny high threshold", minimum: 0, maximum: 1000, default: 150, visibleWhen: { field: "method", in: ["canny"] }, description: "Edges stronger than this are certain. A common choice is two to three times the low threshold." },
    l2: { type: "boolean", label: "Exact gradient length (L2)", default: false, advanced: true, visibleWhen: { field: "method", in: ["canny"] }, description: "Measure the edge strength as the true length of the gradient rather than the sum of its parts. Slightly slower and rounder." },
    direction: { type: "select", label: "Direction", enum: ["magnitude", "x", "y"], default: "magnitude", visibleWhen: { field: "method", in: ["sobel", "scharr"] }, options: [{ value: "magnitude", label: "Both directions (strength)" }, { value: "x", label: "Left–right changes (vertical edges)" }, { value: "y", label: "Up–down changes (horizontal edges)" }], description: "Which way brightness has to change to count." },
    gain: { type: "number", label: "Brightness gain", minimum: 0.005, maximum: 8, default: 0.25, visibleWhen: { field: "method", in: ["sobel", "scharr", "laplacian"] }, description: "Multiplies the edge strength so the picture is visible. Stronger edges are clipped at white." },
  },
  toStep: (p) => {
    const method = text(p.method, "canny");
    if (method === "sobel") return { op: "sobel", direction: text(p.direction, "magnitude") as "magnitude", size: 3, gain: num(p.gain, 0.25) };
    if (method === "scharr") return { op: "scharr", direction: text(p.direction, "magnitude") as "magnitude", gain: num(p.gain, 0.0625) };
    if (method === "laplacian") return { op: "laplacian", gain: num(p.gain, 1) };
    return { op: "canny", low: num(p.low, 50), high: num(p.high, 150), l2: bool(p.l2), auto: bool(p.auto) };
  },
  summary: (p) => ({ canny: "Canny edges", sobel: "Sobel edges", scharr: "Scharr edges", laplacian: "Laplacian edges" })[text(p.method, "canny")] ?? "Edges",
});

registerVisionStep({
  id: "image-threshold",
  name: "Threshold images (black and white)",
  description: "Turn each picture into black and white: white where it is brighter than a value you choose, a value found automatically (Otsu), or brighter than its own neighbourhood (adaptive, for uneven lighting).",
  suffix: "binary",
  params: {
    mode: { type: "select", label: "How", enum: ["fixed", "otsu", "adaptive_mean", "adaptive_gaussian"], default: "otsu", options: [{ value: "fixed", label: "A brightness value I choose" }, { value: "otsu", label: "Otsu (found automatically)" }, { value: "adaptive_mean", label: "Adaptive: against the local average" }, { value: "adaptive_gaussian", label: "Adaptive: against the local weighted average" }], description: "A fixed value is simplest; Otsu finds the best split for each picture; adaptive thresholds cope with shadows and uneven light." },
    value: { type: "number", label: "Brightness value (0–255)", minimum: 0, maximum: 255, default: 128, visibleWhen: { field: "mode", in: ["fixed"] }, description: "Pixels brighter than this become white." },
    blockSize: { type: "number", label: "Neighbourhood size (odd)", minimum: 3, maximum: 99, default: 11, visibleWhen: { field: "mode", in: ["adaptive_mean", "adaptive_gaussian"] }, description: "How wide the area is whose average each pixel is compared with. Must be odd." },
    c: { type: "number", label: "Subtract from the average", minimum: -30, maximum: 30, default: 2, visibleWhen: { field: "mode", in: ["adaptive_mean", "adaptive_gaussian"] }, description: "A pixel must be this much brighter than its neighbourhood's average to turn white." },
    invert: { type: "boolean", label: "White for the dark parts instead", default: false, description: "Swap the result: white where the picture is darker than the threshold, for dark objects on a light background." },
  },
  toStep: (p) => {
    const mode = text(p.mode, "otsu");
    const invert = bool(p.invert);
    if (mode === "adaptive_mean" || mode === "adaptive_gaussian") return { op: "adaptive_threshold", method: mode === "adaptive_mean" ? "mean" : "gaussian", blockSize: num(p.blockSize, 11), c: num(p.c, 2), invert };
    if (mode === "fixed") return { op: "threshold", mode: invert ? "binary_inv" : "binary", value: num(p.value, 128) };
    return { op: "threshold", mode: invert ? "otsu_inv" : "otsu", value: 0 };
  },
  summary: (p) => ({ fixed: "Fixed threshold", otsu: "Otsu threshold", adaptive_mean: "Adaptive threshold (mean)", adaptive_gaussian: "Adaptive threshold (Gaussian)" })[text(p.mode, "otsu")] ?? "Threshold",
});

registerVisionStep({
  id: "image-morphology",
  name: "Grow, shrink and clean shapes",
  description: "Work on the white shapes of a black-and-white picture: erode shrinks them, dilate grows them, open removes specks, close fills small holes, outline draws their edges.",
  suffix: "cleaned",
  params: {
    kind: { type: "select", label: "Operation", enum: ["open", "close", "erode", "dilate", "gradient", "tophat", "blackhat"], default: "open", options: [{ value: "open", label: "Open (remove specks)" }, { value: "close", label: "Close (fill small holes)" }, { value: "erode", label: "Erode (shrink)" }, { value: "dilate", label: "Dilate (grow)" }, { value: "gradient", label: "Outline" }, { value: "tophat", label: "Top-hat (small bright things)" }, { value: "blackhat", label: "Black-hat (small dark things)" }], description: "Opening and closing are the two you use most: open to get rid of noise, close to join broken shapes." },
    shape: { type: "select", label: "Shape of the brush", enum: ["rect", "ellipse", "cross"], default: "ellipse", options: KERNEL_SHAPES, description: "The little shape that is moved over the picture. An ellipse treats all directions alike." },
    size: { type: "number", label: "Size (odd number of pixels)", minimum: 1, maximum: 31, default: 3, description: "How large the brush is. Bigger removes or fills larger things. Must be odd." },
    iterations: { type: "number", label: "Repeat", minimum: 1, maximum: 10, default: 1, description: "How many times the operation is applied." },
  },
  toStep: (p) => ({ op: "morphology", kind: text(p.kind, "open") as "open", shape: text(p.shape, "ellipse") as "ellipse", size: num(p.size, 3), iterations: num(p.iterations, 1) }),
  summary: (p) => `Morphology: ${text(p.kind, "open")}`,
});

registerVisionStep({
  id: "image-contrast",
  name: "Grey, contrast and brightness",
  description: "Prepare pictures for the steps that follow: convert to grey, equalise the contrast of a dull picture, change brightness and contrast, apply gamma, or invert light and dark.",
  suffix: "adjusted",
  params: {
    method: { type: "select", label: "Method", enum: ["grayscale", "equalize", "clahe", "brightness_contrast", "gamma", "invert"], default: "grayscale", options: [{ value: "grayscale", label: "Convert to grey" }, { value: "equalize", label: "Equalise contrast (histogram)" }, { value: "clahe", label: "Local contrast (CLAHE: by tile, limited)" }, { value: "brightness_contrast", label: "Brightness and contrast" }, { value: "gamma", label: "Gamma" }, { value: "invert", label: "Invert light and dark" }], description: "Equalising spreads brightness over the whole range, which brings out detail in dull or washed-out pictures." },
    alpha: { type: "number", label: "Contrast (×)", minimum: 0, maximum: 4, default: 1.2, visibleWhen: { field: "method", in: ["brightness_contrast"] }, description: "Every pixel is multiplied by this. Above 1 increases contrast." },
    beta: { type: "number", label: "Brightness (+)", minimum: -255, maximum: 255, default: 10, visibleWhen: { field: "method", in: ["brightness_contrast"] }, description: "Added to every pixel after multiplying. Positive brightens." },
    clipLimit: { type: "number", label: "Limit", minimum: 1, maximum: 40, default: 2, visibleWhen: { field: "method", in: ["clahe"] }, description: "How much any tile's contrast may be stretched. Higher is stronger and noisier." },
    tiles: { type: "number", label: "Tiles across", minimum: 1, maximum: 16, default: 8, visibleWhen: { field: "method", in: ["clahe"] }, description: "The picture is cut into this many tiles in each direction, each equalised on its own." },
    gamma: { type: "number", label: "Gamma", minimum: 0.1, maximum: 5, default: 1.5, visibleWhen: { field: "method", in: ["gamma"] }, description: "Above 1 brightens shadows, below 1 darkens them." },
  },
  toStep: (p) => {
    const method = text(p.method, "grayscale");
    if (method === "equalize") return { op: "equalize" };
    if (method === "clahe") return { op: "clahe", clipLimit: num(p.clipLimit, 2), tiles: num(p.tiles, 8) };
    if (method === "brightness_contrast") return { op: "brightness_contrast", alpha: num(p.alpha, 1.2), beta: num(p.beta, 10) };
    if (method === "gamma") return { op: "gamma", value: num(p.gamma, 1.5) };
    if (method === "invert") return { op: "invert" };
    return { op: "grayscale" };
  },
  summary: (p) => ({ grayscale: "Grey", equalize: "Equalised contrast", clahe: "Local contrast (CLAHE)", brightness_contrast: "Brightness and contrast", gamma: "Gamma", invert: "Inverted" })[text(p.method, "grayscale")] ?? "Contrast",
});

registerVisionStep({
  id: "image-texture",
  name: "Describe texture",
  description: "Turn each picture into its local binary pattern: a code for how every pixel compares with its neighbours, so flat areas, edges and corners look different. The share of each code, measured as numbers, describes the texture of a picture for a model that learns from a table.",
  suffix: "texture",
  params: {
    points: { type: "number", label: "Neighbours", minimum: 2, maximum: 16, default: 8, description: "How many points on a circle round each pixel are compared with it." },
    radius: { type: "number", label: "Circle radius (pixels)", minimum: 1, maximum: 8, default: 1, description: "How far from the pixel the neighbours are." },
    lbpMethod: { type: "select", label: "Kind of pattern", enum: ["uniform", "ror", "default"], default: "uniform", options: [{ value: "uniform", label: "Uniform (few codes, the usual choice)" }, { value: "ror", label: "Rotation invariant" }, { value: "default", label: "Every pattern" }], description: "Uniform keeps the patterns with at most two changes round the circle and lumps the rest together." },
  },
  toStep: (p) => ({ op: "lbp", points: num(p.points, 8), radius: num(p.radius, 1), method: text(p.lbpMethod, "uniform") as "uniform" }),
  summary: () => "Texture (local binary patterns)",
});

registerVisionStep({
  id: "image-shapes",
  name: "Find outlines, lines and circles",
  description: "Trace the outlines of white shapes (use a threshold or a colour mask first), or find straight lines (in an edge picture: use Detect edges first) or circles (in a grey picture) with the Hough transform, and draw them white on black. Measure how many shapes there are, how round or square the largest is, and more, to turn what was found into numbers.",
  suffix: "shapes",
  params: {
    method: { type: "select", label: "Find", enum: ["lines", "circles", "contours"], default: "lines", options: [{ value: "contours", label: "Outlines of shapes (contour tracing)" }, { value: "lines", label: "Straight lines (from an edge picture)" }, { value: "circles", label: "Circles" }] },
    contourMode: { type: "select", label: "Which outlines", enum: ["external", "all"], default: "external", visibleWhen: { field: "method", in: ["contours"] }, options: [{ value: "external", label: "Outer outlines only" }, { value: "all", label: "Outer outlines and holes" }] },
    minArea: { type: "number", label: "Smallest area to draw (pixels)", minimum: 0, default: 0, visibleWhen: { field: "method", in: ["contours"] }, description: "Outlines enclosing less than this are not drawn. A thin line has area 0, so leave it at 0 to keep lines." },
    simplify: { type: "number", label: "Simplify (% of the outline's length)", minimum: 0, maximum: 20, default: 0, visibleWhen: { field: "method", in: ["contours"] }, description: "Straightens each outline into fewer corners. 0 keeps every turn." },
    threshold: { type: "number", label: "Votes needed for a line", minimum: 1, maximum: 1000, default: 40, visibleWhen: { field: "method", in: ["lines"] }, description: "Edge pixels that must lie on a line for it to count. Lower finds more lines." },
    thetaDegrees: { type: "number", label: "Angle step (degrees)", minimum: 0.1, maximum: 10, default: 1, visibleWhen: { field: "method", in: ["lines"] }, description: "How finely the angle of a line is searched." },
    minDist: { type: "number", label: "Least distance between circle centres", minimum: 1, maximum: 500, default: 20, visibleWhen: { field: "method", in: ["circles"] } },
    cannyHigh: { type: "number", label: "Edge strength (Canny high threshold)", minimum: 2, maximum: 500, default: 100, visibleWhen: { field: "method", in: ["circles"] }, description: "The edge finder used inside; its low threshold is half this." },
    accumulator: { type: "number", label: "Votes needed for a circle", minimum: 1, maximum: 1000, default: 25, visibleWhen: { field: "method", in: ["circles"] }, description: "Lower finds more circles, and partial ones." },
    minRadius: { type: "number", label: "Smallest radius (pixels)", minimum: 0, maximum: 500, default: 5, visibleWhen: { field: "method", in: ["circles"] } },
    maxRadius: { type: "number", label: "Largest radius (pixels)", minimum: 1, maximum: 500, default: 60, visibleWhen: { field: "method", in: ["circles"] } },
  },
  measureInput: (feature, p) => text(p.method, "lines") === "contours" && isOutlineFeature(feature),
  toStep: (p) => {
    if (text(p.method, "lines") === "contours") return { op: "contours", mode: text(p.contourMode, "external") as "external", minArea: num(p.minArea, 0), simplify: num(p.simplify, 0) };
    if (text(p.method, "lines") === "circles") return { op: "hough_circles", minDist: num(p.minDist, 20), cannyHigh: num(p.cannyHigh, 100), accumulator: num(p.accumulator, 25), minRadius: num(p.minRadius, 5), maxRadius: num(p.maxRadius, 60) };
    return { op: "hough_lines", threshold: num(p.threshold, 40), thetaDegrees: num(p.thetaDegrees, 1) };
  },
  summary: (p) => ({ contours: "Outlines (contour tracing)", circles: "Circles (Hough)", lines: "Straight lines (Hough)" })[text(p.method, "lines")] ?? "Shapes",
});

registerVisionStep({
  id: "image-color-mask",
  name: "Pick out a colour",
  description: "Make a black-and-white picture that is white wherever the colour falls in a range you give (in hue, saturation and value). Measure what share of each picture is that colour: how green a leaf is, how much of the frame is red.",
  suffix: "mask",
  params: {
    hueLow: { type: "number", label: "Hue from (0–179)", minimum: 0, maximum: 179, default: 35, description: "Hue is the colour itself on a 0–179 wheel: red is near 0 and 179, yellow 30, green 60, cyan 90, blue 120, magenta 150." },
    hueHigh: { type: "number", label: "Hue to (0–179)", minimum: 0, maximum: 179, default: 85, description: "The end of the colour range. A start above the end wraps round through red." },
    satLow: { type: "number", label: "Saturation from (0–255)", minimum: 0, maximum: 255, default: 60, description: "How colourful a pixel must be at least. Low values accept greys and whites." },
    satHigh: { type: "number", label: "Saturation to (0–255)", minimum: 0, maximum: 255, default: 255, description: "The most colourful a pixel may be." },
    valLow: { type: "number", label: "Brightness from (0–255)", minimum: 0, maximum: 255, default: 40, description: "How bright a pixel must be at least. Raise it to ignore shadows." },
    valHigh: { type: "number", label: "Brightness to (0–255)", minimum: 0, maximum: 255, default: 255, description: "The brightest a pixel may be." },
  },
  toStep: (p) => ({ op: "color_mask", hue: [num(p.hueLow, 35), num(p.hueHigh, 85)], saturation: [num(p.satLow, 60), num(p.satHigh, 255)], value: [num(p.valLow, 40), num(p.valHigh, 255)] }),
  summary: () => "Colour mask",
});

registerVisionStep({
  id: "image-measure",
  name: "Measure images",
  description: "Describe each picture with numbers: how bright it is, how much of it is white or edge, how many objects it holds and how sharp it is. No picture is changed; the numbers become columns a model can learn from.",
  suffix: "",
  params: {
    features: { type: "multiselect", label: "Measure", enum: [...IMAGE_FEATURES], default: ["mean_intensity", "sharpness"], options: IMAGE_FEATURES.map((f) => ({ value: f, label: IMAGE_FEATURE_LABELS[f] })), description: "A column is added for each choice. White-pixel measures count pixels brighter than the level below, so run a threshold or edge step first for them to mean something." },
    whiteAbove: { type: "number", label: "Count as white above (0–255)", minimum: 0, maximum: 255, default: 127, description: "Pixels brighter than this count as white for the white-share and object measures." },
    minObjectArea: { type: "number", label: "Smallest object to count (pixels)", minimum: 1, default: 20, advanced: true, description: "White regions smaller than this many pixels are treated as noise and not counted as objects." },
  },
  toStep: () => null,
  summary: () => "Measured the pictures",
});

