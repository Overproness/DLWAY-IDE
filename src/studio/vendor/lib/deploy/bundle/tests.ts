// The sample inputs a bundle carries, with the answers the Studio got for them. Any copy of the bundle (the preview, a
// published site, a Streamlit app made from the same files) runs them again and must answer the same: that is how "what is
// tested is what ships" is checked, not merely hoped.
//
// The inputs are made from what the signature knows (each field's starting value, its range, random values inside it),
// never from the training data's rows: a bundle is public, and a row of someone's data is not ours to publish.

import type { ModelSignature, SignatureField } from "../signature/types";
import type { BundleTestCase, BundleTestFile } from "./manifest";
import { zeroShape } from "../runtime/describe";
import type { LoadedModel } from "../runtime/model";
import { bytesFromBase64 } from "../runtime/files";

/** A test case before the model has answered it. (`Omit` alone does not distribute over a union.) */
type Sample = BundleTestCase extends infer T ? (T extends unknown ? Omit<T, "expected"> : never) : never;

/** How far a copy's answer may be from the expected one: `abs + rel × |expected|`. A GPU may round differently from a CPU. */
export const TEST_TOLERANCE = { abs: 1e-3, rel: 1e-3 } as const;

/** A small deterministic generator, so the same model always gets the same test cases (and so the same bundle hash). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rounded = (n: number) => Math.round(n * 10000) / 10000;

/** The size of the sample picture. It is not the model's size on purpose, so that scaling the picture to the model's is part of what is tested. */
export const SAMPLE_PICTURE = { width: 17, height: 13 } as const;

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** A sample picture with the same pixels every time: smooth bands with a little noise, opaque. */
function samplePicture(seed: number): string {
  const random = mulberry32(seed);
  const { width, height } = SAMPLE_PICTURE;
  const bytes = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      bytes[at] = Math.round((x / (width - 1)) * 255);
      bytes[at + 1] = Math.round((y / (height - 1)) * 255);
      bytes[at + 2] = Math.min(255, Math.round(random() * 255));
      bytes[at + 3] = 255;
    }
  }
  return base64Of(bytes);
}

/** What a picture model is given for a `pixels` case: the bytes TF.js reads a picture from. */
export function pixelsOf(sample: { width: number; height: number; data: string }) {
  return { width: sample.width, height: sample.height, data: bytesFromBase64(sample.data) };
}

export { zeroShape };

/** Inputs for a signature, before the model has answered. A table model gets its starting row, the two ends of every range and
 *  some random rows inside it; a text model gets two sentences; every kind of model gets zeros. */
export function sampleInputs(signature: ModelSignature, seed: number): Sample[] {
  const input = signature.input;
  const cases: Sample[] = [];
  if (input.kind === "tabular") {
    const random = mulberry32(seed);
    const middle = (f: SignatureField) => (typeof f.default === "number" ? f.default : f.min !== undefined && f.max !== undefined ? (f.min + f.max) / 2 : 0);
    // A field of the model's own numbers is asked for as a number. A raw column (when the preparation travels with the model) can be a category, a yes/no, a date or a text.
    const value = (f: SignatureField, how: "middle" | "low" | "high" | "random"): number | string | boolean => {
      const draw = how === "random" ? random() : 0;
      switch (f.type) {
        case "category":
          return f.options && f.options.length > 0 ? f.options[how === "high" ? f.options.length - 1 : how === "random" ? Math.floor(draw * f.options.length) : 0] : "";
        case "boolean":
          return how === "high" || (how === "random" && draw < 0.5);
        case "date":
          return how === "low" ? "2000-01-01" : how === "high" ? "2030-12-31" : how === "random" ? `20${10 + Math.floor(draw * 15)}-${String(1 + Math.floor((draw * 1000) % 12)).padStart(2, "0")}-${String(1 + Math.floor((draw * 10000) % 28)).padStart(2, "0")}` : "2021-06-15";
        case "text":
          return how === "low" ? "short" : how === "high" ? "a longer text with several words in it" : "hello world";
        default:
          return rounded(how === "low" ? (f.min ?? middle(f)) : how === "high" ? (f.max ?? middle(f)) : how === "middle" ? middle(f) : f.min !== undefined && f.max !== undefined ? f.min + draw * (f.max - f.min) : draw * 2 - 1);
      }
    };
    const row = (how: "middle" | "low" | "high" | "random") => Object.fromEntries(input.fields.map((f) => [f.name, value(f, how)]));
    cases.push({ kind: "values", label: "the starting values", values: row("middle") });
    if (input.fields.some((f) => (f.min !== undefined && f.max !== undefined) || f.type === "category" || f.type === "boolean")) {
      cases.push({ kind: "values", label: "the low end of each range", values: row("low") });
      cases.push({ kind: "values", label: "the high end of each range", values: row("high") });
    }
    for (let i = 1; i <= 2; i++) {
      cases.push({ kind: "values", label: `random values ${i}`, values: row("random") });
    }
  } else if (input.kind === "text") {
    cases.push({ kind: "text", label: "a short text", text: "hello world" });
    cases.push({ kind: "text", label: "a longer text", text: "the quick brown fox jumps over the lazy dog and keeps running" });
  }
  if (input.kind === "image") cases.push({ kind: "pixels", label: "a small picture", ...SAMPLE_PICTURE, data: samplePicture(seed) });
  if (input.kind !== "audio") cases.push({ kind: "zeros", label: "all zeros", shape: zeroShape(input) });
  return cases;
}

/** Runs the sample inputs through a loaded model and keeps what it answered as the answers to expect. */
export async function makeTestFile(model: LoadedModel, seed: number): Promise<BundleTestFile> {
  const cases: BundleTestCase[] = [];
  for (const sample of sampleInputs(model.signature, seed)) {
    const expected =
      sample.kind === "values"
        ? await model.predictRaw(sample.values)
        : sample.kind === "text"
          ? await model.predictRaw(sample.text)
          : sample.kind === "pixels"
            ? await model.predictRaw(pixelsOf(sample) as unknown as ImageData)
            : await model.predictZeros(sample.shape);
    cases.push({ ...sample, expected } as BundleTestCase);
  }
  return { formatVersion: 1, tolerance: { ...TEST_TOLERANCE }, cases };
}
