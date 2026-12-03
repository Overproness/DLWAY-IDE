// Deployment's part of the Projects storage manager (deployment_module_plan.md, 4.11). Deployment has no storage screen of its own: the
// manager lists what a deployment keeps, and deletes it through the one safe call here.
//
// What it gives the manager: one item per release (a built bundle), with the files it names, its role (the current release, the one
// before it, an unpublished build) and how old it is. The manager works out how much of each is shared with another release, or with
// anything else, so the runtime file every bundle carries is counted once.
//
// What it asks of the manager: nothing special. A delete goes through `dropRelease`, which gives back exactly the references the release
// took, and the manager then lets go of what nothing names any more. A model a deployment was made from is never touched here, and a
// delete says what it leaves alone: a site that was published from a release does not use this browser's copy.
//
// It also holds the size check made before a build, so that one that would not fit is refused with a way to make room.

import { storageEstimate } from "@/lib/dataHub/storage/opfs";
import type { StorageProvider } from "@/lib/storage/providers";
import { scanProjectStorage } from "@/lib/storage/scan";
import type { ProvidedItem } from "@/lib/storage/types";
import { jsonBytes } from "@/lib/storage/usage";
import { dropRelease, listDeployments, orderOf, type Deployment, type ReleaseDestination, type ReleaseRecord } from "./records";

const DESTINATION_LABEL: Record<ReleaseDestination, string> = {
  build: "built, not sent anywhere",
  download: "downloaded",
  "huggingface-space": "Hugging Face Space",
  "huggingface-model": "Hugging Face model repository",
  "huggingface-app": "Hugging Face Space running Python",
  "github-repo": "GitHub repository",
  "github-pages": "GitHub Pages",
  "project-folder": "project folder",
};

/** What a release is for a person: the newest in each destination is current, the next is the one to roll back to. */
export function roleOf(releases: ReleaseRecord[], release: ReleaseRecord): string {
  if (release.destination === "build") return "Unpublished build";
  const newestFirst = releases.filter((r) => r.destination === release.destination).sort((a, b) => orderOf(b) - orderOf(a));
  const place = newestFirst.findIndex((r) => r.id === release.id);
  return place === 0 ? "Current release" : place === 1 ? "Previous release" : "Older release";
}

function subtitleOf(deployment: Deployment, release: ReleaseRecord): string {
  const parts = [roleOf(deployment.releases, release), DESTINATION_LABEL[release.destination] ?? release.destination, `${release.files.length} files`];
  if (!release.checks.ok) parts.push("checks did not pass");
  if (release.url) parts.push(release.url);
  return parts.join(" · ");
}

export const deployProvider: StorageProvider = {
  id: "deploy:releases",
  module: "deployment",
  // After the provider of pipeline packages (400), before the generic one that lists every other asset.
  order: 410,

  async scan(ctx) {
    const items: ProvidedItem[] = [];
    for (const deployment of listDeployments(ctx.projectId)) {
      // A deployment with no release yet is only a record: the generic provider lists it. One with releases is listed here, by its releases.
      if (deployment.releases.length === 0) continue;
      ctx.claimedAssetIds.add(deployment.asset.id);
      deployment.releases.forEach((release, i) => {
        items.push({
          id: `release:${deployment.asset.id}:${release.id}`,
          kind: "bundle",
          title: deployment.name,
          subtitle: subtitleOf(deployment, release),
          createdAt: release.builtAt,
          updatedAt: release.builtAt,
          hashes: new Set(release.files.map((file) => file.hash)),
          // The deployment's own record is small and is counted once, on its newest release.
          ownBytes: i === 0 ? jsonBytes(deployment.asset) : 0,
          records: i === 0 ? 1 : 0,
          target: { view: "deploy", assetId: deployment.asset.id },
          actions: ["delete"],
          ref: { deploymentId: deployment.asset.id, releaseId: release.id, destination: release.destination },
        });
      });
      await ctx.tick();
    }
    return items;
  },

  async describeDelete(_projectId, item) {
    const published = item.ref?.destination !== "build";
    return {
      note: published
        ? "A site published from this release does not use this browser's copy, so it stays up. You will not be able to roll back to this release from here. The model it was built from is not touched."
        : "The model it was built from is not touched. Build the deployment again to get this back.",
    };
  },

  async deleteItem(projectId, item) {
    const deploymentId = item.ref?.deploymentId as string | undefined;
    const releaseId = item.ref?.releaseId as string | undefined;
    if (!deploymentId || !releaseId || !(await dropRelease(projectId, deploymentId, releaseId))) throw new Error("This release was already removed.");
  },
};

// ── Room for a build ─────────────────────────────────────────────────────────

/** Roughly what building a deployment of this model adds to the project: the model's weights as binary files, the runtime and the page,
 *  and, for a single file, the weights again as text. An estimate, to refuse a build early, not an account. */
export function estimateBuildBytes(weightBytes: number): number {
  const RUNTIME_AND_PAGE = 80 * 1024;
  return Math.ceil(weightBytes * 2.4 + RUNTIME_AND_PAGE);
}

export interface RoomForBuild {
  ok: boolean;
  /** Bytes the build needs and the browser has left (zero when it does not say). */
  needed: number;
  free: number;
  usagePercent: number;
  /** What could be deleted to make room, most useful first: the deployment's own older builds and releases. Empty when there is room. */
  couldFree: { id: string; title: string; subtitle?: string; frees: number }[];
}

/**
 * Whether there is room for a build. A browser that does not report its storage (no estimate, or no quota) is given the benefit of the
 * doubt: the write itself fails, with a clear message, if the disk is really full. When there is no room, says what could be
 * deleted: unpublished builds first, then previous releases, then older ones.
 */
export async function roomForBuild(projectId: string, needed: number): Promise<RoomForBuild> {
  const estimate = await storageEstimate().catch(() => ({ usage: 0, quota: 0, persisted: false }));
  if (!estimate.quota) return { ok: true, needed, free: 0, usagePercent: 0, couldFree: [] };
  const free = Math.max(0, estimate.quota - estimate.usage);
  const usagePercent = (estimate.usage / estimate.quota) * 100;
  if (needed <= free) return { ok: true, needed, free, usagePercent, couldFree: [] };

  const report = await scanProjectStorage(projectId);
  const rank = (subtitle = "") => (subtitle.startsWith("Unpublished") ? 0 : subtitle.startsWith("Previous") ? 1 : subtitle.startsWith("Older") ? 2 : 3);
  const couldFree = report.items
    .filter((item) => item.module === "deployment" && item.kind === "bundle" && item.frees > 0)
    .sort((a, b) => rank(a.subtitle) - rank(b.subtitle) || b.frees - a.frees)
    .map((item) => ({ id: item.id, title: item.title, subtitle: item.subtitle, frees: item.frees }));
  return { ok: false, needed, free, usagePercent, couldFree };
}

/** Bytes a set of deployments hold in the project, counting a file that several releases share once: what deleting all of them would free. */
export function deploymentBytes(deployments: Deployment[]): number {
  const sizes = new Map<string, number>();
  for (const deployment of deployments) for (const release of deployment.releases) for (const file of release.files) sizes.set(file.hash, file.size);
  let total = 0;
  for (const size of sizes.values()) total += size;
  return total;
}
