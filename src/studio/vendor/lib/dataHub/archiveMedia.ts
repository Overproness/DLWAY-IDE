// What an archive's entries are, before any of them is imported: pictures, sound and scans on one side, everything else on the other, with the junk a zip tool leaves behind dropped.
//
// A zip of 25,000 photos (a cats-and-dogs set) is one dataset with 25,000 rows, the way a folder of them already is, not 25,000 datasets of one row. The import (DataHub.tsx) takes the
// media entries from here and builds one table; the others (a labels file, a readme's table) are imported one by one as before.

import "./formats"; // registers the formats the sniffer looks through
import { sniffFormat } from "./formats/sniff";

/** The formats whose files become rows of a media table rather than tables of their own. */
export const MEDIA_FORMAT_IDS: ReadonlySet<string> = new Set(["image", "tiff", "heic", "audio", "video", "nifti", "dicom"]);

export function isMediaFormat(formatId: string): boolean {
  return MEDIA_FORMAT_IDS.has(formatId);
}

/** A resource-fork copy (`__MACOSX/._cat.jpg`), a folder listing or a thumbnail cache: files a zip tool adds that the person never put there. */
export function isArchiveJunk(path: string): boolean {
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 0) return true;
  if (parts.some((part) => part === "__MACOSX")) return true;
  const base = parts[parts.length - 1];
  return base.startsWith("._") || base === ".DS_Store" || base === "Thumbs.db" || base === "desktop.ini";
}

const HEAD_BYTES = 4096;
const TAIL_BYTES = 16;

/** The format of an entry from its name and its first bytes, without making a File of it (a File copies the bytes). */
export function archiveEntryFormat(base: string, data: Uint8Array): string {
  const size = data.byteLength;
  return sniffFormat({
    name: base,
    size,
    head: data.subarray(0, HEAD_BYTES),
    tail: size > HEAD_BYTES ? data.subarray(Math.max(0, size - TAIL_BYTES)) : undefined,
  }).formatId;
}

export interface SortedArchiveEntry<T> {
  entry: T;
  dir: string;
  base: string;
  formatId: string;
}

export interface SortedArchive<T> {
  media: SortedArchiveEntry<T>[];
  others: SortedArchiveEntry<T>[];
  /** Files left out because a zip tool adds them for itself (`__MACOSX/…`, `.DS_Store`). Directory entries are not files and are not counted. */
  skipped: number;
}

/**
 * Splits an archive's entries into media and the rest, in the archive's order. With fewer than `minMedia` media entries they stay with the others (a zip with one photo and a
 * spreadsheet is two things, not a table of one picture).
 */
export function sortArchiveEntries<T extends { path: string; data: Uint8Array }>(
  entries: readonly T[],
  split: (path: string) => { dir: string; base: string },
  minMedia = 2,
): SortedArchive<T> {
  const media: SortedArchiveEntry<T>[] = [];
  const others: SortedArchiveEntry<T>[] = [];
  let skipped = 0;
  for (const entry of entries) {
    const { dir, base } = split(entry.path);
    if (!base) continue; // a directory
    if (isArchiveJunk(entry.path)) {
      skipped++;
      continue;
    }
    const formatId = archiveEntryFormat(base, entry.data);
    (isMediaFormat(formatId) ? media : others).push({ entry, dir, base, formatId });
  }
  if (media.length < minMedia) {
    // Back in archive order with the others.
    const all = [...others, ...media];
    const order = new Map(entries.map((entry, index) => [entry, index] as const));
    all.sort((a, b) => (order.get(a.entry) ?? 0) - (order.get(b.entry) ?? 0));
    return { media: [], others: all, skipped };
  }
  return { media, others, skipped };
}

/** "a.csv", "a.csv and b.txt", "a.csv, b.txt, c.md and 4 more". */
export function nameList(names: readonly string[], show = 3): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length <= show) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.slice(0, show).join(", ")} and ${(names.length - show).toLocaleString()} more`;
}

export interface ArchiveImportReport {
  /** The archive's file name. */
  archive: string;
  /** Pictures, sounds or scans read into the one table. */
  mediaRows: number;
  /** Media files that could not be read, so are not rows of the table. */
  unreadable: readonly string[];
  /** The other files, each imported as a dataset of its own. */
  separate: readonly string[];
  /** Files a zip tool adds for itself (`__MACOSX/…`, `.DS_Store`), not imported. */
  skipped: number;
}

/**
 * What the person is told after an archive is imported, when anything in it did not simply become a row of the picture table: nothing is dropped without saying so, and what
 * became a dataset of its own is named, so the person decides what to keep (DLWAY deletes none of it). Null when there is nothing to say.
 */
export function describeArchiveImport(report: ArchiveImportReport): { title: string; description: string } | null {
  const lines: string[] = [];
  if (report.separate.length > 0) {
    const one = report.separate.length === 1;
    lines.push(
      report.mediaRows > 0
        ? `${nameList(report.separate)} ${one ? "was" : "were"} in it as well, and ${one ? "is now a dataset of its own" : "each is now a dataset of its own"}, so nothing in the archive was left out. Delete ${one ? "it" : "any of them"} in the Data Hub if you do not need ${one ? "it" : "them"}.`
        : `${report.separate.length.toLocaleString()} ${one ? "file is" : "files are"} now ${one ? "a dataset" : "datasets"} of ${one ? "its" : "their"} own: ${nameList(report.separate)}.`,
    );
  }
  if (report.unreadable.length > 0) {
    const one = report.unreadable.length === 1;
    lines.push(`${report.unreadable.length.toLocaleString()} ${one ? "file" : "files"} could not be read, so ${one ? "it is" : "they are"} not in the table: ${nameList(report.unreadable)}. The archive itself still has ${one ? "it" : "them"}.`);
  }
  if (report.skipped > 0) {
    lines.push(`${report.skipped.toLocaleString()} ${report.skipped === 1 ? "file" : "files"} that a zip tool adds for itself (such as __MACOSX and .DS_Store) ${report.skipped === 1 ? "was" : "were"} not imported.`);
  }
  // A picture archive with nothing else in it, or a plain archive of tables (each one a dataset, as always), needs no message.
  if (lines.length === 0 || (report.mediaRows === 0 && report.unreadable.length === 0 && report.skipped === 0)) return null;
  const title = report.mediaRows > 0 ? `${report.archive}: ${report.mediaRows.toLocaleString()} ${report.mediaRows === 1 ? "file is" : "files are"} one dataset` : `${report.archive} is imported`;
  return { title, description: lines.join(" ") };
}
