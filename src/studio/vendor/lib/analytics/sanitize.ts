// Everything that leaves the browser as usage information passes through here first. The aim is
// that no dataset content, file name, code, key or address can ride along inside an error message
// or a button label. The server runs the same scrub again before anything is forwarded.

const URL_PATTERN = /\b(?:https?|wss?|ftp|file):\/\/\S+/gi;
const EMAIL_PATTERN = /[^\s@<>()[\]"']+@[^\s@<>()[\]"']+\.[A-Za-z]{2,}/g;
const QUOTED_PATTERN = /"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’|`[^`]*`/g;
const PATH_PATTERN = /(?:[A-Za-z]:\\|~?\/)[^\s"'`]*[\\/][^\s"'`]*|\b[\w.-]+(?:[\\/][\w.-]+){2,}/g;
const FILE_PATTERN = /\b[\w-]+(?:\.[\w-]+)*\.(?:csv|tsv|json|jsonl|ndjson|parquet|xlsx?|txt|md|py|ipynb|js|ts|tsx|jsx|html?|xml|ya?ml|toml|sql|db|sqlite3?|pdf|docx?|pptx?|png|jpe?g|gif|svg|webp|zip|tar|gz|bz2|7z|onnx|pt|pth|safetensors|h5|hdf5|npy|npz|pkl|pickle|log|env|pem|key)\b/gi;
const LONG_TOKEN_PATTERN = /\b[A-Za-z0-9_-]{24,}\b/g;
const LONG_NUMBER_PATTERN = /\b\d{6,}\b/g;

/** Replaces anything that could identify a person, a file or a secret, then limits the length. */
export function scrubText(input: unknown, max = 120): string {
  if (input === null || input === undefined) return "";
  let text = typeof input === "string" ? input : input instanceof Error ? input.message : String(input);
  text = text
    .replace(URL_PATTERN, "<url>")
    .replace(EMAIL_PATTERN, "<email>")
    .replace(QUOTED_PATTERN, "<text>")
    .replace(PATH_PATTERN, "<path>")
    .replace(FILE_PATTERN, "<file>")
    .replace(LONG_TOKEN_PATTERN, "<id>")
    .replace(LONG_NUMBER_PATTERN, "<number>")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 3).trimEnd()}...` : text;
}
