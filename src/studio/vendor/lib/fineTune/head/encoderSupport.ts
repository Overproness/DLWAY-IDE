// Whether a Hugging Face model can be used as an encoder in this browser, decided from what its repository holds. A model's
// "transformers.js" tag does not decide it: facebook/dinov2-small carries the tag and has no ONNX files at all, and
// BAAI/bge-small-en-v1.5 has only a full-precision model.onnx. transformers.js runs ONNX files, so those are what is looked for.
//
// A model is an encoder here when it answers with a vector (its task is feature extraction, not classification or generation), has
// ONNX weights, and has what reads its input: a tokenizer for text, an image processor for pictures.

import type { EncoderDtype } from "@/lib/ml/encoders";
import type { HubFile, HubModelDetail } from "../hubSearch";

export interface EncoderOption {
  dtype: EncoderDtype;
  /** The weights that would be downloaded, with their size when the Hub reports one. */
  file: HubFile;
}

export interface EncoderSupport {
  usable: boolean;
  kind: "text" | "image" | null;
  /** The precisions this repository has, the one to start with first (quantized is smaller and quicker). */
  options: EncoderOption[];
  /** One sentence on why it can or cannot be used. */
  reason: string;
  warnings: string[];
}

const TEXT_TASKS = new Set(["feature-extraction", "sentence-similarity"]);
const IMAGE_TASKS = new Set(["image-feature-extraction"]);

/** transformers.js reads these names for these precisions (a "_quantized" file is dtype q8). */
const WEIGHT_FILES: { dtype: EncoderDtype; name: string }[] = [
  { dtype: "q8", name: "onnx/model_quantized.onnx" },
  { dtype: "fp32", name: "onnx/model.onnx" },
];

/** A download past this size is called out before it starts. */
export const LARGE_DOWNLOAD_BYTES = 150 * 1024 * 1024;

const mb = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

function kindOf(detail: Pick<HubModelDetail, "pipelineTag" | "tags">): "text" | "image" | null {
  if (detail.pipelineTag && TEXT_TASKS.has(detail.pipelineTag)) return "text";
  if (detail.pipelineTag && IMAGE_TASKS.has(detail.pipelineTag)) return "image";
  if (detail.tags.some((tag) => IMAGE_TASKS.has(tag))) return "image";
  if (detail.tags.some((tag) => TEXT_TASKS.has(tag))) return "text";
  return null;
}

const no = (reason: string, kind: EncoderSupport["kind"] = null): EncoderSupport => ({ usable: false, kind, options: [], reason, warnings: [] });

export function encoderSupport(detail: Pick<HubModelDetail, "pipelineTag" | "tags" | "files" | "gated">): EncoderSupport {
  if (detail.gated) return no("It is gated: accepting its terms needs a Hugging Face login, which a browser download cannot give.");
  const kind = kindOf(detail);
  if (!kind) {
    const task = detail.pipelineTag ? `“${detail.pipelineTag}”` : "no task";
    return no(`The Hub lists it for ${task}, so it makes predictions or text rather than vectors. Choose an embedding model (feature-extraction or image-feature-extraction).`);
  }
  const names = new Map(detail.files.map((file) => [file.name, file]));
  const options = WEIGHT_FILES.flatMap((weights) => {
    const file = names.get(weights.name);
    return file ? [{ dtype: weights.dtype, file }] : [];
  });
  if (detail.files.length === 0) return no("The Hub did not list its files, so there is no telling whether it has ONNX weights.", kind);
  if (options.length === 0) {
    const hasOnnx = detail.files.some((file) => file.name.endsWith(".onnx"));
    return no(hasOnnx ? "Its ONNX files are in a precision the browser path does not use (it looks for model_quantized.onnx or model.onnx)." : "It has no ONNX files, which is what runs in a browser. The “transformers.js” tag does not promise them; try the “Xenova/” or “onnx-community/” copy of the model.", kind);
  }
  if (!names.has("config.json")) return no("It has no config.json.", kind);
  if (kind === "text" && !names.has("tokenizer.json")) return no("It has no tokenizer.json, which is what turns text into the numbers the encoder reads.", kind);
  if (kind === "image" && !names.has("preprocessor_config.json")) return no("It has no preprocessor_config.json, which says how a picture is resized and scaled for it.", kind);

  const warnings: string[] = [];
  const [first] = options;
  if (first.file.size !== null && first.file.size > LARGE_DOWNLOAD_BYTES) warnings.push(`The download is ${mb(first.file.size)}; the browser keeps it, but it is slow the first time.`);
  const reason = `Runs in this browser: ${kind === "text" ? "text goes in" : "pictures go in"}, a vector comes out.${first.file.size !== null ? ` The download is ${mb(first.file.size)}.` : ""}`;
  return { usable: true, kind, options, reason, warnings };
}

/** Encoders checked end to end on 10 and 12 October 2026, so the screen can offer them without a search. */
export const RECOMMENDED_ENCODERS: { modelId: string; kind: "text" | "image"; dimension: number; note: string }[] = [
  { modelId: "Xenova/all-MiniLM-L6-v2", kind: "text", dimension: 384, note: "Small and quick (about 23 MB). A good start for classifying sentences in English." },
  { modelId: "Xenova/dinov2-small", kind: "image", dimension: 384, note: "A small image encoder that does well without tuning." },
  { modelId: "Xenova/vit-base-patch16-224-in21k", kind: "image", dimension: 768, note: "A larger image encoder (ViT-Base)." },
];
