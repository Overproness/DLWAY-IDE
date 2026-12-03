// What a batch of picture explanations says together (M22): the mean picture and mean map of each class, and the check that the model explained is the model that was
// evaluated. A mean map says something only when the pictures are aligned (the object in the same place and size, as digits are); the panel says so.

import type { RowPredictions } from "@/lib/ml/errors/types";
import type { ExplainedImage, ImageMethod } from "./run";

export interface ClassAverage {
  classIndex: number;
  pictures: number;
  pixels: number[][][];
  map: number[][];
}

const mean2d = (list: number[][][]) => list[0].map((row, y) => row.map((_, x) => list.reduce((sum, m) => sum + m[y][x], 0) / list.length));

const mapOf = (image: ExplainedImage, method: ImageMethod): number[][] | null => {
  const result = image.maps[method];
  return result && "map" in result ? result.map : null;
};

/** The mean picture and mean map for each explained class, most pictures first. Pictures whose map could not be made are left out. */
export function averagePerClass(images: readonly ExplainedImage[], method: ImageMethod): ClassAverage[] {
  const groups = new Map<number, { image: ExplainedImage; map: number[][] }[]>();
  for (const image of images) {
    const map = mapOf(image, method);
    if (!map) continue;
    const list = groups.get(image.explained) ?? [];
    list.push({ image, map });
    groups.set(image.explained, list);
  }
  return [...groups.entries()]
    .map(([classIndex, list]) => ({
      classIndex,
      pictures: list.length,
      pixels: list[0].image.pixels.map((row, y) => row.map((px, x) => px.map((_, k) => list.reduce((sum, item) => sum + item.image.pixels[y][x][k], 0) / list.length))),
      map: mean2d(list.map((item) => item.map)),
    }))
    .sort((a, b) => b.pictures - a.pictures || a.classIndex - b.classIndex);
}

/** What the evaluation answered for each picture, by its reference: the evaluation keeps rows by their position in the dataset version it read. */
export function evaluatedChances(records: readonly Record<string, unknown>[], predictions: RowPredictions, refs: ReadonlySet<string>): Map<string, number[]> {
  const out = new Map<string, number[]>();
  if (!predictions.scores || predictions.keyKind !== "position") return out;
  predictions.keys.forEach((key, i) => {
    const ref = records[Number(key)]?.media_ref;
    if (typeof ref !== "string" || !refs.has(ref)) return;
    const scores = predictions.scores![i];
    out.set(ref, scores.length === 1 ? [1 - scores[0], scores[0]] : [...scores]);
  });
  return out;
}

/** How far the evaluation's chance and the explainer's may differ: the evaluation keeps about three digits, and a graphics card rounds differently from the CPU. */
export const EVALUATION_TOLERANCE = 0.02;

/** Null when the explained class's chance agrees with the evaluation (or the picture was not evaluated); else both numbers, and no map should be shown. */
export function disagreement(image: ExplainedImage, evaluated: number[] | undefined): { evaluated: number; now: number } | null {
  if (!evaluated) return null;
  const before = evaluated[image.explained];
  const now = image.chances[image.explained];
  if (before === undefined || now === undefined || Math.abs(before - now) <= EVALUATION_TOLERANCE) return null;
  return { evaluated: before, now };
}
