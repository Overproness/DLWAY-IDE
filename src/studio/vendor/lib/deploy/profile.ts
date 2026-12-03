// The profile of the data a model was trained on: each column's range and middle, which a form needs to start from and to flag a value that
// lies outside what the model has seen, and which a page's "Why?" compares with. The Data Hub's cached profile is used when there is one;
// a version that was never profiled is profiled here, with the Data Hub's own code, and kept in memory (the Data Hub's records are left as
// they are). When the data cannot be read there is no profile, and the signature says so (a finding), instead of a number made up.

import type { ColumnProfile } from "@/lib/dataHub/eda";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { getCachedProfile } from "@/lib/dataHub/profile/profileStore";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { getAsset } from "@/lib/project-store";
import { trainedOn } from "./lineage";

export interface ModelProfile {
  profile: ColumnProfile[];
  /** Where it came from, in words: "churn.csv, version 3". */
  source: string;
}

/** Profiles worked out here, by project, version and file. Versions never change, so neither does a profile of one. */
const computed = new Map<string, Promise<ColumnProfile[] | null>>();

async function columnsOf(projectId: string, version: DatasetVersion): Promise<ColumnProfile[] | null> {
  const path = version.primaryAssetPath;
  if (!path) return null;
  const cached = await getCachedProfile(version.id, path).catch(() => null);
  if (cached && cached.profiles.length > 0) return cached.profiles;
  const key = `${projectId}|${version.id}|${path}`;
  let work = computed.get(key);
  if (!work) {
    work = (async () => {
      const [{ openProfileSession }, { profileDataset }] = await Promise.all([import("@/lib/dataHub/profile/session"), import("@/lib/dataHub/profile")]);
      const session = await openProfileSession(projectId, version, true);
      try {
        if (!session.source) return null;
        const profiles = await profileDataset(session.source);
        return profiles.length > 0 ? profiles : null;
      } finally {
        await session.close();
      }
    })().catch(() => null);
    computed.set(key, work);
    // A failure (a file not downloaded yet) is not remembered: the next look tries again.
    void work.then((profiles) => profiles || computed.delete(key));
  }
  return work;
}

/** The profile of the dataset version a model was trained on, or null when it is not known (an imported model, a dataset that is gone or cannot be read). */
export async function profileForModel(projectId: string, modelAssetId: string): Promise<ModelProfile | null> {
  const { datasetId, versionId } = trainedOn(projectId, modelAssetId);
  if (!datasetId) return null;
  const store = useDatasetStore.getState();
  // The Data Hub's store holds one project at a time; when it is on another, there is nothing to read here.
  if (store.projectId !== projectId) return null;
  const dataset = store.datasets[datasetId];
  if (!dataset) return null;
  const history = await store.loadVersionHistory(datasetId).catch(() => []);
  const wanted = versionId ?? dataset.currentVersionId;
  const version = history.find((v) => v.id === wanted) ?? history.find((v) => v.id === dataset.currentVersionId);
  if (!version) return null;
  const profile = await columnsOf(projectId, version);
  return profile ? { profile, source: `${dataset.name}, version ${version.versionNumber}` } : null;
}

/** The profile of one dataset version by its id (the raw table a preprocessing pipeline was fitted on), or null when it is not known. */
export async function profileForVersion(projectId: string, versionId: string): Promise<ModelProfile | null> {
  const asset = getAsset(versionId, projectId);
  const datasetId = asset?.metadata?.datasetId;
  if (typeof datasetId !== "string") return null;
  const store = useDatasetStore.getState();
  if (store.projectId !== projectId) return null;
  const dataset = store.datasets[datasetId];
  if (!dataset) return null;
  const history = await store.loadVersionHistory(datasetId).catch(() => []);
  const version = history.find((v) => v.id === versionId);
  if (!version) return null;
  const profile = await columnsOf(projectId, version);
  return profile ? { profile, source: `${dataset.name}, version ${version.versionNumber}` } : null;
}
