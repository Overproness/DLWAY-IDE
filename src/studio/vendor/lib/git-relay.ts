// The git relay, and asking before using one (trust_and_gpu_plan.md, W3, "Leak 1").
//
// A browser cannot talk to a git host's clone/pull/push endpoints directly: they send no CORS header, so the browser keeps the reply from
// the page. isomorphic-git therefore sends those requests through a relay that adds the header. Whoever runs the relay sees the
// repository's address, the access token (sent as the password) and every file pushed or pulled. DLWAY used to set a public relay
// (cors.isomorphic-git.org) by default and say nothing. Now no relay is set by default, and the first clone, pull or push through a
// relay asks first, naming the relay and what it will see. The answer is remembered for that relay only: changing the relay asks again.
// Commit, branch, diff and history never leave the browser and need no relay.

/** The relay the isomorphic-git project runs for testing; its own README recommends it only "for testing or small projects". */
export const PUBLIC_TEST_RELAY = "https://cors.isomorphic-git.org";

const ACK_KEY = "dlway:git-relay-ack";

export type RelayCheck =
  /** A relay is set and the person has agreed to it. */
  | { kind: "ok"; relay: string }
  /** No relay is set: remote operations cannot run from the browser until one is chosen. */
  | { kind: "none" }
  /** A relay is set but the person has not agreed to it yet (a new relay, or the old silent default). */
  | { kind: "confirm"; relay: string; host: string; publicTestRelay: boolean };

/** A relay address made comparable: trimmed, no trailing slash. */
export function normalizeRelay(relay: string | null | undefined): string {
  return (relay ?? "").trim().replace(/\/+$/, "");
}

export function relayHost(relay: string): string {
  try {
    return new URL(relay).host;
  } catch {
    return relay;
  }
}

export function checkRelay(relay: string | null | undefined, acknowledged: string | null): RelayCheck {
  const value = normalizeRelay(relay);
  if (!value) return { kind: "none" };
  if (acknowledged !== null && normalizeRelay(acknowledged) === value) return { kind: "ok", relay: value };
  return { kind: "confirm", relay: value, host: relayHost(value), publicTestRelay: value === PUBLIC_TEST_RELAY };
}

/** A relay must be an https address (or a local one, for someone running their own relay on this computer). */
export function relayAddressProblem(relay: string): string | null {
  const value = normalizeRelay(relay);
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return null;
    if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) return null;
    return "A relay must be an https:// address (or http://localhost for one on this computer).";
  } catch {
    return "That is not a web address.";
  }
}

export function acknowledgedRelay(): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(ACK_KEY);
  } catch {
    return null;
  }
}

export function acknowledgeRelay(relay: string): void {
  try {
    localStorage.setItem(ACK_KEY, normalizeRelay(relay));
  } catch {
    // Storage blocked: the question comes back next time, which is the safe side.
  }
}

/** Thrown by a clone, pull or push that would go through a relay the person has not agreed to. The panel answers it with the question. */
export class GitRelayNeedsChoice extends Error {
  constructor(readonly check: Exclude<RelayCheck, { kind: "ok" }>) {
    super(check.kind === "none" ? "Choose a git relay before cloning, pulling or pushing." : `Confirm the git relay ${check.host} before cloning, pulling or pushing.`);
    this.name = "GitRelayNeedsChoice";
  }
}

/** The relay to hand isomorphic-git, or the question to ask first. */
export function relayForRemote(relay: string | null | undefined, acknowledged: string | null = acknowledgedRelay()): string {
  const check = checkRelay(relay, acknowledged);
  if (check.kind !== "ok") throw new GitRelayNeedsChoice(check);
  return check.relay;
}
