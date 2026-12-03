// The privacy level of each database connection, as this browser last heard it from the server (the level is part of the connection's saved settings). Kept in memory and in local storage so a pipeline can be checked
// at once, without a request, on the next visit. A connection nobody has set a level on is Organizational.
import { DEFAULT_PRIVACY, parsePrivacy, type PrivacyLevel } from "./privacy";

const KEY = "dlway:connectionPrivacy";
let levels: Map<string, PrivacyLevel> | null = null;

function load(): Map<string, PrivacyLevel> {
  if (levels) return levels;
  levels = new Map();
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;
    if (raw) for (const [id, level] of Object.entries(JSON.parse(raw) as Record<string, string>)) {
      const parsed = parsePrivacy(level);
      if (parsed) levels.set(id, parsed);
    }
  } catch {
    // an unreadable copy is the same as none
  }
  return levels;
}

function save(): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(load())));
  } catch {
    // the level still holds for this session
  }
}

/** Takes in the connections the server listed. */
export function rememberConnectionPrivacy(connections: readonly { id: string; config?: { privacy?: unknown } | null }[]): void {
  const map = load();
  for (const c of connections) {
    const level = parsePrivacy(typeof c.config?.privacy === "string" ? c.config.privacy : undefined);
    if (level) map.set(c.id, level);
    else map.delete(c.id);
  }
  save();
}

export function setConnectionPrivacyLocally(id: string, level: PrivacyLevel | undefined): void {
  const map = load();
  if (level) map.set(id, level);
  else map.delete(id);
  save();
}

export function connectionPrivacyOf(id: string | undefined | null): PrivacyLevel {
  return (id ? load().get(id) : undefined) ?? DEFAULT_PRIVACY;
}

/** For tests: forget everything. */
export function resetConnectionPrivacy(): void {
  levels = null;
}
