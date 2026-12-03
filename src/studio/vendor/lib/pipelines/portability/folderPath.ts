// Where a step may write inside the project folder. Pure and dependency-free, so a setting can be checked
// while it is typed and again when the pipeline is validated, with the same rules and the same words.
//
// A path is relative to the project folder and made of plain folder names. Nothing may climb out of the
// folder ("..", an absolute path, a drive letter), and the folders DLWAY or git own are off limits: a
// pipeline exporting "results" must never be able to overwrite the repository's own files.

export const MAX_FOLDER_DEPTH = 8;
export const MAX_SEGMENT_LENGTH = 100;

/** Top-level folders a step may not write into. */
const RESERVED_TOP_LEVEL = new Set([".git", ".dlway", "node_modules"]);
/** Names Windows refuses for a file or folder, with or without an extension. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const ILLEGAL_CHARACTERS = /[<>:"|?*\u0000-\u001f]/;
/** The same, for replacing every one (a global regex can't be shared with .test, which it makes stateful). */
const ILLEGAL_CHARACTERS_EVERYWHERE = new RegExp(ILLEGAL_CHARACTERS.source, "g");

export type FolderPathResult = { ok: true; segments: string[] } | { ok: false; message: string };

/** Splits and checks a folder path such as "exports/weekly". An empty path means the project folder itself. */
export function parseFolderPath(input: string): FolderPathResult {
  const trimmed = input.trim();
  if (trimmed === "") return { ok: true, segments: [] };
  if (/^[\\/]/.test(trimmed) || /^[a-zA-Z]:/.test(trimmed)) {
    return { ok: false, message: "Give a folder inside the project folder, not an absolute path or a drive." };
  }
  const segments = trimmed.split(/[\\/]+/).filter((s) => s !== "");
  if (segments.length > MAX_FOLDER_DEPTH) return { ok: false, message: `Use at most ${MAX_FOLDER_DEPTH} levels of folders.` };
  for (const segment of segments) {
    if (segment === "." || segment === "..") return { ok: false, message: 'A folder path can\'t contain "." or "..". It must stay inside the project folder.' };
    if (segment.length > MAX_SEGMENT_LENGTH) return { ok: false, message: `A folder name is too long (${MAX_SEGMENT_LENGTH} characters at most).` };
    if (ILLEGAL_CHARACTERS.test(segment)) return { ok: false, message: `"${segment}" has a character that can't be in a folder name (< > : " | ? * or a control character).` };
    if (/[. ]$/.test(segment)) return { ok: false, message: `"${segment}" ends with a dot or a space, which some systems don't allow.` };
    if (WINDOWS_RESERVED.test(segment)) return { ok: false, message: `"${segment}" is a name Windows reserves.` };
  }
  if (segments.length > 0 && RESERVED_TOP_LEVEL.has(segments[0].toLowerCase())) {
    return { ok: false, message: `"${segments[0]}" belongs to git or DLWAY, pick another folder.` };
  }
  return { ok: true, segments };
}

/** A file name that any system accepts, keeping the extension: illegal characters become "_". */
export function safeFileName(name: string, fallback = "file"): string {
  let cleaned = name
    .replace(ILLEGAL_CHARACTERS_EVERYWHERE, "_")
    .replace(/[\\/]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  if (cleaned === "" || cleaned === "." || cleaned === "..") cleaned = fallback;
  if (WINDOWS_RESERVED.test(cleaned)) cleaned = `_${cleaned}`;
  if (cleaned.length > MAX_SEGMENT_LENGTH) {
    const dot = cleaned.lastIndexOf(".");
    const extension = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : "";
    cleaned = cleaned.slice(0, MAX_SEGMENT_LENGTH - extension.length) + extension;
  }
  return cleaned;
}

/** "report.csv" -> "report (2).csv". */
export function numberedName(fileName: string, n: number): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? `${fileName.slice(0, dot)} (${n})${fileName.slice(dot)}` : `${fileName} (${n})`;
}
