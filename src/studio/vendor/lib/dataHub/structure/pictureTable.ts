// A table of pictures made from a folder dataset, for training. A folder added through the Add data wizard is kept as one dataset of files for the Structure manager:
// a tree, with no rows, so Fine-Tune and the Model Builder (which read a table) have nothing to read from it. A folder dropped on the Data Hub's library page is read
// into a table instead, one row for each picture. This builds the same table from the tree the wizard kept, so a person who added the folder with the wizard does not have
// to add it again: `media_ref` names each picture's stored file (its content hash, which lib/dataHub/mediaStore.ts's resolveMediaRef finds), `label` is its class, and the
// columns are the ones the library's table has, in the same order (components/studio/DataHub.tsx's buildMediaManifestRow), so everything that reads one reads this.
//
// Nothing here is copied: the table points at the files the folder dataset already holds, which is why that dataset has to stay while the table is used.
//
// Pure: the files, their classes and their splits are handed in.

import type { DataFrame } from "@/lib/ml/preprocessing/types";
import type { ImageDimensions } from "./imageDimensions";

export interface PictureFile {
  /** Where it is in the tree, as the Structure manager shows it: "train/cats/0001.jpg". */
  path: string;
  /** The content hash of its stored file: what a row's `media_ref` is. */
  hash: string;
  size: number;
}

export interface PictureTableInput {
  /** The pictures, in the order the rows are to have. */
  files: readonly PictureFile[];
  /** path → class. A picture with no class has an empty `label`. */
  classByPath: Readonly<Record<string, string>>;
  /** path → split, from the Splits tab; leaves out the `split` column when none is assigned. */
  splitByPath?: Readonly<Record<string, string>>;
  /** path → width and height, when they were worked out (the Manifest tab's "dimensions" option); leaves out the columns when none were. */
  dimensionsByPath?: Readonly<Record<string, ImageDimensions | null>>;
}

const dirOf = (path: string): string => {
  const at = path.lastIndexOf("/");
  return at === -1 ? "" : path.slice(0, at);
};
const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** An ImageFolder's classes: each picture is of the class named by the folder it is in ("train/cats/0001.jpg" is a cat). A picture in no folder has none. */
export function classesFromFolders(paths: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const path of paths) {
    const dir = dirOf(path);
    if (dir) out[path] = dir.slice(dir.lastIndexOf("/") + 1);
  }
  return out;
}

export function buildPictureTable(input: PictureTableInput): DataFrame {
  const { files, classByPath, splitByPath, dimensionsByPath } = input;
  const hasDimensions = !!dimensionsByPath && Object.keys(dimensionsByPath).length > 0;
  const hasSplits = !!splitByPath && files.some((file) => !!splitByPath[file.path]);
  return {
    rowCount: files.length,
    columns: [
      // The path is unique in a tree, and it is the same every time the table is made, so it names the row.
      { name: "sample_id", type: "string", values: files.map((file) => file.path) },
      { name: "media_ref", type: "string", values: files.map((file) => file.hash) },
      { name: "file_name", type: "string", values: files.map((file) => nameOf(file.path)) },
      { name: "folder", type: "string", values: files.map((file) => dirOf(file.path)) },
      { name: "size_bytes", type: "int64", values: files.map((file) => file.size) },
      ...(hasDimensions
        ? ([
            { name: "width", type: "int64", values: files.map((file) => dimensionsByPath![file.path]?.width ?? null) },
            { name: "height", type: "int64", values: files.map((file) => dimensionsByPath![file.path]?.height ?? null) },
          ] as { name: string; type: "int64"; values: (number | null)[] }[])
        : []),
      { name: "label", type: "string", values: files.map((file) => classByPath[file.path] ?? "") },
      ...(hasSplits ? [{ name: "split", type: "string" as const, values: files.map((file) => splitByPath![file.path] ?? null) }] : []),
    ],
  };
}

/** How many different classes a table of pictures has: what to say before it is made, so a table of one class (every picture in one folder) is not a surprise. */
export function countClasses(table: Pick<DataFrame, "columns">): number {
  const label = table.columns.find((column) => column.name === "label");
  return new Set((label?.values ?? []).filter((value): value is string => typeof value === "string" && value !== "")).size;
}
