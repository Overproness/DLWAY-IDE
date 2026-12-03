// Finding a model a page can run: the Hub's own search, narrowed to the models that carry the transformers.js tag (converted to ONNX, which is what the page loads), and a
// starting model for each task. The search is public and answers cross-origin requests, so it is the browser's own request.

import { hubTask, type HubTaskId } from "./tasks";

export interface RunnableModel {
  modelId: string;
  pipelineTag: string | null;
  downloads: number;
  likes: number;
  gated: boolean;
}

/** A small model for each task that is known to work with transformers.js, to start from. A name that has since gone is told so when it is opened. */
export const STARTER_MODELS: Record<HubTaskId, string> = {
  "text-classification": "Xenova/distilbert-base-uncased-finetuned-sst-2-english",
  "zero-shot-classification": "Xenova/mobilebert-uncased-mnli",
  "token-classification": "Xenova/bert-base-NER",
  "question-answering": "Xenova/distilbert-base-cased-distilled-squad",
  summarization: "Xenova/distilbart-cnn-6-6",
  translation: "Xenova/opus-mt-en-fr",
  "text-generation": "HuggingFaceTB/SmolLM2-135M-Instruct",
  "fill-mask": "Xenova/bert-base-uncased",
  "image-classification": "Xenova/vit-base-patch16-224",
  "zero-shot-image-classification": "Xenova/clip-vit-base-patch32",
  "image-to-text": "Xenova/vit-gpt2-image-captioning",
  "object-detection": "Xenova/detr-resnet-50",
  "automatic-speech-recognition": "Xenova/whisper-tiny.en",
  "audio-classification": "Xenova/ast-finetuned-audioset-10-10-0.4593",
};

export interface SearchOptions {
  /** Only models the Hub lists for this task. */
  task?: string | null;
  limit?: number;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
}

/** The most downloaded models that match, among those that carry the transformers.js tag. */
export async function searchRunnableModels(query: string, options: SearchOptions = {}): Promise<RunnableModel[]> {
  const params = new URLSearchParams({ search: query.trim(), filter: "transformers.js", sort: "downloads", direction: "-1", limit: String(options.limit ?? 20) });
  if (options.task && hubTask(options.task)) params.set("pipeline_tag", options.task);
  const fetchFn = options.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const response = await fetchFn(`https://huggingface.co/api/models?${params.toString()}`, { headers: { Accept: "application/json" }, signal: options.signal });
  if (!response.ok) throw new Error(`Hugging Face answered ${response.status}.`);
  const raw = (await response.json()) as Record<string, unknown>[];
  return raw
    .map((item) => ({
      modelId: String(item.id ?? item.modelId ?? ""),
      pipelineTag: typeof item.pipeline_tag === "string" ? item.pipeline_tag : null,
      downloads: Number(item.downloads ?? 0),
      likes: Number(item.likes ?? 0),
      gated: item.gated === "auto" || item.gated === "manual" || item.gated === true,
    }))
    .filter((model) => model.modelId);
}
