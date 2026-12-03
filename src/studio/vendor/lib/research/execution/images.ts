// A Data Hub dataset of pictures bound for a browser run (M9, §4.4): each picture read at the model's input size and kept as its pixels, so the run reads exactly what was bound.
// Pictures are resized to the input size (the binding says from what size), greyed the way PIL's "L" mode does for a one-channel model, and held as bytes in the project's data
// file, which is limited like every bound dataset. A split without validation rows gives a tenth of its training rows to validation, drawn per class with a fixed seed, and the
// binding says so.

import { RESEARCH_LIMITS } from "../limits";

export interface PictureShape {
  height: number;
  width: number;
  channels: 1 | 3;
}

/** The model input as pictures, for a browser model (height, width, channels). Throws for a shape that is not one. */
export function pictureShape(inputShape: readonly number[]): PictureShape {
  const [height, width, channels] = inputShape;
  if (inputShape.length !== 3 || (channels !== 1 && channels !== 3) || !(height > 0 && width > 0)) throw new Error(`Pictures bind to a model whose input is height × width × 1 or 3; this one is [${inputShape.join(", ")}].`);
  return { height, width, channels };
}

/** RGBA pixels of a picture drawn at width × height, and the size it had. Null when it cannot be read. */
export type DecodePicture = (ref: string, width: number, height: number) => Promise<{ rgba: Uint8ClampedArray; sourceWidth: number; sourceHeight: number } | null>;

export const decodeInBrowser: DecodePicture = async (ref, width, height) => {
  const { resolveMediaRef } = await import("@/lib/dataHub/mediaStore");
  const blob = await resolveMediaRef(ref);
  if (!blob) return null;
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, width, height);
    return { rgba: context.getImageData(0, 0, width, height).data, sourceWidth: bitmap.width, sourceHeight: bitmap.height };
  } finally {
    bitmap.close();
  }
};

/** The model's channels from RGBA: grey by PIL's weights, or red, green, blue. */
export function toChannels(rgba: Uint8ClampedArray, channels: 1 | 3): Uint8Array {
  const pixels = rgba.length / 4;
  const out = new Uint8Array(pixels * channels);
  for (let i = 0; i < pixels; i++) {
    const [r, g, b] = [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]];
    if (channels === 1) out[i] = Math.round((r * 299 + g * 587 + b * 114) / 1000);
    else out.set([r, g, b], i * 3);
  }
  return out;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const SPLITS: Record<string, "train" | "validation" | "test"> = { train: "train", val: "validation", valid: "validation", validation: "validation", test: "test" };
const CARVE = 0.1;
const CARVE_SEED = 42;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface BoundPictures {
  rows: Record<string, string>[];
  classes: string[];
  /** True when the data says which rows are for what. */
  split: boolean;
  /** How the pictures were prepared, for the binding's record and the person. */
  notes: string[];
}

/** The rows of a picture table as the browser runner reads them: pixels, label and split. */
export async function bindPictureRows(records: readonly Record<string, unknown>[], headers: readonly string[], shape: PictureShape, options: { decode?: DecodePicture; onProgress?: (done: number, total: number) => void } = {}): Promise<BoundPictures> {
  if (!headers.includes("media_ref") || !headers.includes("label")) throw new Error('A picture dataset has a "media_ref" and a "label" column. Make a picture table in Data Hub first.');
  const labelled = records.filter((record) => String(record.label ?? "") !== "");
  const dropped = records.length - labelled.length;
  if (!labelled.length) throw new Error("No picture has a label.");
  const bytesPerRow = Math.ceil((shape.height * shape.width * shape.channels) / 3) * 4 + 48;
  const most = Math.floor((RESEARCH_LIMITS.artifactBytes * 0.97) / bytesPerRow);
  if (labelled.length > most || labelled.length > 100_000) throw new Error(`${labelled.length.toLocaleString()} pictures at ${shape.width} × ${shape.height} do not fit a browser binding (about ${Math.min(most, 100_000).toLocaleString()} do). Take a sample of the dataset in Data Hub, or run natively on image folders.`);

  const splitHeader = headers.includes("split") && labelled.some((record) => String(record.split ?? "") !== "") ? "split" : null;
  const splits: ("train" | "validation" | "test" | null)[] = labelled.map((record) => {
    if (!splitHeader) return null;
    const value = SPLITS[String(record[splitHeader] ?? "").trim().toLowerCase()];
    if (!value) throw new Error(`The split column has "${String(record[splitHeader] ?? "")}"; it says train, validation (or val) or test.`);
    return value;
  });
  const notes: string[] = [];
  if (dropped) notes.push(`${dropped.toLocaleString()} picture(s) without a label were left out.`);
  if (splitHeader && !splits.includes("validation")) {
    const random = mulberry32(CARVE_SEED);
    const byClass = new Map<string, number[]>();
    labelled.forEach((record, i) => splits[i] === "train" && byClass.set(String(record.label), [...(byClass.get(String(record.label)) ?? []), i]));
    let moved = 0;
    for (const indices of byClass.values()) {
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [indices[i], indices[j]] = [indices[j], indices[i]];
      }
      const take = indices.length > 1 ? Math.max(1, Math.round(indices.length * CARVE)) : 0;
      for (const index of indices.slice(0, take)) splits[index] = "validation";
      moved += take;
    }
    notes.push(`The data has no validation rows: ${moved.toLocaleString()} training pictures (a tenth of each class, seed ${CARVE_SEED}) are used for validation. This is DLWAY's choice, not the paper's.`);
  }

  const decode = options.decode ?? decodeInBrowser;
  const rows: Record<string, string>[] = [];
  const sizes = new Set<string>();
  let unreadable = 0;
  for (let i = 0; i < labelled.length; i++) {
    const record = labelled[i];
    const picture = await decode(String(record.media_ref), shape.width, shape.height);
    if (!picture) {
      unreadable++;
      continue;
    }
    sizes.add(`${picture.sourceWidth} × ${picture.sourceHeight}`);
    rows.push({ __pixels: base64(toChannels(picture.rgba, shape.channels)), label: String(record.label), ...(splits[i] ? { split: splits[i]! } : {}) });
    if ((i + 1) % 200 === 0) options.onProgress?.(i + 1, labelled.length);
  }
  if (unreadable) throw new Error(`${unreadable.toLocaleString()} picture(s) could not be read from this browser's storage, so the dataset is not complete. Import it again.`);
  const resized = [...sizes].filter((size) => size !== `${shape.width} × ${shape.height}`);
  if (resized.length) notes.push(`Resized to ${shape.width} × ${shape.height} from ${resized.length > 3 ? `${resized.length} sizes` : resized.join(", ")}.`);
  if (shape.channels === 1) notes.push("Read in grey (PIL's weights).");
  // The class order is read from the training rows when the data says which they are: a label only in test rows is not learnt from them.
  const from = splitHeader ? rows.filter((row) => row.split === "train") : rows;
  const classes = [...new Set(from.map((row) => row.label))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return { rows, classes, split: !!splitHeader, notes };
}
