// Keeping a drive dataset current. "Check" looks at each file the dataset was made from again (and lists any folder that was taken whole) and compares it with what was recorded at import:
// which files changed, which are new, which are gone. Nothing polls; the person asks. "Pull" makes the next version: files that have not changed keep the bytes already stored, so only
// what changed crosses the network.
//
// A dataset made of one file gets the new file as its new version, read with the settings detected for it (the parse options chosen at the first import are not kept with a version).

import type { JobContext } from "@/lib/jobs/types";
import { detectFileFormat } from "@/lib/dataHub/formats/detectFile";
import type { DriveItemRef, DriveRef } from "@/lib/dataHub/model/types";
import { addSyncedVersion, type SyncedBlob } from "@/lib/dataHub/remoteSync";
import { getBlobByHash, releaseBlob } from "@/lib/dataHub/storage/opfs";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { fitsInStorage } from "@/lib/objectStore/selection";
import { jobLedger } from "./download";
import { exportChoices } from "./google/exportFormats";
import { fetchDriveItems, itemRef, type DriveImportJobInput } from "./importJob";
import { driveProvider } from "./provider";
import { blockedReason, importName, uniquePaths } from "./selection";
import { DriveError, PROVIDER_NAME, type DriveItem, type DriveProvider, type DriveProviderId } from "./types";

export type DriveDiffEntry = DriveItem & { path: string; exportAs?: string };

export interface DriveDiff {
  /** New files under a folder that was taken whole. */
  added: DriveDiffEntry[];
  /** Files whose content is not what was recorded. */
  changed: DriveDiffEntry[];
  /** Files recorded at import that are no longer there. */
  removed: DriveItemRef[];
  unchanged: DriveItemRef[];
  /** What a pull would download. */
  bytesToFetch: number;
}

export interface DrivePullInput {
  drivePull: true;
  datasetId: string;
  /** The version the check was made against: a pull onto a dataset that has moved on since is refused rather than mixed. */
  versionId: string;
  provider: DriveProviderId;
  /** The account to read with (the one the dataset records, or the one signed in here). */
  accountId: string;
}

function differs(recorded: DriveItemRef, now: DriveItem): boolean {
  if (recorded.revision && now.revision) return recorded.revision !== now.revision;
  if (recorded.checksum && now.checksum && recorded.checksum.kind === now.checksum.kind) return recorded.checksum.value !== now.checksum.value;
  // an exported file's size says nothing about the file in the drive
  return !recorded.exportedAs && recorded.size !== now.size;
}

/** Compares what was found with what was recorded. `found` is what the drive says now, by id; `added` are the new files in watched folders. Pure. */
export function diffDrive(recorded: DriveItemRef[], found: Map<string, DriveItem>, added: DriveDiffEntry[]): DriveDiff {
  const changed: DriveDiffEntry[] = [];
  const removed: DriveItemRef[] = [];
  const unchanged: DriveItemRef[] = [];
  for (const item of recorded) {
    const now = found.get(item.id);
    if (!now) removed.push(item);
    else if (differs(item, now)) changed.push({ ...now, path: item.path, ...(item.exportedAs ? { exportAs: item.exportedAs } : {}), ...(item.shared ? { shared: true } : {}) });
    else unchanged.push(item);
  }
  return { added, changed, removed, unchanged, bytesToFetch: [...added, ...changed].reduce((sum, i) => sum + i.size, 0) };
}

export const hasDriveChanges = (diff: DriveDiff) => diff.added.length + diff.changed.length + diff.removed.length > 0;

/** What a check found, in a sentence. */
export function describeDriveDiff(diff: DriveDiff, provider: DriveProviderId): string {
  if (!hasDriveChanges(diff)) return `Up to date with ${PROVIDER_NAME[provider]}.`;
  const parts = [diff.changed.length && `${diff.changed.length.toLocaleString()} changed`, diff.added.length && `${diff.added.length.toLocaleString()} new`, diff.removed.length && `${diff.removed.length.toLocaleString()} removed`].filter(Boolean);
  return `${parts.join(", ")} in ${PROVIDER_NAME[provider]} since this version.`;
}

const isNotFound = (error: unknown) => error instanceof DriveError && error.kind === "not-found";

