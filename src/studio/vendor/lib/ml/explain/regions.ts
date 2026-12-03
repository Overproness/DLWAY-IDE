// Explaining a head on a picture encoder, by region. SHAP and permutation importance work on the columns of a table; a head tuned on an encoder reads one picture, so the useful
// question is "which parts of the picture made it answer that?". The method is occlusion, the plainest there is: cover part of the picture, ask again, and see how far the answer
// moves. A region whose covering makes the chance of the class fall pushed toward it; one whose covering makes it rise pushed against it.
//
// The picture is cut into a grid of equal cells, and a patch PATCH cells wide and tall is slid over it one cell at a time, covering each position in turn. A cell's effect is the average
// of the effects of the patches that covered it, so the map is as fine as the grid and as sure as a patch is big. Covering one cell alone was tried first and moved nothing: an object that
// fills several cells is still there, almost whole, when one of them is hidden, and the encoder reads the rest. A grid of n by n is (n − PATCH + 1)² patches and one more reading of the
// picture as it is.
//
// This is not Grad-CAM and not SHAP. The effects do not add up to the answer (two clues that each carry it, an ear on each side of a face, show less than they should, since the other is
// still there), and a map made of patches is blurred by their size. A picture is cropped to a square by the encoder; a region it crops away shows no effect at all, and the screen says so.
// What it gives in return is cheap, needs nothing but the model's own answers, and is easy to check by eye.
//
// Pure: the model is reached through `score`, which turns readings of the picture into the head's raw outputs. ./pictureHead.ts supplies the real one.

import { answerReader, NUMBER_TARGET } from "./answers";

/** Cells on a side that can be asked for. More cells are a finer map and a longer wait: every position of the patch is another reading through the encoder. */
export const GRID_SIZES = [4, 6, 8] as const;
export const DEFAULT_GRID = 6;
/** How many cells wide and tall the covered patch is. */
export const PATCH = 2;

export interface Cell {
  /** From the top, 0-based. */
  row: number;
  /** From the left, 0-based. */
  col: number;
}

/** A covered patch: the cell at its top left, and it takes PATCH cells across and down from there. */
export type Patch = Cell;

/** What `score` is asked to read: the picture as it is (null), or the picture with a patch covered. */
export type Reading = Patch | null;

export interface RegionEffect extends Cell {
  /** The chance of the explained class with the picture as it is, less the chance with the patches over this cell covered, averaged. Above 0: the region pushed toward the class. */
  effect: number;
}

export interface RegionExplanation {
  method: "occlusion";
  /** Cells on a side. */
  grid: number;
  /** The class the effects are about. */
  positiveClass: string;
  classNames: string[];
  /** Set for a head that predicts a number: effects, probabilities and prediction are then the number itself. */
  output?: "number";
  /** The head's answer for the whole picture, one chance per class. */
  probabilities: number[];
  /** The class the head gave the whole picture. */
  predicted: string;
  /** The chance of `positiveClass` for the whole picture. */
  prediction: number;
  /** Every cell, row by row. */
  cells: RegionEffect[];
}

export interface ExplainRegionsInput {
  classNames: string[];
  grid?: number;
  /** The class to explain. The one the head gave the whole picture when omitted: "why did it say that?". */
  positiveClass?: string;
  /** "number" for a head that predicts a number: effects are changes in it. */
  output?: "number";
  /** The head's raw output for each reading, in order. Called once: the untouched picture first, then each patch covered in turn, row by row. */
  score: (readings: Reading[]) => Promise<number[][]>;
  signal?: AbortSignal;
}

/** Every cell of a grid, row by row. */
export function gridCells(grid: number): Cell[] {
  return Array.from({ length: grid * grid }, (_, index) => ({ row: Math.floor(index / grid), col: index % grid }));
}

/** Every position the patch takes on a grid, row by row: the cells it can have at its top left. */
export function patches(grid: number): Patch[] {
  const across = grid - PATCH + 1;
  return Array.from({ length: across * across }, (_, index) => ({ row: Math.floor(index / across), col: index % across }));
}

/** How many times the picture is read for a grid: once as it is, and once for each position of the patch. */
export function readingCount(grid: number): number {
  return patches(grid).length + 1;
}

/** Where a patch is, as a fraction of the picture: its left and top edges and its size, each from 0 to 1. Cells are equal, so a patch at the last position ends exactly at the edge. */
export function patchBox(patch: Patch, grid: number): { left: number; top: number; width: number; height: number } {
  return { left: patch.col / grid, top: patch.row / grid, width: PATCH / grid, height: PATCH / grid };
}

/** A cell, said in words a person can find on the picture: "top left", "middle", "bottom right". */
export function regionName(cell: Cell, grid: number): string {
  const third = (index: number) => Math.min(2, Math.floor(((index + 0.5) / grid) * 3));
  const vertical = ["top", "middle", "bottom"][third(cell.row)];
  const horizontal = ["left", "centre", "right"][third(cell.col)];
  if (vertical === "middle" && horizontal === "centre") return "centre";
  if (vertical === "middle") return horizontal;
  if (horizontal === "centre") return vertical;
  return `${vertical} ${horizontal}`;
}

export async function explainRegions(input: ExplainRegionsInput): Promise<RegionExplanation> {
  const grid = input.grid ?? DEFAULT_GRID;
  if (!(GRID_SIZES as readonly number[]).includes(grid)) throw new Error(`A grid of ${grid} cells on a side is not offered: choose ${GRID_SIZES.join(", ")}.`);
  const reader = answerReader(input.classNames, input.output);
  if (input.output !== "number" && input.positiveClass !== undefined && !input.classNames.includes(input.positiveClass)) throw new Error(`The model has no class "${input.positiveClass}".`);
  if (input.signal?.aborted) throw new DOMException("Cancelled.", "AbortError");

  const covered = patches(grid);
  const rows = await input.score([null, ...covered]);
  if (rows.length !== covered.length + 1) throw new Error(`The model answered ${rows.length} time(s) for ${covered.length + 1} reading(s) of the picture.`);
  if (!rows.every(reader.fits)) throw new Error(`The model gave ${rows[0]?.length ?? 0} output value(s) per picture, but it records ${reader.classNames.length} classes.`);
  const decoded = rows.map(reader.decode);

  const whole = decoded[0];
  const positiveClass = input.output === "number" ? NUMBER_TARGET : (input.positiveClass ?? whole.label);
  const column = reader.classNames.indexOf(positiveClass);
  const prediction = whole.probabilities[column];

  // Each patch's effect goes to every cell it covered; a cell's effect is the mean of those.
  const sum = new Float64Array(grid * grid);
  const count = new Uint16Array(grid * grid);
  covered.forEach((patch, index) => {
    const effect = prediction - decoded[index + 1].probabilities[column];
    for (let row = patch.row; row < patch.row + PATCH; row++) {
      for (let col = patch.col; col < patch.col + PATCH; col++) {
        sum[row * grid + col] += effect;
        count[row * grid + col]++;
      }
    }
  });
  return {
    method: "occlusion",
    grid,
    positiveClass,
    classNames: reader.classNames,
    ...(input.output ? { output: input.output } : {}),
    probabilities: whole.probabilities,
    predicted: whole.label,
    prediction,
    cells: gridCells(grid).map((cell, index) => ({ ...cell, effect: sum[index] / count[index] })),
  };
}

/** The regions that mattered most, by how far they moved the answer either way. */
export function strongestRegions(explanation: Pick<RegionExplanation, "cells">, count = 5): RegionEffect[] {
  return [...explanation.cells].sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect)).slice(0, count);
}
