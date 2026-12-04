// What a person has picked in a drive, worked out for the screen that shows it and the job that imports it: names, paths, totals, whether the files become one dataset or one each, and the
// job inputs. Pure, so the arithmetic is tested without a screen.

import type { DriveRef } from "@/lib/dataHub/model/types";
import { extensionOf } from "@/lib/objectStore/selection";
import { commonFolder, pathWithin } from "@/lib/objectStore/importJob";
import { choiceFor, exportChoices, isGoogleNative, unsupportedReason } from "./google/exportFormats";
import type { DriveImportItem, DriveImportJobInput } from "./importJob";
import type { DriveAccount, DriveItem, DriveProviderId } from "./types";

export { fitsInStorage } from "@/lib/objectStore/selection";

export interface PickedItem extends DriveItem {
  /** A Google-native file: the format chosen for it. */
  exportAs?: string;
  /** Where it sits in the dataset: its name, or "folder/name" for a file that came in with a folder. */
  path: string;
}

/** The file name an item is saved as: a Google file gets the extension of the format it is exported to. */
export function importName(item: Pick<DriveItem, "name" | "mimeType">, exportAs?: string): string {
  const choice = choiceFor(item.mimeType, exportAs ?? exportChoices(item.mimeType)[0]?.mimeType);
  const name = item.name.replace(/[\\/]/g, "-");
  return choice && !name.toLowerCase().endsWith(choice.extension) ? `${name}${choice.extension}` : name;
}

/** Why an item can't be imported, or null. */
export function blockedReason(item: Pick<DriveItem, "mimeType" | "canDownload" | "folder">): string | null {
  if (item.folder) return "Folders are taken as the files inside them.";
  if (item.canDownload === false) return "The owner of this file turned off downloading for viewers, or it is an online-only document (a Paper doc, for example).";
  return unsupportedReason(item.mimeType);
}

/** A picked item, with the default export format for a Google file. */
export function toPicked(item: DriveItem, prefix = ""): PickedItem {
  const exportAs = exportChoices(item.mimeType)[0]?.mimeType;
  const name = importName(item, exportAs);
  return { ...item, ...(exportAs ? { exportAs } : {}), path: prefix ? `${prefix}/${item.path && item.path !== item.name ? item.path : name}` : name };
}

/** Changes the export format of a picked Google file (and the extension in its path). */
export function withExport(item: PickedItem, exportAs: string): PickedItem {
  const slash = item.path.lastIndexOf("/");
  const name = importName(item, exportAs);
  return { ...item, exportAs, path: slash < 0 ? name : `${item.path.slice(0, slash + 1)}${name}` };
}

/** Two files with the same path become "name (2).csv": a dataset can't hold two files at one place. Returns the paths in order. */
export function uniquePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  return paths.map((path) => {
    if (!seen.has(path.toLowerCase())) {
      seen.add(path.toLowerCase());
      return path;
    }
    const slash = path.lastIndexOf("/");
    const dot = path.lastIndexOf(".");
    const stem = dot > slash + 1 ? path.slice(0, dot) : path;
    const ext = dot > slash + 1 ? path.slice(dot) : "";
    let n = 2;
    while (seen.has(`${stem} (${n})${ext}`.toLowerCase())) n++;
    const next = `${stem} (${n})${ext}`;
    seen.add(next.toLowerCase());
    return next;
  });
}

const TABLES = new Set([".csv", ".tsv", ".psv", ".parquet", ".xlsx", ".xlsm", ".xls", ".json", ".jsonl", ".ndjson", ".arrow", ".feather", ".orc", ".avro"]);

export type Layout = "each" | "folder";

/** One dataset per file for tables; together for pictures, sound, documents or a mix (a folder someone ticked stays together). */
export function defaultLayout(items: PickedItem[], hasFolders: boolean): Layout {
  if (hasFolders) return "folder";
  if (items.length <= 1) return "each";
  return items.every((i) => TABLES.has(extensionOf(i.path))) ? "each" : "folder";
}

