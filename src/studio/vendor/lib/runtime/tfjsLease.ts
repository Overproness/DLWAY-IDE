// Who is using TensorFlow.js right now (plan §7.11: "coordinate TF.js worker use across Code, Fine-Tune,
// and Pipelines; exclusive GPU allocation by default"). Every TF.js run — one in the Code editor or
// Fine-Tune, or a pipeline step — holds a lease while it runs, so two trainings never fight over the
// GPU's memory:
//   - a pipeline step needs the GPU to itself: it waits until nothing else holds a lease;
//   - an interactive run (Code editor, Fine-Tune) is refused, with a reason, while a pipeline step holds one.
//     Interactive runs don't exclude each other — they never have, and each has its own worker.
// A pipeline step waits (with a message, and it can be cancelled) rather than failing, because it may be
// running unattended; a person at the keyboard gets an immediate answer instead.
//
// Pure and dependency-free, so both the React hook and the pipeline runner can import it.

export type TfjsUser = "interactive" | "pipeline";

export interface TfjsHolder {
  user: TfjsUser;
  label: string;
}

export interface TfjsLease {
  /** Gives the lease back. Safe to call more than once. */
  release(): void;
}

export type TryAcquire = ({ ok: true } & TfjsLease) | { ok: false; heldBy: TfjsHolder };

const held = new Set<{ id: number } & TfjsHolder>();
const listeners = new Set<() => void>();
let nextId = 1;

function notify(): void {
  for (const listener of [...listeners]) listener();
}

export function currentHolders(): TfjsHolder[] {
  return [...held].map(({ user, label }) => ({ user, label }));
}

/** Runs `listener` whenever a lease is released. Returns the way to stop listening. */
export function subscribeTfjsLease(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Takes a lease if the rules allow it right now; otherwise says who is in the way. */
export function tryAcquireTfjs(user: TfjsUser, label: string): TryAcquire {
  const blocker = [...held].find((h) => (user === "pipeline" ? true : h.user === "pipeline"));
  if (blocker) return { ok: false, heldBy: { user: blocker.user, label: blocker.label } };

  const entry = { id: nextId++, user, label };
  held.add(entry);
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      held.delete(entry);
      notify();
    },
  };
}

/** How to name what is in the way, in a sentence. */
export function describeHolder(holder: TfjsHolder): string {
  return holder.user === "pipeline" ? `a pipeline (${holder.label})` : "a run in the Code editor or Fine-Tune";
}

export class TfjsLeaseAborted extends Error {
  constructor() {
    super("Cancelled while waiting for TensorFlow.js.");
    this.name = "TfjsLeaseAborted";
  }
}

export class TfjsLeaseTimeout extends Error {
  constructor(waitedMs: number, holder: TfjsHolder) {
    super(`TensorFlow.js stayed busy with ${describeHolder(holder)} for ${Math.round(waitedMs / 60_000)} minute(s), so this step never got its turn. Try again when it has finished.`);
    this.name = "TfjsLeaseTimeout";
  }
}

/** How long a pipeline step waits for its turn before giving up. */
export const DEFAULT_LEASE_WAIT_MS = 30 * 60_000;

export interface PipelineLeaseOptions {
  label: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Called at the start of the wait, and again each time something else takes the lease first. */
  onWaiting?: (heldBy: TfjsHolder) => void;
}

/** Waits for the GPU to itself. Rejects with TfjsLeaseAborted if `signal` fires, or TfjsLeaseTimeout. */
export function acquireTfjsForPipeline(options: PipelineLeaseOptions): Promise<TfjsLease> {
  if (options.signal?.aborted) return Promise.reject(new TfjsLeaseAborted());
  const first = tryAcquireTfjs("pipeline", options.label);
  if (first.ok) return Promise.resolve(first);

  const waitLimit = options.timeoutMs ?? DEFAULT_LEASE_WAIT_MS;
  options.onWaiting?.(first.heldBy);
  return new Promise<TfjsLease>((resolve, reject) => {
    let lastBlocker = first.heldBy;
    const onAbort = () => finish(() => reject(new TfjsLeaseAborted()));
    const timer = setTimeout(() => finish(() => reject(new TfjsLeaseTimeout(waitLimit, lastBlocker))), waitLimit);
    const unsubscribe = subscribeTfjsLease(() => {
      const attempt = tryAcquireTfjs("pipeline", options.label);
      if (attempt.ok) return finish(() => resolve(attempt));
      lastBlocker = attempt.heldBy;
      options.onWaiting?.(attempt.heldBy);
    });
    options.signal?.addEventListener("abort", onAbort, { once: true });

    let done = false;
    function finish(settle: () => void) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe();
      options.signal?.removeEventListener("abort", onAbort);
      settle();
    }
  });
}

/** Test-only: forget every lease and listener. */
export function resetTfjsLeaseForTests(): void {
  held.clear();
  listeners.clear();
}