/** Looks at everything the dataset depends on. A file or folder that is gone is not an error: it is what "removed" means. */
export async function listForDriveCheck(provider: DriveProvider, accountId: string, ref: Pick<DriveRef, "items" | "folders">, signal?: AbortSignal): Promise<{ found: Map<string, DriveItem>; added: DriveDiffEntry[] }> {
  const found = new Map<string, DriveItem>();
  const added: DriveDiffEntry[] = [];
  const tracked = new Set(ref.items.map((i) => i.id));
  const watched = provider.listFolder ? (ref.folders ?? []) : [];
  const inWatched = (path: string) => watched.some((folder) => folder.path === "" || path.startsWith(folder.path));
  for (const folder of watched) {
    let list: DriveItem[];
    try {
      list = await provider.listFolder!(accountId, folder, signal);
    } catch (error) {
      if (isNotFound(error)) continue;
      throw error;
    }
    for (const item of list) {
      found.set(item.id, item);
      if (!tracked.has(item.id) && !blockedReason(item)) added.push({ ...item, path: `${folder.path}${item.path ?? item.name}`, ...(folder.shared ? { shared: true } : {}) });
    }
  }
  for (const recorded of ref.items) {
    // a file inside a watched folder is there only if the listing has it (one moved out of it counts as removed)
    if (found.has(recorded.id) || inWatched(recorded.path)) continue;
    try {
      found.set(recorded.id, await provider.describe(accountId, { id: recorded.id, driveId: recorded.driveId, shared: recorded.shared }, signal));
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
  // a new file must not land on the path of one that stays (a file deleted and put back under the same name takes its old place)
  const kept = ref.items.filter((i) => found.has(i.id)).map((i) => i.path);
  const sorted = added.sort((a, b) => a.path.localeCompare(b.path));
  const paths = uniquePaths([...kept, ...sorted.map((i) => i.path)]).slice(kept.length);
  return { found, added: sorted.map((item, i) => ({ ...item, path: paths[i] })) };
}

/** Checks a drive dataset for changes since its current version was made. */
export async function checkDrive(ref: DriveRef, options: { accountId?: string; provider?: DriveProvider; signal?: AbortSignal } = {}): Promise<DriveDiff> {
  const provider = options.provider ?? (await driveProvider(ref.provider));
  const name = PROVIDER_NAME[ref.provider];
  const accountId = options.accountId || ref.accountId;
  if (!accountId) throw new DriveError("auth", `Sign in to ${name} to check this dataset.`, { reauth: { provider: ref.provider, accountId: "" } });
  await provider.ensureSignedIn(accountId, { shared: ref.items.some((i) => i.shared) });
  const { found, added } = await listForDriveCheck(provider, accountId, ref, options.signal);
  if (found.size === 0 && ref.items.length > 0 && accountId !== ref.accountId) {
    throw new DriveError("not-found", `This account can't see any of the dataset's files. Sign in with the account that imported it${ref.accountLabel ? ` (${ref.accountLabel})` : ""}.`);
  }
  return diffDrive(ref.items, found, added);
}

const ARCHIVE = /\.(zip|tar|gz|tgz|7z|rar|bz2|xz)$/i;

export interface DrivePullDeps {
  projectId: string;
  provider?: DriveProvider;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  freeBytes?: () => Promise<number | null>;
}

/**
 * The next version of a drive dataset, with what changed there. Runs as a job (it downloads). Unchanged files keep the blob already stored; changed and new ones are fetched like an
 * import fetches them; removed ones are left out.
 */
export async function runDrivePull(ctx: JobContext, input: DrivePullInput, deps: DrivePullDeps): Promise<{ datasetId: string; versionId: string; diff: DriveDiff }> {
  const store = useDatasetStore.getState();
  const dataset = store.datasets[input.datasetId];
  if (!dataset) throw new Error("The dataset is no longer here.");
  if (dataset.currentVersionId !== input.versionId) throw new Error("The dataset has a newer version than the one that was checked. Check for updates again.");
  const version = store.versions[dataset.currentVersionId];
  const ref = version?.driveRef;
  if (!version || !ref) throw new Error("This dataset did not come from a drive.");
  const provider = deps.provider ?? (await driveProvider(ref.provider));
  const name = PROVIDER_NAME[ref.provider];
  const accountId = input.accountId || ref.accountId;

  ctx.report({ unit: "steps", done: 0, total: 1, stage: `Looking in ${name}` });
  const diff = await checkDrive(ref, { accountId, provider, signal: ctx.signal });
  if (!hasDriveChanges(diff)) {
    ctx.log("info", `Nothing has changed in ${name} since this version was made.`);
    return { datasetId: dataset.id, versionId: version.id, diff };
  }
  const singleFile = version.primaryAssetPath !== null;
  if (singleFile && diff.removed.length > 0) throw new DriveError("not-found", `${diff.removed[0].name} is no longer in ${name}, so there is no new version to make.`);
  if (singleFile && ARCHIVE.test(ref.items[0]?.name ?? "")) throw new Error("This dataset was made by unpacking an archive. Import the archive again to get its new content.");

  const entries = [...diff.changed, ...diff.added];
  const items = entries.map((entry) => {
    const exportAs = entry.exportAs ?? exportChoices(entry.mimeType)[0]?.mimeType;
    const original = ref.items.find((i) => i.id === entry.id);
    return {
      id: entry.id,
      driveId: entry.driveId ?? original?.driveId,
      name: entry.name,
      path: entry.path || importName(entry, exportAs),
      mimeType: entry.mimeType,
      size: entry.size,
      revision: entry.revision,
      ...(exportAs ? { exportAs } : {}),
      ...(entry.shared ? { shared: true } : {}),
      ...(entry.checksum ? { checksum: entry.checksum } : {}),
      modifiedTime: entry.modifiedTime,
    } satisfies DriveImportJobInput["items"][number] & { modifiedTime: string | null; checksum?: DriveItem["checksum"] };
  });

  const estimate = await (deps.freeBytes ?? (async () => (await navigator.storage?.estimate?.().then((e) => (e.quota !== undefined ? e.quota - (e.usage ?? 0) : null)).catch(() => null)) ?? null))();
  if (!fitsInStorage(diff.bytesToFetch, estimate)) throw new Error("There is not enough room in browser storage for what changed.");

  const stored = items.length ? await fetchDriveItems(ctx, provider, accountId, items, { projectId: deps.projectId, sleep: deps.sleep }) : [];
  try {
    const synced = new Map<string, SyncedBlob>();
    for (let i = 0; i < items.length; i++) {
      ctx.signal.throwIfAborted();
      const file = await getBlobByHash(deps.projectId, stored[i].hash);
      const fileName = items[i].path.split("/").pop() || items[i].name;
      const detection = file ? await detectFileFormat(new File([file], fileName)) : { formatId: "binary" };
      synced.set(items[i].id, { hash: stored[i].hash, size: stored[i].size, formatId: detection.formatId });
    }

    const parts = [diff.changed.length && `${diff.changed.length} changed`, diff.added.length && `${diff.added.length} added`, diff.removed.length && `${diff.removed.length} removed`].filter(Boolean).join(", ");
    const next = await addSyncedVersion({
      datasetId: dataset.id,
      version,
      removedPaths: new Set(diff.removed.map((i) => i.path)),
      // a single-file dataset's one asset is its primary one, whatever the file is called in the drive now
      replaced: new Map(diff.changed.map((i) => [singleFile ? version.primaryAssetPath! : i.path, synced.get(i.id)!])),
      added: diff.added.map((i) => ({ path: i.path, ...synced.get(i.id)! })),
      label: `pulled from ${name}: ${parts}`,
    });

    const after = [...diff.unchanged, ...items.map((item, i) => itemRef(item, item.path, stored[i]))].sort((a, b) => a.path.localeCompare(b.path));
    await useDatasetStore.getState().setDatasetDriveOrigin(dataset.id, { ...ref, accountId, items: after, importedAt: Date.now() });
    await jobLedger(ctx.job?.id).clear();
    ctx.log("info", `Pulled ${parts} from ${name}: downloaded ${items.length.toLocaleString()} file${items.length === 1 ? "" : "s"}, kept ${diff.unchanged.length.toLocaleString()} as stored.`);
    return { datasetId: dataset.id, versionId: next.id, diff };
  } catch (error) {
    // nothing was made: the downloads' references are dropped, and their bytes left to the storage sweep. (On success the new version keeps them, as an import does.)
    for (const s of stored) await releaseBlob(deps.projectId, s.hash).catch(() => undefined);
    throw error;
  }
}
