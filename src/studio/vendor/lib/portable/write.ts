// Puts an exported portable project into the project's folder, through the acknowledged folder service (lib/pipelines/portability/projectFolder.ts): every
// file is read back and its size checked before it counts as written, and a failure says which file it was and what had landed by then.
//
// Nothing the person edited is overwritten without being asked. A file the exporter wrote earlier is recorded in `dlway.json`'s `files` with its hash; if the
// file on disk still has that hash it is ours and is replaced; if it has another, it was edited, and the caller decides, per file: replace it, keep it (the
// new version is not written, and the index goes on recording the old hash, so the file stays "edited"), or keep both (the new version is written beside it
// as "name (2)"). A file that exists but was never recorded is treated the same way. `dlway.json` is written last, so a write that fails half-way leaves the
// old index, which is still true of what it lists.

import { describeFolderError, readBytesFrom, readFileFrom, writeFileInto, type WrittenFile } from "@/lib/pipelines/portability/projectFolder";
import type { BuiltProject } from "./export";
import { sha256 } from "./hash";
import { sha256Blob } from "./sha256Stream";
import { migrateProject } from "./migrate";
import { projectCompatibility, projectSchema, type Project } from "./schema";

export type FileStatus = "new" | "same" | "ours" | "edited" | "foreign";
export type FileDecision = "replace" | "keep" | "keep-both";

export interface PlannedFile {
  path: string;
  /** Empty when `blob` holds the file. */
  bytes: Uint8Array;
  /** A file the engine wrote to the browser's disk (a table's data file too big for the page): written to the folder from there, a piece at a time, never read into the page. */
  blob?: Blob;
  status: FileStatus;
}

export interface WritePlan {
  files: PlannedFile[];
  /** The files that need a decision: edited since the exporter wrote them, or there already without being ours. */
  conflicts: PlannedFile[];
}

export class PortableWriteError extends Error {
  constructor(
    readonly code: "INDEX_INVALID" | "INDEX_NEWER" | "INDEX_STALE" | "WRITE_FAILED",
    message: string,
    /** What had landed before it failed. */
    readonly written: WrittenFile[] = [],
  ) {
    super(message);
    this.name = "PortableWriteError";
  }
}

const split = (path: string): [string[], string] => {
  const parts = path.split("/");
  return [parts.slice(0, -1), parts[parts.length - 1]];
};
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);
const hashOf = async (bytes: Uint8Array) => `sha256:${await sha256(bytes)}`;

/** The project's `dlway.json` as it is on disk now: null when there is none, and an error when it is not one this writer may build on. */
export async function readProjectIndex(root: FileSystemDirectoryHandle): Promise<Project | null> {
  const bytes = await readBytesFrom(root, [], "dlway.json").catch((error) => {
    throw new PortableWriteError("WRITE_FAILED", describeFolderError(error));
  });
  if (!bytes) return null;
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new PortableWriteError("INDEX_INVALID", "dlway.json is in the project folder, but it is not valid JSON, so it was left alone. Move or fix it, then export again.");
  }
  const compatibility = projectCompatibility(json);
  if (compatibility === "invalid") throw new PortableWriteError("INDEX_INVALID", "dlway.json is in the project folder, but it is not a DLWAY portable project index, so it was left alone.");
  if (compatibility === "newer") throw new PortableWriteError("INDEX_NEWER", "This project was written by a newer version of the portable format than this Studio understands, so it was left alone. Update the Studio.");
  // An older format is brought up to this one before it is read (today there is only one, so this changes nothing).
  const migrated = migrateProject(json);
  if (!migrated.ok) throw new PortableWriteError(migrated.reason === "newer" ? "INDEX_NEWER" : "INDEX_INVALID", migrated.message);
  const parsed = projectSchema.safeParse(migrated.json);
  if (!parsed.success) throw new PortableWriteError("INDEX_INVALID", `dlway.json is not valid (${parsed.error.issues[0]?.path.join(".") || "root"}: ${parsed.error.issues[0]?.message}), so it was left alone.`);
  return parsed.data;
}

