// What a Hugging Face refresh step needs to know without touching the network: how a dataset and a file inside it are written, the
// addresses the step reads, and what makes two readings the same. Pure, so the step's summary and settings can use it.

export const HF_HOST = "https://huggingface.co";

export interface HuggingFaceSettings {
  dataset: string;
  file?: string;
  revision?: string;
  restartToken?: number;
}

/** owner/dataset from what was typed: that, or a huggingface.co/datasets address. Null when it is neither. */
export function parseHuggingFaceDataset(raw: string): { owner: string; name: string } | null {
  const text = raw.trim();
  let segments: string[];
  if (/^https?:\/\//i.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (!/^(www\.)?huggingface\.co$/i.test(url.hostname)) return null;
    segments = url.pathname.split("/").filter(Boolean);
    if (segments[0]?.toLowerCase() !== "datasets") return null;
    segments = segments.slice(1, 3);
  } else {
    segments = text.replace(/\/+$/, "").split("/");
  }
  const slug = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  return segments.length === 2 && segments.every((s) => slug.test(s)) ? { owner: segments[0], name: segments[1] } : null;
}

export function huggingFaceDatasetProblem(raw: string): string | null {
  return parseHuggingFaceDataset(raw) ? null : "Write the dataset as owner/name, the way its Hugging Face page address ends (for example scikit-learn/iris).";
}

/** Why a file path inside a dataset can't be used, or null when it can (or when none was given). */
export function repoPathProblem(path: string | undefined): string | null {
  const value = path?.trim();
  if (!value) return null;
  if (value.startsWith("/") || value.includes("\\") || value.split("/").some((part) => part === ".." || part === "." || part === "")) return "Write the file's path inside the dataset, such as data/train.csv. No leading slash and no .. parts.";
  return null;
}

/** A branch, tag or commit: what follows `resolve/` on the Hub. Never anything that could change the address. */
export function revisionProblem(revision: string | undefined): string | null {
  const value = revision?.trim();
  if (!value) return null;
  return /^[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(value) && !value.includes("..") && !value.endsWith("/") && value.length <= 120 ? null : "That isn't a branch, tag or commit name.";
}

export const huggingFaceSignature = (settings: HuggingFaceSettings): string =>
  JSON.stringify({ hf: settings.dataset.trim().toLowerCase(), file: (settings.file ?? "").trim(), revision: (settings.revision ?? "").trim() || "main", restart: settings.restartToken ?? 0 });

/** The page of the Hub that says what a revision of a dataset holds: its commit and its files. */
export function datasetInfoUrl(ref: { owner: string; name: string }, revision: string): string {
  return `${HF_HOST}/api/datasets/${ref.owner}/${ref.name}/revision/${encodeURIComponent(revision)}`;
}

/** One file of a dataset at an exact commit (not a branch name, which can move between the check and the download). */
export function datasetFileUrl(ref: { owner: string; name: string }, commit: string, path: string): string {
  return `${HF_HOST}/datasets/${ref.owner}/${ref.name}/resolve/${encodeURIComponent(commit)}/${path.split("/").map(encodeURIComponent).join("/")}`;
}
