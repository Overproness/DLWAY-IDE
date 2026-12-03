// What a Kaggle refresh step needs to know without touching the network: how a dataset is written, which file of a download to read,
// and what makes two readings the same. Pure, so the step's summary and settings can use it without loading the download code.

export type KaggleRefreshSettings = { dataset: string; fileName?: string; restartToken?: number };

/** A file this large is not read into a browser tab. */
export const MAX_KAGGLE_FILE_BYTES = 100 * 1024 * 1024;

const TABLE_FILE = /\.(csv|tsv|txt|json|jsonl|ndjson|parquet|xlsx|xls|feather|arrow)$/i;

export const kaggleSignature = (config: KaggleRefreshSettings): string =>
  JSON.stringify({ kaggle: config.dataset.trim().toLowerCase(), file: (config.fileName ?? "").trim(), restart: config.restartToken ?? 0 });

/** owner/dataset, or what a Kaggle page address holds (its first two path segments after /datasets/); null when it is neither. */
export function parseKaggleDataset(raw: string): { ownerSlug: string; datasetSlug: string } | null {
  const text = raw.trim();
  let segments: string[];
  if (/^https?:\/\//i.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (!/^(www\.)?kaggle\.com$/i.test(url.hostname)) return null;
    segments = url.pathname.split("/").filter(Boolean);
    if (segments[0]?.toLowerCase() === "datasets") segments = segments.slice(1);
    segments = segments.slice(0, 2);
  } else {
    segments = text.replace(/\/+$/, "").split("/");
  }
  const slug = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  return segments.length === 2 && segments.every((s) => slug.test(s)) ? { ownerSlug: segments[0], datasetSlug: segments[1] } : null;
}

/** Why this can't be used, or null when it can. */
export function kaggleDatasetProblem(raw: string): string | null {
  return parseKaggleDataset(raw) ? null : "Write the dataset as owner/dataset, the way its Kaggle page address ends (for example zynicide/wine-reviews).";
}

/** The table file to read out of a Kaggle archive's file list, or what is wrong. */
export function chooseTableFile(names: string[], wanted: string | undefined): { ok: true; name: string } | { ok: false; message: string } {
  const files = names.filter((n) => !n.endsWith("/") && !n.startsWith("__MACOSX/") && !/(^|\/)\./.test(n));
  const tables = files.filter((n) => TABLE_FILE.test(n));
  const want = wanted?.trim();
  if (want) {
    const found = files.find((n) => n === want) ?? files.find((n) => n.toLowerCase() === want.toLowerCase()) ?? files.find((n) => n.toLowerCase().split("/").pop() === want.toLowerCase());
    if (found) return { ok: true, name: found };
    return { ok: false, message: `The download has no file called "${want}". Its table files are: ${tables.slice(0, 10).join(", ") || "none"}${tables.length > 10 ? ", …" : ""}.` };
  }
  if (tables.length === 1) return { ok: true, name: tables[0] };
  if (tables.length === 0) return { ok: false, message: `The download has no table file (CSV, JSON, Parquet or Excel) to read. It holds ${files.slice(0, 6).join(", ") || "nothing"}${files.length > 6 ? ", …" : ""}.` };
  return { ok: false, message: `The download has ${tables.length} table files: ${tables.slice(0, 10).join(", ")}${tables.length > 10 ? ", …" : ""}. Name the one to read in this step's settings.` };
}