/** What writing the project would do to each file, without writing anything. */
export async function planWrite(root: FileSystemDirectoryHandle, built: BuiltProject, previous: Project | null): Promise<WritePlan> {
  const files: PlannedFile[] = [];
  for (const file of built.files) {
    if (file.path === "dlway.json") continue;
    const [segments, name] = split(file.path);
    const onDisk = await readBytesFrom(root, segments, name).catch((error) => {
      throw new PortableWriteError("WRITE_FAILED", `${file.path}: ${describeFolderError(error)}`);
    });
    let status: FileStatus;
    if (!onDisk) status = "new";
    else if (sameBytes(onDisk, file.bytes)) status = "same";
    else {
      const recorded = previous?.files[file.path];
      status = recorded === undefined ? "foreign" : recorded === (await hashOf(onDisk)) ? "ours" : "edited";
    }
    files.push({ path: file.path, bytes: file.bytes, status });
  }
  // A data file the engine wrote to the browser's disk is compared with what is in the folder by size and then by a streamed hash, and written from there.
  for (const reference of built.references) {
    if (!reference.blob) continue;
    const [segments, name] = split(reference.path);
    const existing = await readFileFrom(root, segments, name).catch((error) => {
      throw new PortableWriteError("WRITE_FAILED", `${reference.path}: ${describeFolderError(error)}`);
    });
    let status: FileStatus;
    if (!existing) status = "new";
    else {
      const hash = existing.size === reference.size ? await sha256Blob(existing) : null;
      if (hash === reference.sha256) status = "same";
      else {
        const recorded = previous?.files[reference.path];
        status = recorded === undefined ? "foreign" : recorded === `sha256:${hash ?? (await sha256Blob(existing))}` ? "ours" : "edited";
      }
    }
    files.push({ path: reference.path, bytes: new Uint8Array(0), blob: reference.blob, status });
  }
  return { files, conflicts: files.filter((f) => f.status === "edited" || f.status === "foreign") };
}

export interface WriteReport {
  written: WrittenFile[];
  /** Files already there with the same bytes. */
  unchanged: string[];
  /** Files the person chose to keep (and so were not written). */
  kept: string[];
  /** Files written beside an edited one, as [the file, where the new version went]. */
  keptBoth: [string, string][];
  bytes: number;
}

/**
 * Writes the project. `decisions` answers each conflict from `planWrite` (a conflict with no decision is kept, never overwritten). `onProgress` reports each
 * file as it lands. Throws `PortableWriteError("WRITE_FAILED")` with what had landed if a write fails, and `INDEX_STALE` if `dlway.json` changed on disk
 * since `previous` was read (another app wrote the project: read it again and export again).
 */
export async function writePortableProject(
  root: FileSystemDirectoryHandle,
  built: BuiltProject,
  previous: Project | null,
  decisions: Record<string, FileDecision> = {},
  onProgress?: (done: number, total: number, path: string) => void,
): Promise<WriteReport> {
  const current = await readProjectIndex(root);
  if ((current?.revision ?? 0) !== (previous?.revision ?? 0)) {
    throw new PortableWriteError("INDEX_STALE", "Another app has written this project's dlway.json since it was read (the DLWAY Desktop, say). Open the project again and export again, so nothing it wrote is lost.");
  }
  const plan = await planWrite(root, built, previous);
  const report: WriteReport = { written: [], unchanged: [], kept: [], keptBoth: [], bytes: 0 };
  const index = { ...built.project.files };
  let done = 0;

  for (const file of plan.files) {
    onProgress?.(done++, plan.files.length + 1, file.path);
    if (file.status === "same") {
      report.unchanged.push(file.path);
      continue;
    }
    const decision: FileDecision = file.status === "edited" || file.status === "foreign" ? (decisions[file.path] ?? "keep") : "replace";
    if (decision === "keep") {
      report.kept.push(file.path);
      // The index goes on saying what the exporter last wrote (or nothing), so the file on disk still reads as edited.
      if (previous?.files[file.path] !== undefined) index[file.path] = previous.files[file.path];
      else delete index[file.path];
      continue;
    }
    const [segments, name] = split(file.path);
    try {
      const result = await writeFileInto(root, segments, name, file.blob ?? file.bytes, decision === "keep-both" ? "rename" : "replace");
      report.written.push(result);
      report.bytes += result.bytes;
      if (decision === "keep-both") {
        report.keptBoth.push([file.path, result.path]);
        if (previous?.files[file.path] !== undefined) index[file.path] = previous.files[file.path];
        else delete index[file.path];
      }
    } catch (error) {
      throw new PortableWriteError("WRITE_FAILED", `${file.path} was not written: ${describeFolderError(error)}${report.written.length ? ` (${report.written.length} file(s) had been written before it.)` : ""}`, report.written);
    }
  }

  // The index last, as the files it now records really are.
  const project = projectSchema.parse({ ...built.project, files: index });
  const bytes = new TextEncoder().encode(JSON.stringify(project, null, 2) + "\n");
  try {
    const result = await writeFileInto(root, [], "dlway.json", bytes, "replace");
    report.written.push(result);
    report.bytes += result.bytes;
  } catch (error) {
    throw new PortableWriteError("WRITE_FAILED", `dlway.json was not written: ${describeFolderError(error)}`, report.written);
  }
  onProgress?.(plan.files.length + 1, plan.files.length + 1, "dlway.json");
  return report;
}
