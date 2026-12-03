// What a person has picked in a bucket, worked out for the screen that shows it and the job that imports it: how much, of what kind, where the dataset's folder layout starts and what to
// call it. Pure, so the arithmetic is tested without a screen.

import { commonFolder, pathWithin } from "./importJob";
import { isArchived, type ObjectEntry } from "./types";

export interface SelectionSummary {
  /** Files that can be imported (archived ones are counted apart: they cannot be read until restored). */
  count: number;
  bytes: number;
  archived: number;
  /** The folder the dataset's paths are relative to. */
  root: string;
  /** Lowercase extension → how many, most first: ".csv" → 3. Files with none count under "(none)". */
  formats: { extension: string; count: number }[];
  /** The dataset's paths, for layout detection. */
  paths: string[];
}

export const extensionOf = (key: string): string => {
  const name = key.split("/").pop() ?? key;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "(none)";
};

/** Where the dataset's folder layout starts: the one folder picked as a whole, or else the deepest folder that holds everything picked. */
export function rootFor(keys: string[], pickedFolders: string[]): string {
  if (keys.length === 0) return "";
  if (pickedFolders.length === 1 && keys.every((key) => key.startsWith(pickedFolders[0]))) return pickedFolders[0];
  return commonFolder(keys);
}

export function summarize(selected: ObjectEntry[], pickedFolders: string[] = []): SelectionSummary {
  const readable = selected.filter((entry) => !isArchived(entry));
  const root = rootFor(readable.map((entry) => entry.key), pickedFolders);
  const counts = new Map<string, number>();
  for (const entry of readable) counts.set(extensionOf(entry.key), (counts.get(extensionOf(entry.key)) ?? 0) + 1);
  return {
    count: readable.length,
    bytes: readable.reduce((sum, entry) => sum + entry.size, 0),
    archived: selected.length - readable.length,
    root,
    formats: [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([extension, count]) => ({ extension, count })),
    paths: readable.length === 1 ? [readable[0].key.split("/").pop()!] : readable.map((entry) => pathWithin(entry.key, root)),
  };
}

/** A name for the dataset: the file when one file was picked, else the folder it came from, else the bucket. */
export function suggestName(root: string, selected: ObjectEntry[], bucket: string): string {
  if (selected.length === 1) {
    const file = (selected[0].key.split("/").pop() ?? "").replace(/\.[^.]+$/, "");
    if (file) return file;
  }
  return root.replace(/\/+$/, "").split("/").pop() || bucket;
}

/** Whether `bytes` fit in what the browser has left, by the 80% rule the Hugging Face source uses (the rest is room for the index and the profile). */
export const fitsInStorage = (bytes: number, freeBytes: number | null): boolean => freeBytes === null || bytes <= freeBytes * 0.8;