export interface DriveSelectionSummary {
  /** Files that can be imported. */
  items: PickedItem[];
  blocked: { item: PickedItem; reason: string }[];
  bytes: number;
  /** Files whose size isn't known until they are exported. */
  unknownSizes: number;
  formats: { extension: string; count: number }[];
  /** The dataset's paths, for layout detection. */
  paths: string[];
}

export function summarizeDrive(picked: PickedItem[]): DriveSelectionSummary {
  const items: PickedItem[] = [];
  const blocked: DriveSelectionSummary["blocked"] = [];
  for (const item of picked) {
    const reason = blockedReason(item);
    if (reason) blocked.push({ item, reason });
    else items.push(item);
  }
  const counts = new Map<string, number>();
  for (const item of items) counts.set(extensionOf(item.path), (counts.get(extensionOf(item.path)) ?? 0) + 1);
  const root = commonFolder(items.map((i) => i.path));
  return {
    items,
    blocked,
    bytes: items.reduce((sum, i) => sum + i.size, 0),
    unknownSizes: items.filter((i) => i.size === 0 && isGoogleNative(i.mimeType)).length,
    formats: [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([extension, count]) => ({ extension, count })),
    paths: items.length === 1 ? [items[0].path.split("/").pop()!] : items.map((i) => pathWithin(i.path, root)),
  };
}

/** A name for the dataset: the file when there is one, else the folder they share, else the drive. */
export function suggestDriveName(items: PickedItem[], providerName: string): string {
  if (items.length === 1) return (items[0].path.split("/").pop() ?? providerName).replace(/\.[^.]+$/, "") || providerName;
  const folder = commonFolder(items.map((i) => i.path))
    .replace(/\/+$/, "")
    .split("/")
    .pop();
  return folder || `${providerName} files`;
}

export interface ImportPlanOptions {
  provider: DriveProviderId;
  account: Pick<DriveAccount, "id" | "label">;
  layout: Layout;
  datasetName: string;
  /** Folders ticked whole, so that a later check can count new files in them. */
  folders?: NonNullable<DriveRef["folders"]>;
}

const toImportItem = (item: PickedItem, path: string): DriveImportItem => ({
  id: item.id,
  ...(item.driveId ? { driveId: item.driveId } : {}),
  name: item.name,
  path,
  ...(item.mimeType ? { mimeType: item.mimeType } : {}),
  size: item.size,
  revision: item.revision,
  ...(item.exportAs ? { exportAs: item.exportAs } : {}),
  ...(item.shared ? { shared: true } : {}),
});

/** The background jobs an import is: one for all the files ("folder"), or one per file ("each"). Never holds a token. */
export function toImportInputs(picked: PickedItem[], options: ImportPlanOptions): DriveImportJobInput[] {
  const items = picked.filter((item) => !blockedReason(item));
  if (items.length === 0) return [];
  const base = { driveImport: true as const, provider: options.provider, accountId: options.account.id, accountLabel: options.account.label };
  if (options.layout === "folder" && (items.length > 1 || options.folders?.length)) {
    const root = commonFolder(items.map((i) => i.path));
    const relative = uniquePaths(items.map((i) => pathWithin(i.path, root)));
    // folder paths are recorded relative to the same root as the files, so a later check can place a new file
    const folders = options.folders?.map((f) => ({ ...f, path: pathWithin(f.path.endsWith("/") ? f.path : `${f.path}/`, root) }));
    return [{ ...base, layout: "folder", datasetName: options.datasetName, items: items.map((item, i) => toImportItem(item, relative[i])), ...(folders?.length ? { folders } : {}) }];
  }
  return items.map((item) => {
    const name = item.path.split("/").pop()!;
    return { ...base, layout: "single" as const, datasetName: name.replace(/\.[^.]+$/, "") || name, items: [toImportItem(item, name)] };
  });
}
