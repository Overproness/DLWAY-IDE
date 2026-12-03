// Covering parts of a picture, for ./regions.ts: the picture is drawn on a canvas as it is, and again with a patch of the grid painted over in the picture's own
// average colour (a neutral patch, which is less of a feature than a black square would be), each as a PNG the encoder can read like any file. It needs a browser (a
// canvas, and the decoder that reads the picture's file); ./pictureHead.ts takes this as a seam so the method around it is tested without one.
//
// The copy is drawn at most MAX_SIDE pixels on its long side: the encoder shrinks a picture to a couple of hundred pixels anyway, and a large photograph would make
// every one of dozens of PNGs slow to write. The untouched reading is made the same way, so it is the same picture the covered ones are compared with, to the pixel.

import { patchBox, type Reading } from "./regions";

export const MAX_SIDE = 512;

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
interface Surface {
  context: Context;
  toBlob: () => Promise<Blob>;
}

function surface(width: number, height: number): Surface {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("This browser cannot draw on a canvas, which covering parts of a picture needs.");
    return { context, toBlob: () => canvas.convertToBlob({ type: "image/png" }) };
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This browser cannot draw on a canvas, which covering parts of a picture needs.");
  return { context, toBlob: () => new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The picture could not be written out."))), "image/png")) };
}

/** The average colour of a picture, as a CSS colour: it is drawn down to one pixel, which the browser works out as the mean of the pixels it replaces. */
function averageColour(bitmap: ImageBitmap): string {
  const { context } = surface(1, 1);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${g}, ${b})`;
}

/** One PNG for each reading: the picture as it is (a null reading), or with that patch of the grid painted over. In the same order as `readings`. */
export async function occludeReadings(picture: Blob, grid: number, readings: readonly Reading[], signal?: AbortSignal): Promise<Blob[]> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(picture);
  } catch {
    throw new Error("That file could not be opened as a picture. Choose a PNG, JPEG, WebP or GIF.");
  }
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const { context, toBlob } = surface(width, height);
    const fill = averageColour(bitmap);
    const out: Blob[] = [];
    for (const reading of readings) {
      if (signal?.aborted) throw new DOMException("Cancelled.", "AbortError");
      context.clearRect(0, 0, width, height);
      context.drawImage(bitmap, 0, 0, width, height);
      if (reading) {
        // A patch's edges are grid lines, each at its rounded position, so patches line up with the cells the map shows them as, to the pixel.
        const box = patchBox(reading, grid);
        const [left, top] = [Math.round(box.left * width), Math.round(box.top * height)];
        const [right, bottom] = [Math.round((box.left + box.width) * width), Math.round((box.top + box.height) * height)];
        context.fillStyle = fill;
        context.fillRect(left, top, right - left, bottom - top);
      }
      out.push(await toBlob());
    }
    return out;
  } finally {
    bitmap.close();
  }
}
