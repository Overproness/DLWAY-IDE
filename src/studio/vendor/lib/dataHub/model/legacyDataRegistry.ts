// Drop-in replacement for components/studio/StudioShell.tsx's old dataSourceFromAsset/dataRegistryFromProject
// pair — same signature, same call site (the subscribeProject-driven async catch-up effect),
// same "sources sorted, activeId falls back to the first source" behavior. The only thing that
// changes is what it reads from: the properly-typed Dataset/DatasetVersion/DatasetAsset model
// (via datasetStore) instead of a hand-maintained field allowlist reconstructed straight from
// ProjectAsset.metadata, which is what let fields silently go missing before.
//
// This is a "minimal, behavior-preserving swap," deliberately: it does not change *when*
// dataRegistry recomputes (still driven by the same studio:projectChanged notifications
// DataHub.tsx/PrepFlow already trigger via their existing upsertAsset calls) or *how* writes
// happen (DataHub.tsx/PrepFlow's onDataRegistryChange callback is still a plain setState,
// completely unchanged) — only the correctness of what gets read back.

import type { DataRegistry, DataSource } from "@/lib/dataHub/types";
import type { StudioProject } from "@/lib/project-store";
import { useDatasetStore } from "../store/datasetStore";
import { datasetToDataSource, type LegacyRows, type LegacyRowsCache } from "./toLegacyDataSource";
import { createEngine } from "@/lib/dataHub/engine";
import type { EngineHandle } from "@/lib/dataHub/engine";

/** How many datasets are read at once. The engine is one worker, so more only means more half-read tables held in memory together. */
const READ_CONCURRENCY = 4;

/** Rows read back from engine-parsed blobs, per project; entries not used by the latest sync are dropped, so it holds what the registry itself holds and no more. */
const rowsCaches = new Map<string, Map<string, LegacyRows>>();

/** The rows the project's last sync read, for reading a version again without parsing it (lib/dataHub/versionSource.ts). Read only: what a
 *  sync did not need is not kept. The rows are shared, so whoever reads them must not change them. */
export function syncedRowsCache(projectId: string): LegacyRowsCache {
  return {
    get: (key) => rowsCaches.get(projectId)?.get(key),
    set: () => undefined,
  };
}

interface Sync {
  running: Promise<DataRegistry>;
  /** The run that follows `running`, built from the newest project handed in while it was waiting. */
  next?: { project: StudioProject; promise: Promise<DataRegistry> };
}
const syncs = new Map<string, Sync>();

/**
 * Called on EVERY project change (a pipeline run commits many assets, so that is many calls in quick succession), and each call reads every dataset. Left alone, k
 * overlapping calls read every dataset k times at once on the one engine — minutes of work and gigabytes of rows for a project with a few large tables. So one sync
 * runs per project at a time; a call that arrives while one is running waits for it and shares ONE more run (the running one may have read the store before the change that
 * prompted this call), built from the newest project it was handed.
 */
export function legacyDataRegistryFromProject(project: StudioProject | null): Promise<DataRegistry> {
  if (!project) return Promise.resolve({ sources: [], activeId: null });
  const current = syncs.get(project.id);
  if (!current) return startSync(project);
  if (current.next) {
    current.next.project = project;
    return current.next.promise;
  }
  const next = { project, promise: undefined as unknown as Promise<DataRegistry> };
  next.promise = current.running.then(
    () => undefined,
    () => undefined,
  ).then(() => startSync(next.project));
  current.next = next;
  return next.promise;
}

function startSync(project: StudioProject): Promise<DataRegistry> {
  const running = readRegistry(project);
  const sync: Sync = { running };
  syncs.set(project.id, sync);
  const finished = () => {
    if (syncs.get(project.id) === sync) syncs.delete(project.id);
  };
  running.then(finished, finished);
  return running;
}

async function readRegistry(project: StudioProject): Promise<DataRegistry> {
  await useDatasetStore.getState().load(project.id);
  const { datasets, datasetOrder, versions, projectId: loadedFor } = useDatasetStore.getState();
  if (loadedFor !== project.id) return { sources: [], activeId: null };

  // Matches the old dataSourceFromAsset/dataRegistryFromProject's own archived-status filter —
  // Dataset.id === ProjectAsset.id by construction (see migrate.ts), so this is the same check.
  const visibleIds = datasetOrder.filter((id) => datasets[id] && !datasets[id].deletedAt && !datasets[id].archive && project.assets[id]?.status !== "archived");

  // Lazily created, and only once per call: most projects today have zero real (non-legacy)
  // blobs, so most calls to legacyDataRegistryFromProject should never pay DuckDB's boot cost.
  // Shared across every dataset in this batch rather than one connection each (engine/duckdb.ts's
  // own doc comment: "callers should hold onto and reuse the returned handle rather than creating
  // one per query") — closed once the whole batch is done, win or lose.
  // Boxed rather than a bare `let`: TypeScript's control-flow analysis narrows a bare
  // closure-reassigned `let` to `never` by the time it's read back in the `finally` below (a
  // real TS quirk, confirmed in isolation — reading it into an explicitly-typed local didn't
  // help either, only wrapping it in an object did), so this sidesteps the question rather than
  // depending on understanding exactly why, the same call made for the deferred-setState-updater
  // bug found earlier this session.
  const engineBox: { current: EngineHandle | null; failed: boolean } = { current: null, failed: false };
  const getEngine = async (): Promise<EngineHandle | null> => {
    if (engineBox.current) return engineBox.current;
    if (engineBox.failed) return null;
    try {
      engineBox.current = await createEngine();
      return engineBox.current;
    } catch {
      engineBox.failed = true;
      return null;
    }
  };

  const previous = rowsCaches.get(project.id);
  const used = new Map<string, LegacyRows>();
  // Reads go through a view of the last sync's cache: a hit or a fresh read is recorded in `used`, so what's in `used` afterwards is exactly what this sync needed.
  const rowsCache: LegacyRowsCache = {
    get: (key) => {
      const hit = previous?.get(key) ?? used.get(key);
      if (hit) used.set(key, hit);
      return hit;
    },
    set: (key, value) => {
      used.set(key, value);
    },
  };

  try {
    const read = async (id: string): Promise<DataSource | null> => {
      const dataset = datasets[id];
      const version = versions[dataset.currentVersionId];
      if (!version) return null;
      return datasetToDataSource(dataset, version, getEngine, rowsCache);
    };
    const results: (DataSource | null)[] = [];
    for (let i = 0; i < visibleIds.length; i += READ_CONCURRENCY) {
      results.push(...(await Promise.all(visibleIds.slice(i, i + READ_CONCURRENCY).map(read))));
    }
    rowsCaches.set(project.id, used);
    const sources = results
      .filter((source): source is DataSource => source !== null)
      // Matches the old dataRegistryFromProject's own sort exactly — datasetOrder itself is
      // sorted by updatedAt (a different, "recently touched" semantic that would reorder the
      // list on every re-import), so the final legacy-compatible output is re-sorted here by
      // addedAt to preserve "most recently added" ordering unchanged.
      .sort((a, b) => b.addedAt - a.addedAt);

    const requested = project.active.datasetId;
    return {
      sources,
      activeId: requested && sources.some((source) => source.id === requested) ? requested : (sources[0]?.id ?? null),
    };
  } finally {
    await engineBox.current?.close().catch(() => {});
  }
}
