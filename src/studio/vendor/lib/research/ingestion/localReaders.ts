// Page readers that keep the page on this computer (OCR plan P4): a vision model on a server here (Ollama, llama.cpp, LM Studio), called by the browser itself, or a small OCR model run in the
// browser. Both give vision.ts what the provider route gives it, so the rest of the reading (checkpoints, boxes borrowed from the local OCR, numbers marked for review) is the same.

import { chatImageText } from "@/lib/ai/local/client";
import { cleanTranscription, transcriptionInstruction, TRANSCRIPTION_SYSTEM } from "../extraction/prompts/vision";
import { GLM_OCR, openGlm } from "./glmModel";
import type { VisionPageReader } from "./vision";

/** Which reader a run was asked for. */
export type PageReaderKind = "provider" | "computer" | "browser" | "network";

/** A page of text is longer than most answers, and a page of tables longer still; a small card writes some fifteen tokens a second. */
const MAX_TOKENS = 8000;
const PAGE_DEADLINE_MS = 15 * 60_000;

/** A small model sometimes writes one line over and over until it runs out; no page prints the same line this many times in a row. */
const REPEATS_THAT_ARE_A_LOOP = 12;
export function repeatsItself(text: string): boolean {
  let run = 1;
  let previous = "";
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    run = line === previous ? run + 1 : 1;
    if (run >= REPEATS_THAT_ARE_A_LOOP) return true;
    previous = line;
  }
  return false;
}
function checked(text: string): string {
  const clean = cleanTranscription(text);
  if (repeatsItself(clean)) throw new Error("The model began repeating itself, so this page was left as it was.");
  return clean;
}

/**
 * GLM-OCR in this browser. It takes a fixed prompt of its own, so the local OCR reading is not sent to it; it is still used to check the numbers afterwards.
 * `close` frees the model when the run ends.
 */
export function browserReader(options: { onProgress?: (text: string) => void; open?: typeof openGlm } = {}): VisionPageReader & { close(): void } {
  let session: ReturnType<typeof openGlm> | null = null;
  const read = (async (_page, image, _hint, signal) => {
    session ??= (options.open ?? openGlm)({ onProgress: options.onProgress });
    const text = await session.read(`data:${image.mime};base64,${image.data}`, signal);
    return { text: checked(text), provider: "this browser", model: GLM_OCR.label };
  }) as VisionPageReader & { close(): void };
  read.close = () => {
    session?.close();
    session = null;
  };
  return read;
}

/** The vision model on the person's network (an institution's server), asked by the browser itself over HTTPS. */
export function networkReader(url: string, model: string, apiKey: string, call: { fetch?: Parameters<typeof chatImageText>[0]["fetch"] } = {}): VisionPageReader {
  return async (page, image, hint, signal) => {
    const text = await chatImageText(
      { origin: url, network: { apiKey: apiKey || undefined }, signal, timeoutMs: PAGE_DEADLINE_MS, ...call },
      { model, system: TRANSCRIPTION_SYSTEM, user: transcriptionInstruction(page, hint), imageUrl: `data:${image.mime};base64,${image.data}`, maxTokens: MAX_TOKENS },
    );
    return { text: checked(text), provider: new URL(url).host, model };
  };
}

/** The vision model on this computer, asked directly: nothing passes through DLWAY's servers. */
export function computerReader(origin: string, model: string, call: { fetch?: Parameters<typeof chatImageText>[0]["fetch"] } = {}): VisionPageReader {
  return async (page, image, hint, signal) => {
    const text = await chatImageText(
      { origin, signal, timeoutMs: PAGE_DEADLINE_MS, ...call },
      { model, system: TRANSCRIPTION_SYSTEM, user: transcriptionInstruction(page, hint), imageUrl: `data:${image.mime};base64,${image.data}`, maxTokens: MAX_TOKENS },
    );
    return { text: checked(text), provider: "this computer", model };
  };
}
