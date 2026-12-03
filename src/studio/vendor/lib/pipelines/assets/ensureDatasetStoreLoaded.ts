// Adapters that publish a dataset version go through useDatasetStore, which throws when it isn't
// bound to any project yet (a run right after a fresh page load, before the studio's first project
// sync has finished). The store no longer needs a particular dataset to be in memory —
// addVersion reads the authoritative IndexedDB row itself — so all a run needs is for the store to
// be bound to the run's project.

import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";

export async function ensureDatasetStoreLoaded(projectId: string): Promise<void> {
  const state = useDatasetStore.getState();
  // Never flip the store to another project underneath whatever the user has open — a run is
  // scoped to the project it started in (plan §8.1).
  if (state.projectId && state.projectId !== projectId) {
    throw new Error(`The dataset store is loaded for a different project ("${state.projectId}"), not "${projectId}".`);
  }
  if (!state.projectId) await state.load(projectId);
}
