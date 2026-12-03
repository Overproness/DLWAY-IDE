export interface SplitPath {
  dir: string;
  base: string;
}

/** Splits an archive entry path ("data/train.csv") into directory and file-name parts. */
export function splitEntryPath(entryPath: string): SplitPath {
  const idx = entryPath.lastIndexOf("/");
  return idx === -1
    ? { dir: "", base: entryPath }
    : { dir: entryPath.slice(0, idx), base: entryPath.slice(idx + 1) };
}

/** Strips a known archive extension (.zip/.gz/.tar) to get a base name usable as a folder. */
export function archiveBaseName(fileName: string): string {
  return fileName.replace(/\.(zip|gz|tar|7z)$/i, "") || fileName;
}

/** Joins folder-path segments (any of which may be empty) with "/". */
export function joinFolderPath(...segments: (string | undefined)[]): string | undefined {
  const joined = segments.filter((s): s is string => !!s).join("/");
  return joined || undefined;
}
