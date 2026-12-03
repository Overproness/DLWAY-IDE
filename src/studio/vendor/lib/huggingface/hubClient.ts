// Browser-side Hugging Face Hub client. Every request goes straight from the browser to
// huggingface.co / datasets-server.huggingface.co (both allow cross-origin requests); nothing
// passes through the DLWAY server. The token, when given, is attached only to those hosts.
//
// Endpoints:
//   GET huggingface.co/api/datasets?search=…          search
//   GET huggingface.co/api/datasets/{repo}             detail: sha, private, gated, card licence
//   GET datasets-server.huggingface.co/parquet         auto-converted Parquet files per config/split
//   GET datasets-server.huggingface.co/size            rows and bytes per config/split
//   GET huggingface.co/api/datasets/{repo}/tree/{rev}  fallback: Parquet files committed to the repo
//   GET huggingface.co/api/whoami-v2                   token check

export const HF_HUB = "https://huggingface.co";
export const HF_VIEWER = "https://datasets-server.huggingface.co";

export interface HfDatasetSummary {
  repo: string;
  author: string | null;
  downloads: number;
  likes: number;
  lastModified: string | null;
  private: boolean;
  gated: boolean;
  licenseName: string | null;
}

export interface HfDatasetDetail extends HfDatasetSummary {
  /** Commit sha of the default branch — pins what was imported. */
  sha: string | null;
  prettyName: string | null;
  description: string | null;
  tags: string[];
}

export interface HfParquetFile {
  config: string;
  split: string;
  /** Stable URL (redirects to storage). Needs the token for private/gated repos. */
  url: string;
  filename: string;
  size: number;
}

export interface HfSplitInfo {
  split: string;
  files: HfParquetFile[];
  bytes: number;
  rows: number | null;
}

export interface HfConfigInfo {
  config: string;
  splits: HfSplitInfo[];
}

export interface HfParquetListing {
  /** Where the file list came from: the Hub's Parquet conversion, or Parquet files in the repo. */
  source: "converted" | "repo";
  configs: HfConfigInfo[];
  /** The conversion covers only part of the data (very large datasets). */
  partial: boolean;
}

export class HfError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly kind: "auth" | "gated" | "not-found" | "network" | "other",
  ) {
    super(message);
    this.name = "HfError";
  }
}

export function isHfHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "huggingface.co" || host.endsWith(".huggingface.co");
  } catch {
    return false;
  }
}

export interface HfRequestOptions {
  token?: string | null;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export async function hfFetch(url: string, opts: HfRequestOptions & { headers?: Record<string, string>; method?: string } = {}): Promise<Response> {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token && isHfHost(url)) headers.Authorization = `Bearer ${opts.token}`;
  try {
    return await (opts.fetchImpl ?? fetch)(url, { method: opts.method ?? "GET", headers, signal: opts.signal });
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    throw new HfError("Couldn't reach Hugging Face. Check your connection and try again.", null, "network");
  }
}

async function errorFor(res: Response, repo: string | null, hasToken: boolean): Promise<HfError> {
  let detail = "";
  try {
    const body = (await res.json()) as { error?: string };
    detail = body.error ?? "";
  } catch {
    // not JSON
  }
  if (res.status === 401) {
    return hasToken
      ? new HfError("Hugging Face rejected this token. Check it has read access, or create a new one.", 401, "auth")
      : new HfError(`${repo ?? "This dataset"} is private or gated. Add a Hugging Face token with access to it.`, 401, "auth");
  }
  if (res.status === 403) {
    return /gated|accept|conditions/i.test(detail) || repo
      ? new HfError(`Access to ${repo ?? "this dataset"} requires accepting its terms. Open it on huggingface.co, accept, then retry.`, 403, "gated")
      : new HfError(detail || "Hugging Face refused this request.", 403, "other");
  }
  if (res.status === 404) return new HfError(`${repo ?? "That dataset"} wasn't found on Hugging Face.`, 404, "not-found");
  return new HfError(detail || `Hugging Face returned ${res.status}.`, res.status, "other");
}

