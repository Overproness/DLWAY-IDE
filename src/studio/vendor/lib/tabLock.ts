// Per-project single-tab lock, protecting project-store.ts's in-memory cache from the
// data-loss race where two tabs each hold a stale snapshot of the same project and the
// second tab's write clobbers the first tab's edits ("last write wins on a stale read" —
// not literal IndexedDB corruption; IndexedDB itself serializes concurrent transactions
// safely, but the *application* cache above it does not).
//
// Built on the browser-native Web Locks API (navigator.locks) rather than a hand-rolled
// BroadcastChannel heartbeat/election: it gives exclusive-across-tabs acquisition, FIFO
// queueing, and automatic release on tab close or crash, for free. BroadcastChannel is used
// only for the voluntary "please let go" signal a blocked tab sends when the user clicks
// "Work here instead" — Web Locks has no built-in way to ask the current holder to release.

export type ProjectLockState = "acquiring" | "leader" | "blocked";

export interface ProjectLockHandle {
  getState(): ProjectLockState;
  subscribe(listener: (state: ProjectLockState) => void): () => void;
  /** Asks the current leader tab to release. A queued acquisition is always pending in the
   *  background once blocked (see queueForLock below), so this tab is promoted automatically
   *  as soon as the holder lets go — whether from this ask, or because it closed/switched
   *  away on its own. */
  requestTakeover(): void;
  /** Voluntarily releases (or abandons acquiring/queueing) this lock — call when switching
   *  away from the project or on unmount. Safe to call more than once. */
  release(): void;
}

function hasWebLocks(): boolean {
  return typeof navigator !== "undefined" && "locks" in navigator && navigator.locks != null;
}

/** Acquires a single-tab lock scoped to one project id. Degrades to "always leader" (never
 *  blocks) when the Web Locks API isn't available — matching the previously-unguarded
 *  behavior rather than locking everyone out on an old browser. */
export function acquireProjectLock(projectId: string): ProjectLockHandle {
  const lockName = `dlway-project:${projectId}`;
  const channelName = `dlway-project-lock:${projectId}`;

  let state: ProjectLockState = "acquiring";
  const listeners = new Set<(s: ProjectLockState) => void>();
  let releaseCurrentHold: (() => void) | null = null;
  let disposed = false;
  let channel: BroadcastChannel | null = null;
  let queuedAbort: AbortController | null = null;

  function setState(next: ProjectLockState) {
    if (state === next || disposed) return;
    state = next;
    listeners.forEach((listener) => listener(state));
  }

  /** Called once we've actually been granted the lock — resolves (letting the browser hand
   *  the lock to the next queued request, if any) only when release() or a takeover-driven
   *  releaseCurrentHold() call ends our hold. */
  function holdIndefinitely(): Promise<void> {
    setState("leader");
    return new Promise<void>((resolve) => {
      releaseCurrentHold = () => {
        releaseCurrentHold = null;
        resolve();
      };
    });
  }

  /** Sits in the browser's exclusive-lock queue for this project until it's our turn —
   *  covers both requestTakeover() and the holder simply releasing/closing on its own, so a
   *  blocked tab is promoted automatically either way, with no further clicks needed. */
  function queueForLock() {
    if (disposed || queuedAbort) return;
    queuedAbort = new AbortController();
    void navigator.locks
      .request(lockName, { mode: "exclusive", signal: queuedAbort.signal }, (lock) => {
        if (disposed || !lock) return;
        return holdIndefinitely();
      })
      .then(() => {
        queuedAbort = null;
        setState("blocked");
      })
      .catch(() => {
        // AbortError from release()'s queuedAbort.abort(), or the browser refusing — either
        // way we don't hold it and there's nothing further to do.
        queuedAbort = null;
      });
  }

  function attemptImmediate() {
    if (disposed) return;
    void navigator.locks
      .request(lockName, { mode: "exclusive", ifAvailable: true }, (lock) => {
        if (disposed) return;
        if (lock) return holdIndefinitely();
        // Not free right now — report blocked immediately, and queue a real request so we're
        // automatically promoted once the current holder releases, whichever way that happens.
        setState("blocked");
        queueForLock();
      })
      .then(() => setState("blocked"))
      .catch(() => setState("blocked"));
  }

  if (hasWebLocks()) {
    channel = new BroadcastChannel(channelName);
    channel.onmessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === "release-request" && state === "leader") {
        releaseCurrentHold?.();
      }
    };
    attemptImmediate();
  } else {
    setState("leader");
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    requestTakeover() {
      if (state === "leader" || !hasWebLocks()) return;
      channel?.postMessage({ type: "release-request" });
      queueForLock(); // no-op if one's already pending
    },
    release() {
      if (disposed) return;
      disposed = true;
      releaseCurrentHold?.();
      queuedAbort?.abort();
      channel?.close();
      listeners.clear();
    },
  };
}
