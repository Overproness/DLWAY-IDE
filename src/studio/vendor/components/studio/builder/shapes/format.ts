// Writing sizes the way the canvas does: `13 × 13 × 32`, with a word for what the axes are where that is plain.

import type { Shape } from "./types";

const group = (n: number) => n.toLocaleString("en-US");

/** `13 × 13 × 32`, or `?` for an open size. */
export function formatShape(shape: Shape | null | undefined): string {
  if (!shape) return "?";
  if (shape.length === 0) return "a single number";
  return shape.map((d) => (d === null ? "?" : group(d))).join(" × ");
}

/** Without grouping, for the label on a connection: `13×13×32`. */
export function compactShape(shape: Shape | null | undefined): string {
  if (!shape) return "?";
  return shape.map((d) => (d === null ? "?" : d)).join("×");
}

/** How many numbers a shape holds, or null when a size is open. */
export function elementCount(shape: Shape): number | null {
  let total = 1;
  for (const d of shape) {
    if (d === null) return null;
    total *= d;
  }
  return total;
}

/** `a 7 × 7 grid with 64 channels` for an image-shaped tensor, `784 numbers in a row`, `10 steps of 8 numbers`. */
export function describeShape(shape: Shape): string {
  if (shape.length === 1) return shape[0] === null ? "a row of numbers" : `${group(shape[0])} ${shape[0] === 1 ? "number" : "numbers"} in a row`;
  if (shape.length === 2) return `${formatShape([shape[0]])} steps of ${formatShape([shape[1]])} numbers`;
  if (shape.length === 3) return `a ${formatShape([shape[0], shape[1]])} grid with ${formatShape([shape[2]])} ${shape[2] === 1 ? "channel" : "channels"}`;
  return formatShape(shape);
}