async function getJson<T>(url: string, repo: string | null, opts: HfRequestOptions): Promise<T> {
  const res = await hfFetch(url, opts);
  if (!res.ok) throw await errorFor(res, repo, !!opts.token);
  return (await res.json()) as T;
}

/** "owner/name", or any huggingface.co/datasets/owner/name[/…] URL → "owner/name". */
export function parseRepoInput(input: string): string | null {
  const trimmed = input.trim();
  const fromUrl = /^(?:https?:\/\/)?(?:www\.)?huggingface\.co\/datasets\/([\w.-]+\/[\w.-]+)/i.exec(trimmed);
  if (fromUrl) return fromUrl[1];
  return /^[\w.-]+\/[\w.-]+$/.test(trimmed) ? trimmed : null;
}

function licenseFrom(tags: unknown, cardLicense?: unknown): string | null {
  const card = Array.isArray(cardLicense) ? cardLicense[0] : cardLicense;
  if (typeof card === "string" && card.trim() && card !== "unknown") return card.trim();
  if (Array.isArray(tags)) {
    const tag = tags.find((t): t is string => typeof t === "string" && t.startsWith("license:"));
    if (tag && tag !== "license:unknown") return tag.slice("license:".length);
  }
  return null;
}

interface RawDataset {
  id: string;
  author?: string;
  downloads?: number;
  likes?: number;
  lastModified?: string;
  private?: boolean;
  gated?: boolean | "auto" | "manual";
  tags?: string[];
  sha?: string;
  description?: string;
  cardData?: { license?: string | string[]; pretty_name?: string };
}

function toSummary(raw: RawDataset): HfDatasetSummary {
  return {
    repo: raw.id,
    author: raw.author ?? raw.id.split("/")[0] ?? null,
    downloads: raw.downloads ?? 0,
    likes: raw.likes ?? 0,
    lastModified: raw.lastModified ?? null,
    private: !!raw.private,
    gated: !!raw.gated,
    licenseName: licenseFrom(raw.tags, raw.cardData?.license),
  };
}

export async function searchDatasets(query: string, opts: HfRequestOptions & { limit?: number } = {}): Promise<HfDatasetSummary[]> {
  const params = new URLSearchParams({ search: query.trim(), limit: String(opts.limit ?? 20), sort: "downloads", direction: "-1" });
  const raw = await getJson<RawDataset[]>(`${HF_HUB}/api/datasets?${params}`, null, opts);
  return Array.isArray(raw) ? raw.map(toSummary) : [];
}

export async function getDataset(repo: string, opts: HfRequestOptions = {}): Promise<HfDatasetDetail> {
  const raw = await getJson<RawDataset>(`${HF_HUB}/api/datasets/${repo}`, repo, opts);
  return {
    ...toSummary(raw),
    sha: raw.sha ?? null,
    prettyName: raw.cardData?.pretty_name ?? null,
    description: raw.description?.trim() || null,
    tags: raw.tags ?? [],
  };
}

const SPLIT_ORDER = ["train", "validation", "test"];

function sortSplits(a: string, b: string): number {
  const ia = SPLIT_ORDER.indexOf(a);
  const ib = SPLIT_ORDER.indexOf(b);
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
}

export function groupParquetFiles(files: HfParquetFile[], rows: Map<string, number> = new Map()): HfConfigInfo[] {
  const byConfig = new Map<string, Map<string, HfParquetFile[]>>();
  for (const f of files) {
    const splits = byConfig.get(f.config) ?? new Map<string, HfParquetFile[]>();
    splits.set(f.split, [...(splits.get(f.split) ?? []), f]);
    byConfig.set(f.config, splits);
  }
  return [...byConfig.entries()].map(([config, splits]) => ({
    config,
    splits: [...splits.entries()]
      .sort(([a], [b]) => sortSplits(a, b))
      .map(([split, list]) => ({
        split,
        files: list.sort((x, y) => x.filename.localeCompare(y.filename, undefined, { numeric: true })),
        bytes: list.reduce((s, f) => s + f.size, 0),
        rows: rows.get(`${config}/${split}`) ?? null,
      })),
  }));
}

