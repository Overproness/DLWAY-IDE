// One small delimited file from a drive, fetched before it is imported, so the wizard can show the same "parse options" step a file dropped from the computer gets. It is held in memory
// (small by definition here), checked to be the file that was picked, and the dataset is still marked as coming from the drive.

import type { DriveRef } from "@/lib/dataHub/model/types";
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { getDownloadLimit } from "@/lib/net/importPace";
import { readBody } from "@/lib/net/readBody";
import { checkDriveItems, itemRef, type DriveImportJobInput } from "./importJob";
import { driveProvider } from "./provider";
import { DriveError, PROVIDER_NAME, type DriveItem, type DriveProvider } from "./types";

/** A delimited file up to this size gets the review step; a bigger one is imported by the background job with detected settings. */
export const DRIVE_PARSE_STEP_MAX_BYTES = 64 * 1024 * 1024;

const DELIMITED = /\.(csv|tsv|psv)$/i;

export function wantsDriveParseStep(input: Pick<DriveImportJobInput, "layout" | "items">): boolean {
  return input.layout === "single" && input.items.length === 1 && DELIMITED.test(input.items[0].path) && input.items[0].size <= DRIVE_PARSE_STEP_MAX_BYTES;
}

export async function downloadDriveForReview(input: DriveImportJobInput, options: { signal?: AbortSignal; provider?: DriveProvider } = {}): Promise<{ file: File; driveRef: DriveRef }> {
  if (!wantsDriveParseStep(input)) throw new Error("Only one small delimited file is fetched for review.");
  const signal = options.signal ?? new AbortController().signal;
  const provider = options.provider ?? (await driveProvider(input.provider));
  await provider.ensureSignedIn(input.accountId, { shared: input.items.some((i) => i.shared) });
  const quiet = { job: {} as never, signal, report: () => {}, log: () => {} };
  const [item] = await checkDriveItems(quiet, provider, input.accountId, input.items);
  const asItem: DriveItem = { id: item.id, driveId: item.driveId, shared: item.shared, name: item.name, folder: false, mimeType: item.mimeType, size: item.size, revision: item.revision, modifiedTime: item.modifiedTime, checksum: item.checksum };
  const plan = provider.readPlan(input.accountId, asItem, { exportAs: item.exportAs });
  const response = await plan.fetch(plan.url, { signal });
  if (!response.ok) throw plan.failure(`The server refused the download (${response.status}).`, response.status);
  const body = await readBody(response, { signal, bytesPerSecond: getDownloadLimit() });
  const changed = () => new DriveError("changed", `${item.name} changed in ${PROVIDER_NAME[input.provider]} while it was being read. Import it again to read the new version.`);
  if (!plan.generated && item.size > 0 && body.size !== item.size) throw changed();
  const after = await provider.describe(input.accountId, { id: item.id, driveId: item.driveId, shared: item.shared }, signal);
  if (item.revision && after.revision && after.revision !== item.revision) throw changed();

  const name = item.path.split("/").pop() || item.name;
  const file = new File([body], name, { type: /\.tsv$/i.test(name) ? "text/tab-separated-values" : "text/csv", lastModified: item.modifiedTime ? Date.parse(item.modifiedTime) || Date.now() : Date.now() });
  const driveRef: DriveRef = {
    provider: input.provider,
    accountId: input.accountId,
    accountLabel: input.accountLabel,
    layout: "single",
    mode: "import",
    items: [itemRef(item, name, { hash: await hashBlob(file), size: file.size })],
    importedAt: Date.now(),
  };
  return { file, driveRef };
}
