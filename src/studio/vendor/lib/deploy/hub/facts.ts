// What a person needs to know about a Hugging Face model before putting it in front of people: whether transformers.js can run it at all, which precisions it
// has and how large each is, its licence, whether it is gated, and what the Hub says it is for. Read from the Hub's model API (a public request the browser makes
// itself; nothing passes through DLWAY) and turned into the choices the screen offers. The reading is pure, so it is tested on recorded answers.

import { hubTask, unsupportedReason, type HubTask } from "./tasks";

/** The precisions transformers.js loads, with the file-name ending each is kept under in the repository's onnx/ folder. */
export const DTYPE_SUFFIX = {
  fp32: "",
  fp16: "_fp16",
  q8: "_quantized",
  int8: "_int8",
  uint8: "_uint8",
  q4: "_q4",
  q4f16: "_q4f16",
  bnb4: "_bnb4",
} as const;
export type HubDtype = keyof typeof DTYPE_SUFFIX;

export const DTYPE_LABEL: Record<HubDtype, string> = {
  fp32: "Full precision (32-bit)",
  fp16: "Half precision (16-bit)",
  q8: "8-bit",
  int8: "8-bit, signed",
  uint8: "8-bit, unsigned",
  q4: "4-bit",
  q4f16: "4-bit with 16-bit maths",
  bnb4: "4-bit (bitsandbytes)",
};

/** Endings longest first, so that "_q4f16" is not read as "_q4" and a name left over. */
const SUFFIXES = (Object.entries(DTYPE_SUFFIX) as [HubDtype, string][]).filter(([, suffix]) => suffix !== "").sort((a, b) => b[1].length - a[1].length);

export interface HubFile {
  path: string;
  size: number;
}

export interface DtypeOption {
  dtype: HubDtype;
  /** What the model's weights come to at this precision, every file the pipeline loads. */
  bytes: number;
  files: string[];
}

export interface HubFacts {
  modelId: string;
  /** The commit the facts were read at, so that a page can load exactly this. */
  revision: string | null;
  pipelineTag: string | null;
  library: string | null;
  /** The architecture, from the model's config ("whisper", "bert"). */
  modelType: string | null;
  license: string | null;
  gated: false | "auto" | "manual";
  private: boolean;
  downloads: number;
  likes: number;
  files: HubFile[];
  /** The ONNX parts the pipeline loads, and the precisions all of them come in. Null when the repository has no ONNX files. */
  onnx: { components: string[]; options: DtypeOption[] } | null;
  /** The configuration, tokenizer and processor files at the top of the repository, and their size. */
  support: HubFile[];
  supportBytes: number;
  /** Whether transformers.js can run it, and when it cannot, why in a sentence. */
  runs: { ok: boolean; reason?: string };
}

export class HubFactsError extends Error {
  constructor(
    message: string,
    readonly kind: "not-found" | "unauthorized" | "network" | "invalid-id" | "failed",
  ) {
    super(message);
    this.name = "HubFactsError";
  }
}

/** Whether this is something the Hub could have as a model's id: `owner/name`, or a bare name for the oldest models. */
export function isModelId(text: string): boolean {
  return /^[A-Za-z0-9][\w.-]{0,95}(\/[A-Za-z0-9][\w.-]{0,95})?$/.test(text.trim());
}

