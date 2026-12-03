// "Why?" on a Hugging Face page (M22 §3.6): for a model that sorts a text or a picture into classes, each word is left out, or each square of the picture covered, and the
// model asked again how sure it is of the answer it gave. Only runs when pressed, on the visitor's device.

import { fillString, type AppSpec } from "../../app/spec";
import { el } from "../../runtime/dom";
import { coveredCopies, MAX_WHY_WORDS, WHY_GRID, type Why } from "../../runtime/explain";
import type { PixelBytes } from "../../runtime/prep";
import { whyView } from "../../runtime/why";
import type { HubOutput, RunInput } from "./protocol";

const TEXT_TASKS = new Set(["text-classification", "zero-shot-classification"]);
const PICTURE_TASKS = new Set(["image-classification", "zero-shot-image-classification"]);
/** The picture is read at this size at most: the model resizes it far smaller anyway, and large copies are slow to make. */
const PICTURE_SIDE = 336;
/** Enough answers listed that the one being explained is among them. */
export const WHY_TOP_K = 100;

export const canExplainHub = (task: string, output: HubOutput | null): boolean => (TEXT_TASKS.has(task) || PICTURE_TASKS.has(task)) && output?.kind === "classes" && output.items.length > 0;

export interface HubWhyInput {
  task: string;
  input: RunInput;
  /** The answer being explained. */
  label: string;
  score: number;
  /** The model's answer for a changed input, listing every class. */
  run: (input: RunInput) => Promise<HubOutput>;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** The picture's pixels (a test gives them; a browser draws them). */
  pixels?: (image: Blob) => Promise<PixelBytes>;
  /** A covered copy as a file for the model (a test keeps the pixels). */
  asFile?: (pixels: PixelBytes) => Promise<Blob>;
}

async function readPixels(image: Blob): Promise<PixelBytes> {
  const bitmap = await createImageBitmap(image);
  const scale = Math.min(1, PICTURE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot read the picture's pixels.");
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return context.getImageData(0, 0, canvas.width, canvas.height) as PixelBytes;
}

async function asPng(pixels: PixelBytes): Promise<Blob> {
  const canvas = new OffscreenCanvas(pixels.width, pixels.height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot draw the covered picture.");
  context.putImageData(pixels as ImageData, 0, 0);
  return canvas.convertToBlob({ type: "image/png" });
}

export async function explainHubAnswer(job: HubWhyInput): Promise<Why> {
  let done = 1;
  let total = 1;
  const ask = async (input: RunInput): Promise<number> => {
    if (job.signal?.aborted) throw new DOMException("Stopped.", "AbortError");
    const output = await job.run(input);
    done += 1;
    job.onProgress?.(done, total);
    // A class not among those listed has no chance worth showing.
    return output.kind === "classes" ? (output.items.find((item) => item.label === job.label)?.score ?? 0) : Number.NaN;
  };
  if (TEXT_TASKS.has(job.task)) {
    const words = (job.input.text ?? "").split(/\s+/).filter(Boolean);
    if (words.length < 2) throw new Error("At least two words are needed: with one, leaving a word out leaves nothing to read.");
    if (words.length > MAX_WHY_WORDS) throw new Error(`Explaining works on texts of up to ${MAX_WHY_WORDS} words, and this one has ${words.length}.`);
    total = words.length + 1;
    const effects: { word: string; effect: number }[] = [];
    for (let i = 0; i < words.length; i++) effects.push({ word: words[i], effect: job.score - (await ask({ ...job.input, text: words.filter((_, j) => j !== i).join(" ") })) });
    return { kind: "words", about: job.label, value: job.score, words: effects, readings: done };
  }
  if (!job.input.image) throw new Error("There is no picture to explain.");
  const pixels = await (job.pixels ?? readPixels)(job.input.image);
  total = WHY_GRID * WHY_GRID + 1;
  const effects: number[] = [];
  for (const covered of coveredCopies(pixels, WHY_GRID)) effects.push(job.score - (await ask({ ...job.input, image: await (job.asFile ?? asPng)(covered) })));
  return { kind: "picture", about: job.label, value: job.score, grid: WHY_GRID, effects, readings: done };
}

/** The "Why?" button under an answer. */
export function hubWhyPanel(job: Omit<HubWhyInput, "signal" | "onProgress">, spec: AppSpec): HTMLElement {
  const button = el("button", { type: "button", class: "secondary", "data-action": "why" }, spec.strings.why);
  const status = el("p", { class: "meta", role: "status" });
  status.hidden = true;
  const box = el("div", { class: "why", "data-why": "" }, button, status);
  button.addEventListener("click", async () => {
    const stop = new AbortController();
    button.disabled = true;
    status.hidden = false;
    status.textContent = fillString(spec.strings.whyRunning, { done: 0, total: "…" });
    try {
      const why = await explainHubAnswer({
        ...job,
        signal: stop.signal,
        onProgress: (done, total) => {
          // A new answer replaces this one: stop working on it.
          if (!box.isConnected) stop.abort();
          status.textContent = fillString(spec.strings.whyRunning, { done, total });
        },
      });
      box.textContent = "";
      box.append(whyView(why, job.input.image ?? (job.input.text ?? ""), spec, false));
    } catch (error) {
      if (stop.signal.aborted) return;
      button.disabled = false;
      status.className = "error";
      status.textContent = fillString(spec.strings.whyFailed, { reason: error instanceof Error ? error.message : String(error) });
    }
  });
  return box;
}
