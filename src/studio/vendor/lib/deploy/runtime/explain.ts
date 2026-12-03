// "Why?" on a published page (M22 §3.6): what in the visitor's input the answer rests on, worked out in the page by asking the model about changed copies of that input. One method for each
// kind of input, the same for every kind of model since it only asks questions:
//   - a table: SHAP over the page's fields against a typical row (each field's most common value, the median for a number): exact with up to 8 fields, else an estimate;
//   - a text: each word left out in turn;
//   - a picture: each square of a grid covered with the picture's average colour in turn.
// The typical row is made of per-column summaries the signature already carries, never of a row of the training data (D5).

import { kernelShap } from "../../ml/explain/kernelShap";
import type { ModelSignature, SignatureField } from "../signature/types";
import type { OutputResult } from "./decode";
import type { LoadedModel, PredictInput } from "./loaded";
import { readPixels, type FieldValues, type ImageSource, type PixelBytes } from "./prep";

/** A longer text is not explained: every word is another run of the model on the visitor's device. */
export const MAX_WHY_WORDS = 60;
/** A picture is covered in a grid of this many squares on a side. */
export const WHY_GRID = 6;
/** Combinations of fields tried at most, when there are too many to try them all. */
const SAMPLES = (fields: number) => 2 * fields + 256;

interface Common {
  /** The class the effects are about, or the output's name for a number. */
  about: string;
  /** The model's answer for what was entered: the chance of the class, or the number. */
  value: number;
  /** How many times the model was run. */
  readings: number;
}

export type Why =
  | (Common & { kind: "fields"; typical: number; exact: boolean; items: { name: string; label: string; entered: string; effect: number }[]; /** Fields with no typical value, which are not compared. */ leftOut: string[] })
  | (Common & { kind: "words"; words: { word: string; effect: number }[] })
  | (Common & { kind: "picture"; grid: number; /** One per square, row by row. */ effects: number[]; /** "odds" when the chance barely moved, so the effects are how far the log odds fell. */ scale?: "odds" });

export interface WhyOptions {
  /** The class the page showed (which a page's own threshold can make differ from the likeliest one). */
  label?: string;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

/** Whether a page can explain this model's answers: a table, a text or a picture in, a class or a number out. A table needs a field with a typical value to compare with. */
export function canExplain(signature: ModelSignature): boolean {
  const input = signature.input;
  const output = signature.outputs[0]?.kind;
  if (output !== "classes" && output !== "binary" && output !== "number") return false;
  if (input.kind === "tabular") return input.fields.some((field) => typicalValue(field) !== undefined);
  return input.kind === "text" || input.kind === "image" || input.kind === "encoded";
}

/** The typical value of a field: what it holds most often, else the median it starts at, else the middle of its range or its first choice. Nothing when none of these is known. */
export function typicalValue(field: SignatureField): string | number | boolean | undefined {
  if (field.typical !== undefined) return field.typical;
  if (field.default !== undefined) return field.default;
  if (field.type === "category") return field.options?.[0];
  if (field.type === "boolean") return false;
  if (field.min !== undefined && field.max !== undefined) return (field.min + field.max) / 2;
  return undefined;
}

/** A value as a person reads it: a median of 0.009999999999999998 is 0.01. */
export const readable = (value: unknown): string => (typeof value === "number" && Number.isFinite(value) ? String(Number(value.toPrecision(10))) : String(value));

/** How many runs of the model an explanation of this many fields takes. */
export const fieldReadings = (fields: number): number => (fields < 1 ? 0 : fields === 1 ? 2 : Math.min(2 ** fields - 2, SAMPLES(fields)) + 2);

interface Target {
  about: string;
  read: (result: OutputResult) => number;
}

function targetOf(first: OutputResult, label: string | undefined): Target {
  if (first.kind === "number") return { about: first.name, read: (r) => (r.kind === "number" ? r.value : Number.NaN) };
  if (first.kind === "classes" || first.kind === "binary") {
    const about = label !== undefined && label in first.scores ? label : first.label;
    return { about, read: (r) => (r.kind === "classes" || r.kind === "binary" ? r.scores[about] : Number.NaN) };
  }
  throw new Error("This model's answer is not a class or a number, so there is nothing to explain.");
}

const stopped = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new DOMException("Stopped.", "AbortError");
};