/** Guesses config and split for a Parquet file committed to a repo, following the Hub's own
 *  layouts: `data/train-00000-of-00002.parquet`, `<config>/train/0000.parquet`, `train.parquet`. */
export function splitFromRepoPath(path: string): { config: string; split: string } {
  const parts = path.split("/");
  const file = parts[parts.length - 1].toLowerCase();
  const segments = parts.slice(0, -1).map((p) => p.toLowerCase());
  const splitNames = ["train", "validation", "valid", "val", "test", "dev"];
  const normalise = (s: string) => (s === "valid" || s === "val" || s === "dev" ? "validation" : s);
  const inSegments = segments.find((s) => splitNames.includes(s));
  const inFile = splitNames.find((s) => new RegExp(`(^|[-_.])${s}([-_.]|$)`).test(file));
  const split = normalise(inSegments ?? inFile ?? "train");
  const configSegments = parts.slice(0, -1).filter((p) => !splitNames.includes(p.toLowerCase()) && p !== "data");
  return { config: configSegments[0] ?? "default", split };
}

export async function listParquet(repo: string, opts: HfRequestOptions & { revision?: string | null } = {}): Promise<HfParquetListing> {
  try {
    const parquet = await getJson<{ parquet_files?: { config: string; split: string; url: string; filename: string; size: number }[]; partial?: boolean }>(
      `${HF_VIEWER}/parquet?dataset=${encodeURIComponent(repo)}`,
      repo,
      opts,
    );
    const files = (parquet.parquet_files ?? []).map((f) => ({ config: f.config, split: f.split, url: f.url, filename: f.filename, size: f.size }));
    if (files.length > 0) {
      const rows = new Map<string, number>();
      try {
        const size = await getJson<{ size?: { splits?: { config: string; split: string; num_rows: number }[] } }>(`${HF_VIEWER}/size?dataset=${encodeURIComponent(repo)}`, repo, opts);
        for (const s of size.size?.splits ?? []) rows.set(`${s.config}/${s.split}`, s.num_rows);
      } catch {
        // Row counts are a nicety.
      }
      return { source: "converted", configs: groupParquetFiles(files, rows), partial: !!parquet.partial };
    }
  } catch (err) {
    if (err instanceof HfError && (err.kind === "auth" || err.kind === "gated")) throw err;
    // The viewer may not cover this dataset (e.g. private on a free account) — try the repo itself.
  }

  const revision = opts.revision || "main";
  const tree = await getJson<{ type: string; path: string; size?: number; lfs?: { size?: number } }[]>(
    `${HF_HUB}/api/datasets/${repo}/tree/${encodeURIComponent(revision)}?recursive=true`,
    repo,
    opts,
  );
  const files: HfParquetFile[] = tree
    .filter((e) => e.type === "file" && e.path.toLowerCase().endsWith(".parquet"))
    .map((e) => {
      const { config, split } = splitFromRepoPath(e.path);
      return {
        config,
        split,
        url: `${HF_HUB}/datasets/${repo}/resolve/${encodeURIComponent(revision)}/${e.path.split("/").map(encodeURIComponent).join("/")}`,
        filename: e.path,
        size: e.lfs?.size ?? e.size ?? 0,
      };
    });
  return { source: "repo", configs: groupParquetFiles(files), partial: false };
}

export async function whoami(token: string, opts: Omit<HfRequestOptions, "token"> = {}): Promise<{ name: string }> {
  const res = await hfFetch(`${HF_HUB}/api/whoami-v2`, { ...opts, token });
  if (res.status === 401) throw new HfError("Hugging Face rejected this token.", 401, "auth");
  if (!res.ok) throw await errorFor(res, null, true);
  const body = (await res.json()) as { name?: string };
  return { name: body.name ?? "unknown" };
}
