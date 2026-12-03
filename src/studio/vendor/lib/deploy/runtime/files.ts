// Where a bundle's files come from: fetched from the address a page was served from, or handed over from memory (the Studio's
// preview gives the runtime the very files it will download, and a single-file page carries them inside itself). The runtime
// reads through this one interface and cannot tell which.

export interface FileSource {
  read(path: string): Promise<ArrayBuffer>;
  readText(path: string): Promise<string>;
}

/** Joins a path to a base address the way a browser resolves a relative URL, without needing a URL for a relative base. */
function resolve(base: string, path: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/")) return path;
  return base.endsWith("/") || base === "" ? base + path : `${base}/${path}`;
}

/** Files fetched relative to `base` ("./", an address). */
export function fetchSource(base = "./", fetchFn: typeof fetch = (...args) => fetch(...args)): FileSource {
  const get = async (path: string) => {
    const response = await fetchFn(resolve(base, path));
    if (!response.ok) throw new Error(`Could not load ${path} (${response.status}).`);
    return response;
  };
  return {
    read: async (path) => (await get(path)).arrayBuffer(),
    readText: async (path) => (await get(path)).text(),
  };
}

export type MemoryFile = string | Uint8Array | ArrayBuffer;

function bytesOf(file: MemoryFile): Uint8Array {
  if (typeof file === "string") return new TextEncoder().encode(file);
  return file instanceof Uint8Array ? file : new Uint8Array(file);
}

/** Decodes the base64 a single-file page stores its files as. */
export function bytesFromBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Files held in memory, by their path in the bundle. */
export function memorySource(files: Record<string, MemoryFile>): FileSource {
  const find = (path: string) => {
    const normal = path.replace(/^\.\//, "");
    const file = files[normal];
    if (file === undefined) throw new Error(`Could not load ${path}: it is not in the bundle.`);
    return bytesOf(file);
  };
  return {
    read: async (path) => {
      const bytes = find(path);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    },
    readText: async (path) => new TextDecoder().decode(find(path)),
  };
}

/** The directory part of a path ("model/model.json" → "model/"). */
export function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash + 1);
}
