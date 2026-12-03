// A pause that work can honour at the points where it is safe to stop: asked for by one side (the job centre's Pause button), waited out by the other (a search
// that will not start another trial until it is released). Work already under way is never interrupted; it finishes, and the gate holds what comes next.
//
// Time spent held is counted, so a time limit measures time spent working and a pause does not use it up.

export class PauseGate {
  private asked = false;
  private holding = false;
  private heldSince = 0;
  private heldTotal = 0;
  private releaseAll: (() => void) | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly clock: () => number;

  constructor(clock: () => number = () => Date.now()) {
    this.clock = clock;
  }

  /** Ask the work to stop starting new pieces. It goes on with the piece it is in. */
  request(): void {
    if (this.asked) return;
    this.asked = true;
    this.notify();
  }

  /** Let the work go on. Wakes whatever is held. */
  release(): void {
    if (!this.asked) return;
    this.asked = false;
    const wake = this.releaseAll;
    this.releaseAll = null;
    wake?.();
    this.notify();
  }

  /** A pause was asked for (the running piece may still be finishing). */
  get requested(): boolean {
    return this.asked;
  }

  /** The work has stopped at the gate and is waiting. */
  get idle(): boolean {
    return this.holding;
  }

  /** Called by the work between pieces. Resolves at once when no pause is asked for; otherwise waits for `release()` or for `signal` to abort. */
  async hold(signal?: AbortSignal): Promise<void> {
    if (!this.asked || signal?.aborted) return;
    this.holding = true;
    this.heldSince = this.clock();
    this.notify();
    await new Promise<void>((resolve) => {
      const previous = this.releaseAll;
      const done = () => {
        signal?.removeEventListener("abort", done);
        resolve();
      };
      this.releaseAll = () => {
        previous?.();
        done();
      };
      signal?.addEventListener("abort", done, { once: true });
    });
    this.heldTotal += this.clock() - this.heldSince;
    this.holding = false;
    this.notify();
  }

  /** Milliseconds spent held so far, counting a hold still going on. */
  heldMs(): number {
    return this.heldTotal + (this.holding ? this.clock() - this.heldSince : 0);
  }

  /** Called whenever the state changes. Returns the way to stop listening. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
