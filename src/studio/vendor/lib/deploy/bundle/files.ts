// A bundle is a list of files. These are the pieces everything that makes or reads one shares.

export interface BundleFile {
  /** Path inside the bundle, forward slashes, no leading slash. */
  path: string;
  bytes: Uint8Array;
  contentType: string;
}

const encoder = new TextEncoder();

export function textFile(path: string, text: string, contentType: string): BundleFile {
  return { path, bytes: encoder.encode(text), contentType };
}

export function jsonFile(path: string, value: unknown, pretty = false): BundleFile {
  return textFile(path, JSON.stringify(value, null, pretty ? 2 : undefined), "application/json");
}

/** "sha256-<hex>" of some bytes. */
export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return "sha256-" + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function decodeText(file: BundleFile): string {
  return new TextDecoder().decode(file.bytes);
}

/** The files as the in-memory source the runtime reads. */
export function asMemoryFiles(files: BundleFile[]): Record<string, Uint8Array> {
  return Object.fromEntries(files.map((f) => [f.path, f.bytes]));
}

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html",
  js: "text/javascript",
  json: "application/json",
  md: "text/markdown",
  bin: "application/octet-stream",
  css: "text/css",
  py: "text/x-python",
  txt: "text/plain",
  svg: "image/svg+xml",
  webmanifest: "application/manifest+json",
  mjs: "text/javascript",
};

export function contentTypeOf(path: string): string {
  return CONTENT_TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";
}