/** Explains the model's answer for one input. */
export async function explainAnswer(model: Pick<LoadedModel, "signature" | "predict">, input: PredictInput, options: WhyOptions = {}): Promise<Why> {
  const { signature } = model;
  if (!canExplain(signature)) throw new Error("This kind of model is not explained on a page.");
  const first = Object.values(await model.predict(input))[0];
  const target = targetOf(first, options.label);
  const value = target.read(first);
  let done = 1;
  let total = 1;
  const ask = async (changed: PredictInput): Promise<number> => {
    stopped(options.signal);
    const answer = target.read(Object.values(await model.predict(changed))[0]);
    done += 1;
    options.onProgress?.(done, total);
    return answer;
  };

  if (signature.input.kind === "tabular") {
    const entered = input as FieldValues;
    const used = signature.input.fields.filter((field) => typicalValue(field) !== undefined);
    if (used.length === 0) throw new Error("The model's fields have no typical values to compare with, so the answer cannot be explained here.");
    total = fieldReadings(used.length);
    const row = (present: readonly number[]): FieldValues => {
      const values: FieldValues = { ...entered };
      used.forEach((field, i) => {
        if (present[i] !== 1) values[field.name] = typicalValue(field);
      });
      return values;
    };
    const everything = used.map(() => 1);
    const shap = await kernelShap(
      async (rows) => {
        const out: number[] = [];
        // The answer for what was entered is already known.
        for (const flags of rows as number[][]) out.push(flags.every((flag) => flag === 1) ? value : await ask(row(flags)));
        return out;
      },
      [everything],
      [used.map(() => 0)],
      { samples: SAMPLES(used.length), seed: 1, signal: options.signal },
    );
    const shown = (field: SignatureField) => {
      const given = entered[field.name];
      return readable(given === undefined || given === null || given === "" ? (field.default ?? "not given") : given);
    };
    return {
      kind: "fields",
      about: target.about,
      value,
      typical: shap.base,
      exact: used.length === 1 || 2 ** used.length - 2 <= SAMPLES(used.length),
      readings: done,
      items: used.map((field, i) => ({ name: field.name, label: field.label, entered: shown(field), effect: shap.values[0][i] })),
      leftOut: signature.input.fields.filter((field) => !used.includes(field)).map((field) => field.label),
    };
  }

  if (typeof input === "string") {
    const words = input.split(/\s+/).filter(Boolean);
    if (words.length < 2) throw new Error("At least two words are needed: with one, leaving a word out leaves nothing to read.");
    if (words.length > MAX_WHY_WORDS) throw new Error(`Explaining works on texts of up to ${MAX_WHY_WORDS} words, and this one has ${words.length}.`);
    total = words.length + 1;
    const effects: { word: string; effect: number }[] = [];
    for (let i = 0; i < words.length; i++) effects.push({ word: words[i], effect: value - (await ask(words.filter((_, j) => j !== i).join(" "))) });
    return { kind: "words", about: target.about, value, words: effects, readings: done };
  }

  const pixels = await readPixels(input as ImageSource);
  const probability = first.kind !== "number";
  total = WHY_GRID * WHY_GRID + 1;
  let fine: Why | null = null;
  // Small squares first. A model that is certain may not move at all when one small square is covered, so larger ones are tried before saying nothing moved it.
  for (const grid of [WHY_GRID, ...COARSER_GRIDS]) {
    if (grid !== WHY_GRID) total += grid * grid;
    const answers: number[] = [];
    for (const covered of coveredCopies(pixels, grid)) {
      // A head on a picture encoder reads a picture file; every other picture model reads the pixels themselves.
      answers.push(await ask((signature.input.kind === "encoded" ? await asPicture(covered) : covered) as unknown as PredictInput));
    }
    const effects = answers.map((answer) => value - answer);
    const moved = effects.some((effect) => Math.abs(effect) >= (probability ? 0.005 : Math.abs(value) * 0.005 + 1e-9));
    const result: Why = { kind: "picture", about: target.about, value, grid, effects, readings: done };
    if (moved) return result;
    // A certain model keeps its chance when a part is covered; how far its confidence moved may still show in the log odds.
    if (probability) {
      const odds = answers.map((answer) => logOdds(value) - logOdds(answer));
      if (odds.some((effect) => effect > ODDS_MOVED)) return { ...result, effects: odds, scale: "odds" };
    }
    fine ??= result;
  }
  return { ...fine!, readings: done };
}

/** Grids tried, coarser each time, when covering the small squares moves nothing. */
const COARSER_GRIDS = [3, 2];
/** A fall in log odds worth showing. */
const ODDS_MOVED = 0.1;
/** A chance as log odds, held off 0 and 1 by about the smallest step a 32-bit score can make. */
const logOdds = (p: number): number => {
  const q = Math.min(1 - 1e-7, Math.max(1e-7, p));
  return Math.log(q / (1 - q));
};

/** The picture with one square of a grid at a time painted its average colour. The same buffer each time: read one copy before asking for the next. */
export function* coveredCopies(pixels: PixelBytes, grid: number): Generator<PixelBytes> {
  const { width, height } = pixels;
  const original = Uint8ClampedArray.from(pixels.data as ArrayLike<number>);
  const mean = [0, 0, 0];
  for (let i = 0; i < original.length; i += 4) for (let c = 0; c < 3; c++) mean[c] += original[i + c];
  for (let c = 0; c < 3; c++) mean[c] = Math.round(mean[c] / (width * height));
  const data = Uint8ClampedArray.from(original);
  const copy = (typeof ImageData !== "undefined" ? new ImageData(data, width, height) : { width, height, data }) as PixelBytes;
  for (let gy = 0; gy < grid; gy++) {
    for (let gx = 0; gx < grid; gx++) {
      data.set(original);
      for (let y = Math.floor((gy * height) / grid); y < Math.floor(((gy + 1) * height) / grid); y++) {
        for (let x = Math.floor((gx * width) / grid); x < Math.floor(((gx + 1) * width) / grid); x++) {
          const at = (y * width + x) * 4;
          for (let c = 0; c < 3; c++) data[at + c] = mean[c];
        }
      }
      yield copy;
    }
  }
}

/** Pixels as a PNG file, for the encoder that reads files. */
async function asPicture(pixels: PixelBytes): Promise<Blob> {
  const canvas = new OffscreenCanvas(pixels.width, pixels.height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot draw the covered picture.");
  context.putImageData(pixels as ImageData, 0, 0);
  return canvas.convertToBlob({ type: "image/png" });
}
