// Searching the Hugging Face Hub for a base model. The Hub's search API is public and answers
// cross-origin requests, so the search needs no DLWAY session: with one, it goes through DLWAY's
// own route (which is rate-limited and can attach the person's saved Hub token, to show gated
// models); without one — or if that route is down — it asks the Hub directly.

export interface HubModelSummary {
  modelId: string;
  pipelineTag: string | null;
  downloads: number;
  likes: number;
  tags: string[];
  gated: boolean | string;
}

const HUB_MODELS = "https://huggingface.co/api/models";

function summarize(raw: Record<string, unknown>): HubModelSummary {
  return {
    modelId: String(raw.id ?? raw.modelId ?? ""),
    pipelineTag: (raw.pipeline_tag as string | null | undefined) ?? null,
    downloads: Number(raw.downloads ?? 0),
    likes: Number(raw.likes ?? 0),
    tags: Array.isArray(raw.tags) ? (raw.tags as string[]) : [],
    gated: (raw.gated as boolean | string | undefined) ?? false,
  };
}

/** The Hub's own answer, most downloaded first. */
export async function searchHubDirect(query: string, limit = 20, fetcher: typeof fetch = fetch): Promise<HubModelSummary[]> {
  const params = new URLSearchParams({ search: query, limit: String(limit), sort: "downloads", direction: "-1" });
  const response = await fetcher(`${HUB_MODELS}?${params.toString()}`, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`Hugging Face answered ${response.status}.`);
  const raw = (await response.json()) as Record<string, unknown>[];
  return raw.map(summarize).filter((model) => model.modelId);
}

/** A file in a model's repository, with its size when the Hub reports one. */
export interface HubFile {
  name: string;
  size: number | null;
}

/** What the Hub says about one model, read before it is chosen. */
export interface HubModelDetail {
  modelId: string;
  pipelineTag: string | null;
  /** The Hub's tags. */
  tags: string[];
  /** The repository's files: what decides whether transformers.js can run it (see lib/fineTune/head/encoderSupport.ts). */
  files: HubFile[];
  /** The total parameter count, when the Hub reports one (models stored as safetensors). */
  parameters: number | null;
  license: string | null;
  gated: boolean | string;
  /** The Hub's `model_type` ("distilbert", "llama"…): decides which layers LoRA adapts. */
  modelType: string | null;
  architectures: string[];
  library: string | null;
}

export async function fetchHubDetail(modelId: string, fetcher: typeof fetch = fetch): Promise<HubModelDetail> {
  // `blobs=true` makes the file list carry sizes.
  const response = await fetcher(`${HUB_MODELS}/${encodeURI(modelId)}?blobs=true`, { headers: { Accept: "application/json" } });
  if (response.status === 404) throw new Error("Hugging Face has no model by that name.");
  if (!response.ok) throw new Error(`Hugging Face answered ${response.status}.`);
  const raw = (await response.json()) as Record<string, unknown>;
  const tags = Array.isArray(raw.tags) ? (raw.tags as string[]) : [];
  const license = tags.find((tag) => tag.startsWith("license:"))?.slice("license:".length) ?? null;
  const config = (raw.config ?? {}) as { model_type?: unknown; architectures?: unknown };
  const total = (raw.safetensors as { total?: unknown } | undefined)?.total;
  const siblings = Array.isArray(raw.siblings) ? (raw.siblings as { rfilename?: unknown; size?: unknown }[]) : [];
  const files = siblings.filter((file) => typeof file.rfilename === "string").map((file) => ({ name: file.rfilename as string, size: typeof file.size === "number" && Number.isFinite(file.size) ? file.size : null }));
  return {
    modelId: String(raw.id ?? modelId),
    pipelineTag: (raw.pipeline_tag as string | null | undefined) ?? null,
    tags,
    files,
    parameters: typeof total === "number" && Number.isFinite(total) ? total : null,
    license,
    gated: (raw.gated as boolean | string | undefined) ?? false,
    modelType: typeof config.model_type === "string" ? config.model_type : null,
    architectures: Array.isArray(config.architectures) ? (config.architectures as string[]) : [],
    library: (raw.library_name as string | null | undefined) ?? null,
  };
}

export interface HubSearchOptions {
  /** A DLWAY access token, or null when there is no session. */
  token: string | null;
  fetcher?: typeof fetch;
}

/** Searches the Hub, through DLWAY's route when there is a session and directly otherwise. */
export async function searchHubModels(query: string, { token, fetcher = fetch }: HubSearchOptions): Promise<HubModelSummary[]> {
  if (token) {
    try {
      const response = await fetcher(`/api/studio/huggingface/models/search?q=${encodeURIComponent(query)}`, { headers: { Authorization: `Bearer ${token}` } });
      if (response.ok) return ((await response.json()) as { models: HubModelSummary[] }).models;
      // Over the rate limit: asking the Hub directly would only hide that from the person, who can wait.
      if (response.status === 429) throw new Error("Too many searches in a minute, try again shortly.");
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Too many")) throw error;
      // The route is unreachable: the Hub itself will do.
    }
  }
  return searchHubDirect(query, 20, fetcher);
}

/** The model's own `config.json` — layer count and widths — read from the Hub; null when it cannot be
 *  (a gated model, a name that is not there, no network). The sizes of an adapter are worked out from it. */
export async function fetchHubConfig(modelId: string, fetcher: typeof fetch = fetch): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetcher(`https://huggingface.co/${encodeURI(modelId)}/resolve/main/config.json`, { headers: { Accept: "application/json" } });
    if (!response.ok) return null;
    const raw = (await response.json()) as unknown;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
