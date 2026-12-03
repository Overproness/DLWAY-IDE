// One-time migration of project manifests from the old localStorage scheme
// (studio:projectManifest:<id>, capped at MAX_MANIFEST_BYTES = 4.5MB) into the
// IndexedDB `projects` + `assets` stores. Gated on kv["migration:v2"] so it
// only ever runs once per browser profile. Old keys are renamed rather than
// deleted, for a one-release rollback window.
//
// Deliberately scans localStorage directly (not project-store.ts's own
// PROJECTS_KEY-indexed list) — the same reasoning sweepOrphanedBlobs relies on:
// a project can have a real manifest without ever having a studio:projects
// entry (e.g. opening a disk-backed folder calls ensureProject without
// upsertProject), so trusting the index here would silently skip it.

import { getAll, put } from "./db";
import { openStudioDb } from "./schema";

const MANIFEST_KEY_PREFIX = "studio:projectManifest:";
const MIGRATION_KV_KEY = "migration:v2";

interface KvRow {
  key: string;
  value: unknown;
}

export interface MigrationResult {
  ran: boolean;
  projectCount: number;
  assetCount: number;
  at?: number;
}

function canUseLocalStorage(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

/** Reads every `studio:projectManifest:<id>` entry from localStorage, tolerating
 *  malformed JSON on any single entry (skips it) rather than failing the whole scan. */
function readLegacyManifests(): { key: string; projectId: string; raw: unknown }[] {
  const out: { key: string; projectId: string; raw: unknown }[] = [];
  if (!canUseLocalStorage()) return out;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(MANIFEST_KEY_PREFIX)) continue;
    const projectId = key.slice(MANIFEST_KEY_PREFIX.length);
    try {
      const raw = JSON.parse(localStorage.getItem(key) ?? "null");
      if (raw && typeof raw === "object") out.push({ key, projectId, raw });
    } catch {
      // Malformed entry — skip it rather than aborting the whole migration.
    }
  }
  return out;
}

/**
 * Runs the migration if it hasn't already run (tracked via kv["migration:v2"]).
 * Idempotent and safe to call on every app boot — the gate check is a single
 * cheap IDB read on the fast path once migrated.
 */
export async function migrateProjectsFromLocalStorage(): Promise<MigrationResult> {
  const db = await openStudioDb();
  const already = await getAll<KvRow>(db, "kv").then((rows) => rows.find((r) => r.key === MIGRATION_KV_KEY));
  if (already) return { ran: false, projectCount: 0, assetCount: 0 };

  const legacy = readLegacyManifests();
  let assetCount = 0;

  for (const { key, projectId, raw } of legacy) {
    const project = raw as Record<string, unknown>;
    const assets = (project.assets && typeof project.assets === "object" ? project.assets : {}) as Record<
      string,
      Record<string, unknown>
    >;

    await put(db, "projects", { ...project, id: project.id || projectId });

    for (const asset of Object.values(assets)) {
      if (!asset || typeof asset !== "object" || !asset.id) continue;
      await put(db, "assets", { ...asset, projectId: project.id || projectId });
      assetCount++;
    }

    // Rename rather than delete — a one-release rollback window. If a
    // `.bak:` key from a previous partial run already exists, this simply
    // overwrites it; the migration itself is what's idempotent, not this line.
    if (canUseLocalStorage()) {
      const value = localStorage.getItem(key);
      if (value != null) localStorage.setItem(`${key}.bak`, value);
      localStorage.removeItem(key);
    }
  }

  const result: MigrationResult = { ran: true, projectCount: legacy.length, assetCount, at: Date.now() };
  await put(db, "kv", { key: MIGRATION_KV_KEY, value: { at: result.at, projectCount: result.projectCount, assetCount } });
  return result;
}
