// Format migrations (docs/project-format.md, "Versioning"). `formatVersion` is bumped only for a change an older reader cannot ignore; a new optional field keeps
// the version. When it does change, a migration is a pure function from one version's JSON to the next, so a project written by an older Studio still opens,
// and a golden fixture per version (`__tests__/fixtures/portable/v<N>/`) keeps every step honest.
//
// Today there is one version, so the table is empty and `migrateProject` only decides what a reader does with a file: read it as it is, migrate it first, or
// refuse it because a newer writer made it (a newer file is never written to).

import { PROJECT_FORMAT_VERSION } from "./schema";

export type Json = Record<string, unknown>;

/** Turns the JSON of version N into the JSON of version N + 1. Pure: no clock, no randomness, no input mutated. */
export type Migration = (project: Json) => Json;

/** Keyed by the version migrated FROM. Add `[1]: migrateProjectV1ToV2` here, with its golden fixture, when the format next changes incompatibly. */
export const PROJECT_MIGRATIONS: Readonly<Record<number, Migration>> = {};

export type MigrationResult =
  | { ok: true; json: Json; from: number; to: number; migrated: boolean }
  | { ok: false; reason: "invalid" | "newer" | "gap"; message: string; from: number | null };

export interface MigrateOptions {
  /** The version to migrate to. The current one by default. */
  target?: number;
  /** The migrations to use. The shipped table by default; a test passes its own. */
  migrations?: Readonly<Record<number, Migration>>;
}

/** The version a project's JSON says it is, or null when it does not say one. */
export function projectVersionOf(json: unknown): number | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const version = (json as Json).formatVersion;
  return typeof version === "number" && Number.isInteger(version) && version >= 1 ? version : null;
}

export function migrateProject(json: unknown, options: MigrateOptions = {}): MigrationResult {
  const target = options.target ?? PROJECT_FORMAT_VERSION;
  const migrations = options.migrations ?? PROJECT_MIGRATIONS;
  const from = projectVersionOf(json);
  if (from === null) return { ok: false, reason: "invalid", from: null, message: "dlway.json does not say which format version it is." };
  if (from > target) return { ok: false, reason: "newer", from, message: `This project is format version ${from}; this Studio reads up to ${target}. Update the Studio. The project is left alone.` };

  let current = json as Json;
  for (let version = from; version < target; version++) {
    const step = migrations[version];
    if (!step) return { ok: false, reason: "gap", from, message: `There is no migration from format version ${version} to ${version + 1}, so this project cannot be opened.` };
    const next = step(structuredClone(current));
    if (projectVersionOf(next) !== version + 1) return { ok: false, reason: "invalid", from, message: `The migration from format version ${version} did not produce version ${version + 1}.` };
    current = next;
  }
  return { ok: true, json: current, from, to: target, migrated: from !== target };
}
