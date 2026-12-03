// Mathematical morphology on grey or binary pictures: erode, dilate, open, close, gradient, top-hat and black-hat, with
// OpenCV's structuring elements (cv2.getStructuringElement). Pixels outside the picture are ignored, as OpenCV's default does.

import { assertGray, type Raster } from "./image";

export type KernelShape = "rect" | "ellipse" | "cross";

export interface Kernel {
  rows: number;
  cols: number;
  /** 1 where the element covers a pixel; row-major. */
  data: Uint8Array;
}

/** cv2.getStructuringElement. The anchor is the centre. */
export function structuringElement(shape: KernelShape, cols: number, rows = cols): Kernel {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) throw new Error("The kernel size must be a whole number, 1 or more.");
  const data = new Uint8Array(rows * cols);
  const r = rows >> 1;
  const c = cols >> 1;
  if (shape === "rect") data.fill(1);
  else if (shape === "cross") {
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (y === r || x === c) data[y * cols + x] = 1;
  } else {
    const invR2 = r > 0 ? 1 / (r * r) : 0;
    for (let y = 0; y < rows; y++) {
      const dy = y - r;
      let from = 0;
      let to = 0;
      if (Math.abs(dy) <= r) {
        const dx = Math.round(c * Math.sqrt((r * r - dy * dy) * invR2));
        from = Math.max(c - dx, 0);
        to = Math.min(c + dx + 1, cols);
      }
      for (let x = from; x < to; x++) data[y * cols + x] = 1;
    }
  }
  return { rows, cols, data };
}

function rank(image: Raster, kernel: Kernel, pick: "min" | "max"): Raster {
  assertGray(image, "Morphology");
  const { width, height } = image;
  const ay = kernel.rows >> 1;
  const ax = kernel.cols >> 1;
  const out = new Uint8ClampedArray(width * height);
  const offsets: [number, number][] = [];
  for (let ky = 0; ky < kernel.rows; ky++) for (let kx = 0; kx < kernel.cols; kx++) if (kernel.data[ky * kernel.cols + kx]) offsets.push([ky - ay, kx - ax]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let best = pick === "min" ? 255 : 0;
      for (const [dy, dx] of offsets) {
        const yy = y + dy;
        const xx = x + dx;
        if (yy < 0 || yy >= height || xx < 0 || xx >= width) continue;
        const v = image.data[yy * width + xx];
        if (pick === "min" ? v < best : v > best) best = v;
      }
      out[y * width + x] = best;
    }
  }
  return { width, height, channels: 1, data: out };
}

export type MorphOp = "erode" | "dilate" | "open" | "close" | "gradient" | "tophat" | "blackhat";

export const MORPH_OPS: readonly MorphOp[] = ["erode", "dilate", "open", "close", "gradient", "tophat", "blackhat"];

function repeat(image: Raster, times: number, step: (p: Raster) => Raster): Raster {
  let current = image;
  for (let i = 0; i < times; i++) current = step(current);
  return current;
}

function subtract(a: Raster, b: Raster): Raster {
  const out = new Uint8ClampedArray(a.data.length);
  for (let i = 0; i < out.length; i++) out[i] = a.data[i] - b.data[i];
  return { ...a, data: out };
}

/** Applies one morphological operation `iterations` times (cv2.erode, dilate and morphologyEx). */
export function morphology(image: Raster, op: MorphOp, kernel: Kernel, iterations = 1): Raster {
  assertGray(image, "Morphology");
  const erode = (p: Raster) => repeat(p, iterations, (q) => rank(q, kernel, "min"));
  const dilate = (p: Raster) => repeat(p, iterations, (q) => rank(q, kernel, "max"));
  switch (op) {
    case "erode": return erode(image);
    case "dilate": return dilate(image);
    case "open": return dilate(erode(image));
    case "close": return erode(dilate(image));
    case "gradient": return subtract(dilate(image), erode(image));
    case "tophat": return subtract(image, dilate(erode(image)));
    case "blackhat": return subtract(erode(dilate(image)), image);
  }
}
