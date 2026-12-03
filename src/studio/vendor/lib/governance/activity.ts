// lib/governance/activity.ts
// The activity log of a project: who did what and when — a table or a dashboard opened, a file exported, something shared or its permissions and labels changed, a dashboard edited or refreshed, a
// comment made. Entries are kept in this browser for the project, newest last, with a limit on how many and a retention in days; the log can be filtered by person, kind and time, and saved as a CSV.
// There is one person to a browser, so "by whom" is the name on the profile: in a project several people work on through Git, the log of each browser says who did what there.
import { kvRead, kvWrite, serial } from "./kv";

export type ActivityKind = "view" | "export" | "share" | "edit" | "refresh" | "permission" | "comment" | "erase" | "other";

export interface ActivityEntry {
  id: string;
  at: number;
  by: string;
  kind: ActivityKind;
  /** What was done: "Exported dashboard.pdf". */
  action: string;
  /** The asset or place it was done to. */
  target?: string;
  detail?: string;
}

export const MAX_ENTRIES = 5000;
const keyOf = (projectId: string): string => `activityLog:${projectId}`;

export function newEntry(input: Omit<ActivityEntry, "id" | "at" | "by"> & { by?: string; at?: number }, defaults: { by: string; now: number; id: string }): ActivityEntry {
  return { id: defaults.id, at: input.at ?? defaults.now, by: input.by?.trim() || defaults.by, kind: input.kind, action: input.action, ...(input.target ? { target: input.target } : {}), ...(input.detail ? { detail: input.detail } : {}) };
}

/** The log with an entry added; the oldest go when there are more than the limit. */
export function appended(log: readonly ActivityEntry[], entry: ActivityEntry, limit = MAX_ENTRIES): ActivityEntry[] {
  const next = [...log, entry];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

export interface ActivityFilter {
  by?: string;
  kind?: ActivityKind | ActivityKind[];
  since?: number;
  until?: number;
  text?: string;
  target?: string;
}

export function filterActivity(log: readonly ActivityEntry[], f: ActivityFilter): ActivityEntry[] {
  const kinds = f.kind === undefined ? null : Array.isArray(f.kind) ? f.kind : [f.kind];
  const text = f.text?.trim().toLowerCase();
  return log.filter((e) =>
    (!f.by || e.by.toLowerCase() === f.by.toLowerCase()) &&
    (!kinds || kinds.includes(e.kind)) &&
    (f.since === undefined || e.at >= f.since) &&
    (f.until === undefined || e.at <= f.until) &&
    (!f.target || e.target === f.target) &&
    (!text || `${e.action} ${e.target ?? ""} ${e.detail ?? ""}`.toLowerCase().includes(text)));
}

/** How many of each kind, and who did most: the summary at the top of the log. */
export function summarize(log: readonly ActivityEntry[]): { byKind: Record<string, number>; byPerson: { by: string; count: number }[] } {
  const byKind: Record<string, number> = {};
  const people = new Map<string, number>();
  for (const e of log) {
    byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
    people.set(e.by, (people.get(e.by) ?? 0) + 1);
  }
  return { byKind, byPerson: [...people.entries()].map(([by, count]) => ({ by, count })).sort((a, b) => b.count - a.count || a.by.localeCompare(b.by)) };
}

/** Takes away what is older than the retention, and what is over the limit. */
export function pruned(log: readonly ActivityEntry[], options: { olderThanDays?: number; keep?: number; now: number }): { kept: ActivityEntry[]; removed: ActivityEntry[] } {
  const cutoff = options.olderThanDays === undefined ? -Infinity : options.now - options.olderThanDays * 864e5;
  let kept = log.filter((e) => e.at >= cutoff);
  if (options.keep !== undefined && kept.length > options.keep) kept = kept.slice(kept.length - Math.max(0, options.keep));
  const keptIds = new Set(kept.map((e) => e.id));
  return { kept, removed: log.filter((e) => !keptIds.has(e.id)) };
}

export function activityCsv(log: readonly ActivityEntry[]): string {
  const cell = (v: string): string => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [["when", "who", "kind", "action", "target", "detail"], ...log.map((e) => [new Date(e.at).toISOString(), e.by, e.kind, e.action, e.target ?? "", e.detail ?? ""])].map((r) => r.map(cell).join(",")).join("\r\n");
}

// ── keeping it ────────────────────────────────────────────────────────────────

const newId = (): string => globalThis.crypto?.randomUUID?.() ?? `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export function personName(): string {
  try {
    // the profile of this browser; imported lazily so the log works where there is none
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem("dlway:profile") ?? localStorage.getItem("studio:profile") : null;
    const parsed = raw ? (JSON.parse(raw) as { name?: string }) : null;
    return parsed?.name?.trim() || "You";
  } catch {
    return "You";
  }
}

export function loadActivity(projectId: string): Promise<ActivityEntry[]> {
  return kvRead<ActivityEntry[]>(keyOf(projectId), []);
}

/** Adds an entry to the project's log. Never throws: a log that cannot be written must not stop the work it describes. */
export function recordActivity(projectId: string | null | undefined, input: Omit<ActivityEntry, "id" | "at" | "by"> & { by?: string; at?: number }): Promise<ActivityEntry | null> {
  if (!projectId) return Promise.resolve(null);
  return serial(keyOf(projectId), async () => {
    const entry = newEntry(input, { by: personName(), now: Date.now(), id: newId() });
    await kvWrite(keyOf(projectId), appended(await loadActivity(projectId), entry));
    return entry;
  }).catch(() => null);
}

/** Applies the retention to the project's log and says what went. */
export function pruneStoredActivity(projectId: string, options: { olderThanDays?: number; keep?: number; now?: number }): Promise<{ kept: number; removed: number }> {
  return serial(keyOf(projectId), async () => {
    const { kept, removed } = pruned(await loadActivity(projectId), { ...options, now: options.now ?? Date.now() });
    if (removed.length > 0) await kvWrite(keyOf(projectId), kept);
    return { kept: kept.length, removed: removed.length };
  });
}
