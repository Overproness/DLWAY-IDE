// Guards the live query-backed DataSource representation against the model-catch-up overwrite.
//
// The problem: a database-imported table (importDatabaseTable in DataHub.tsx) pushes a live,
// query-backed DataSource into components/studio/StudioShell.tsx's dataRegistry via onDataRegistryChange — it
// carries an ephemeral 15-minute HMAC `databaseToken`, `connectionId`, `sourceKind:
// "databaseQuery"`, `queryBacked: true` that Dashboard / CodeEditor / the training worker stream
// the *full* live table through. But that same import's upsertAsset() call fires
// studio:projectChanged, which drives page.tsx's syncProjectData → legacyDataRegistryFromProject,
// which reconstructs the dataset from the persisted model — and the model has no place for an
// ephemeral token, so the reconstruction is a plain `access: "inline"` source holding only the
// 200-row preview blob. page.tsx then does `setDataRegistry(next)` — a full replace — and the
// live token/queryBacked fields are silently gone within a second or two of importing.
//
// The fix: merge instead of replace. For any source id present in BOTH the current registry and
// the freshly-computed one, if the current one is query-backed and the fresh one is not, keep
// the current one — its live token is the load-bearing part, and the fresh reconstruction is a
// strict downgrade for that id. Every other source takes the fresh value unchanged (a real file
// edit/delete still propagates normally), and ordering + activeId come from `next` as before.
//
// New live imports reconnect from their saved table reference. Older imports
// remain query-backed without a token; preserve an existing authenticated binding
// while it is available, instead of replacing it with that incomplete reconstruction.

import type { DataRegistry, DataSource } from "@/lib/dataHub/types";

function isQueryBacked(source: DataSource | undefined): boolean {
  return !!source && (source.queryBacked === true || source.sourceKind === "databaseQuery" || !!source.databaseToken);
}

export function mergeDataRegistry(current: DataRegistry, next: DataRegistry): DataRegistry {
  const currentById = new Map(current.sources.map((s) => [s.id, s]));

  const sources = next.sources.map((fresh) => {
    const existing = currentById.get(fresh.id);
    if (isQueryBacked(existing) && (!isQueryBacked(fresh) || (!!existing?.databaseToken && !fresh.databaseToken))) return existing!;
    return fresh;
  });

  return { sources, activeId: next.activeId };
}