/** A model's id from what a person pasted: the id itself, or the address of its page. */
export function modelIdFrom(text: string): string {
  const trimmed = text.trim().replace(/[?#].*$/, "").replace(/\/+$/, "");
  const url = /^https?:\/\/(?:www\.)?huggingface\.co\/([^/]+\/[^/]+|[^/]+)(?:\/.*)?$/i.exec(trimmed);
  if (url && !/^(models|spaces|datasets|docs|blog|papers)$/i.test(url[1])) return url[1].replace(/^models\//i, "");
  return trimmed.replace(/^https?:\/\/(?:www\.)?huggingface\.co\/models\//i, "");
}

function splitOnnx(path: string): { base: string; dtype: HubDtype; data: boolean } | null {
  const match = /^onnx\/([^/]+?)\.onnx(_data(?:_\d+)?)?$/.exec(path);
  if (!match) return null;
  const name = match[1];
  const found = SUFFIXES.find(([, suffix]) => name.endsWith(suffix) && name.length > suffix.length);
  return found ? { base: name.slice(0, -found[1].length), dtype: found[0], data: !!match[2] } : { base: name, dtype: "fp32", data: !!match[2] };
}

const SUPPORT_NAME = /^(config|generation_config|preprocessor_config|processor_config|tokenizer_config|special_tokens_map|added_tokens|normalizer|vocab|merges|tokenizer|chat_template|sentencepiece\.bpe|spiece|tokenizer\.model|vocab\.txt|merges\.txt)/i;
const NOT_SUPPORT = /(safetensors|pytorch_model|flax_model|tf_model|\.h5$|\.msgpack$|\.ckpt|\.gguf$|\.bin$|\.index\.json$)/i;

/** The files at the top of the repository a pipeline reads besides the weights. */
function supportFiles(files: HubFile[]): HubFile[] {
  return files.filter((f) => !f.path.includes("/") && SUPPORT_NAME.test(f.path) && !NOT_SUPPORT.test(f.path) && /\.(json|txt|model|jinja|tiktoken)$/i.test(f.path));
}

/** The ONNX parts a pipeline loads: the one model file when there is one, otherwise each part (encoder, merged decoder; embedding, vision encoder). */
function onnxOptions(files: HubFile[]): { components: string[]; options: DtypeOption[] } | null {
  const parts = files.flatMap((file) => {
    const split = splitOnnx(file.path);
    return split ? [{ ...split, file }] : [];
  });
  if (parts.length === 0) return null;
  const bases = [...new Set(parts.filter((p) => !p.data).map((p) => p.base))];
  let components = bases.includes("model") ? ["model"] : bases;
  // A repository keeps a plain decoder (and one for generating with cached keys) beside the merged one; only the merged one is loaded.
  if (components.includes("decoder_model_merged")) components = components.filter((c) => c !== "decoder_model" && c !== "decoder_with_past_model");
  const options: DtypeOption[] = [];
  for (const dtype of Object.keys(DTYPE_SUFFIX) as HubDtype[]) {
    const chosen = components.map((base) => parts.filter((p) => p.base === base && p.dtype === dtype));
    if (chosen.some((list) => !list.some((p) => !p.data))) continue;
    const used = chosen.flat();
    options.push({ dtype, bytes: used.reduce((n, p) => n + p.file.size, 0), files: used.map((p) => p.file.path) });
  }
  return options.length > 0 ? { components, options } : null;
}

interface HubApiModel {
  id?: unknown;
  sha?: unknown;
  private?: unknown;
  pipeline_tag?: unknown;
  library_name?: unknown;
  tags?: unknown;
  downloads?: unknown;
  likes?: unknown;
  gated?: unknown;
  config?: { model_type?: unknown } | null;
  cardData?: { license?: unknown } | null;
  siblings?: { rfilename?: unknown; size?: unknown }[] | null;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** The facts in the Hub's answer. Pure; a field the answer leaves out is null or empty, never made up. */
export function parseHubFacts(modelId: string, answer: unknown): HubFacts {
  const api = (answer && typeof answer === "object" ? answer : {}) as HubApiModel;
  const tags = Array.isArray(api.tags) ? api.tags.filter((t): t is string => typeof t === "string") : [];
  const files: HubFile[] = (Array.isArray(api.siblings) ? api.siblings : []).flatMap((s) => (typeof s?.rfilename === "string" ? [{ path: s.rfilename, size: count(s.size) }] : []));
  const licenceTag = tags.find((t) => t.startsWith("license:"))?.slice("license:".length);
  const license = text(api.cardData?.license) ?? licenceTag ?? null;
  const gated = api.gated === "auto" || api.gated === "manual" ? api.gated : false;
  const onnx = onnxOptions(files);
  const support = supportFiles(files);
  const facts: HubFacts = {
    modelId: text(api.id) ?? modelId,
    revision: text(api.sha),
    pipelineTag: text(api.pipeline_tag),
    library: text(api.library_name),
    modelType: text(api.config?.model_type),
    license,
    gated,
    private: api.private === true,
    downloads: count(api.downloads),
    likes: count(api.likes),
    files,
    onnx,
    support,
    supportBytes: support.reduce((n, f) => n + f.size, 0),
    runs: { ok: true },
  };
  if (files.length === 0) facts.runs = { ok: false, reason: "The Hub listed no files for this model." };
  else if (!onnx) facts.runs = { ok: false, reason: "This repository has no ONNX files, which is what transformers.js runs. Look for the same model under onnx-community or Xenova, which publish converted copies." };
  else if (!files.some((f) => f.path === "config.json")) facts.runs = { ok: false, reason: "This repository has no config.json, so transformers.js cannot tell what the model is." };
  return facts;
}

export interface FetchFactsOptions {
  /** The person's Hugging Face token, when they have connected one: a private or gated model is only listed with it. */
  token?: string | null;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
}

/** Asks the Hub about a model. Throws a HubFactsError with a sentence a person can act on. */
export async function fetchHubFacts(rawId: string, options: FetchFactsOptions = {}): Promise<HubFacts> {
  const modelId = modelIdFrom(rawId);
  if (!isModelId(modelId)) throw new HubFactsError(`"${rawId.trim()}" is not a Hugging Face model id. It looks like owner/name, for example Xenova/whisper-tiny.en.`, "invalid-id");
  const fetchFn = options.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  let response: Response;
  try {
    response = await fetchFn(`https://huggingface.co/api/models/${modelId}?blobs=true`, { signal: options.signal, headers: options.token ? { Authorization: `Bearer ${options.token}` } : undefined });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new HubFactsError("Could not reach Hugging Face. Check the connection; the model can still be set up, but its sizes and licence cannot be shown.", "network");
  }
  if (response.status === 404) throw new HubFactsError(`Hugging Face has no model called ${modelId}.`, "not-found");
  if (response.status === 401 || response.status === 403) throw new HubFactsError(`${modelId} is private or gated. Connect Hugging Face with an account that can read it, or choose another model.`, "unauthorized");
  if (!response.ok) throw new HubFactsError(`Hugging Face answered ${response.status} when asked about ${modelId}.`, "failed");
  return parseHubFacts(modelId, await response.json());
}

// ── Choices made from the facts ──────────────────────────────────────────────

/** The task the Hub lists the model under, as a task a page can serve; null when there is none or the page cannot serve it. */
export function suggestedTask(facts: Pick<HubFacts, "pipelineTag" | "modelType" | "modelId">): HubTask | null {
  const direct = hubTask(facts.pipelineTag);
  if (direct) return direct;
  // The Hub lists a seq2seq model as text2text-generation; the name usually says which it is.
  if (facts.pipelineTag === "text2text-generation") return hubTask(/opus-mt|nllb|m2m100|mbart|madlad|translat/i.test(facts.modelId) ? "translation" : /sum|cnn|xsum|pegasus/i.test(facts.modelId) ? "summarization" : null);
  return null;
}

/** Why the Hub's label for the model is not a task a page can serve, or null. */
export const taskProblem = (facts: Pick<HubFacts, "pipelineTag">): string | null => unsupportedReason(facts.pipelineTag);

const FIRST = <T,>(wanted: T[], have: T[]): T | undefined => wanted.find((w) => have.includes(w));

/**
 * The precisions to start from. On the CPU (WebAssembly) the 8-bit file, which is the smallest that is widely tested; on the GPU 16-bit or full precision, since 8-bit weights
 * are mostly not supported there, and for a model that writes text the 4-bit files made for it.
 */
export function recommendedDtypes(facts: Pick<HubFacts, "onnx">, task: HubTask | null): { cpu: HubDtype; gpu: HubDtype } {
  const have = facts.onnx?.options.map((o) => o.dtype) ?? [];
  const size = (dtype: HubDtype) => facts.onnx?.options.find((o) => o.dtype === dtype)?.bytes ?? Infinity;
  const writes = task?.id === "text-generation";
  // 8-bit is what the library starts the processor on and what most files were tested at; a model that writes text is given 4-bit only when that is much smaller.
  const cpu = have.includes("q8") ? (writes && have.includes("q4") && size("q4") < 0.75 * size("q8") ? "q4" : "q8") : FIRST<HubDtype>(["int8", "uint8", "q4", "bnb4", "fp32", "fp16"], have);
  return {
    cpu: cpu ?? "q8",
    // Without a file made for the graphics chip, it is given the processor's: it is tried there, and the processor is run instead if it cannot.
    gpu: FIRST<HubDtype>(writes ? ["q4f16", "fp16", "q4", "fp32"] : ["fp32", "fp16", "q4f16"], have) ?? FIRST<HubDtype>(["q8", "int8", "uint8", "q4", "bnb4"], have) ?? "fp32",
  };
}

/** What a visitor downloads the first time: the weights at the precision the device they have will use, and the small files beside them. Null when the facts do not say. */
export function downloadBytes(facts: Pick<HubFacts, "onnx" | "supportBytes">, dtype: HubDtype): number | null {
  const option = facts.onnx?.options.find((o) => o.dtype === dtype);
  return option ? option.bytes + facts.supportBytes : null;
}

/** The files of a bundled copy: the weights at the chosen precisions, and the support files, with their sizes. A precision the repository does not have is named in `missing`. */
export function weightFilesFor(facts: Pick<HubFacts, "onnx" | "support" | "files">, dtypes: HubDtype[]): { files: HubFile[]; missing: HubDtype[] } {
  const sizes = new Map(facts.files.map((f) => [f.path, f.size]));
  const out = new Map<string, HubFile>();
  const missing: HubDtype[] = [];
  for (const dtype of new Set(dtypes)) {
    const option = facts.onnx?.options.find((o) => o.dtype === dtype);
    if (!option) {
      missing.push(dtype);
      continue;
    }
    for (const path of option.files) out.set(path, { path, size: sizes.get(path) ?? 0 });
  }
  for (const file of facts.support) out.set(file.path, file);
  return { files: [...out.values()], missing };
}
