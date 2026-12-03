import type { LakeFolder } from "./types";

/** A lake folder over files the browser handed over (a dropped folder, a directory picker): each with its path inside the folder. */
export function folderFromFiles(files: { relativePath: string; file: File | Blob }[]): LakeFolder {
  const byPath = new Map(files.map((f) => [f.relativePath.replace(/^\/+/, ""), f.file]));
  return {
    paths: () => [...byPath.keys()],
    read: async (path) => {
      const file = byPath.get(path);
      if (!file) throw new Error(`There is no file ${path} in the folder.`);
      return new Uint8Array(await file.arrayBuffer());
    },
    file: async (path) => {
      const file = byPath.get(path);
      if (!file) throw new Error(`There is no file ${path} in the folder.`);
      return file;
    },
  };
}

/** A lake folder over bytes or text held in memory, by path. */
export function folderFromMap(contents: Record<string, Uint8Array | string>): LakeFolder {
  const bytes = (v: Uint8Array | string): Uint8Array => (typeof v === "string" ? new TextEncoder().encode(v) : v);
  return {
    paths: () => Object.keys(contents),
    read: async (path) => {
      if (!(path in contents)) throw new Error(`There is no file ${path} in the folder.`);
      return bytes(contents[path]);
    },
    file: async (path) => {
      if (!(path in contents)) throw new Error(`There is no file ${path} in the folder.`);
      return new File([bytes(contents[path]) as BlobPart], path.split("/").pop() ?? path);
    },
  };
}

export const joinPath = (root: string, rest: string): string => (root === "" ? rest : `${root}/${rest}`);
