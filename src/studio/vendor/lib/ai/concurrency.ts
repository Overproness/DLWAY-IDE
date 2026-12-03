/** Bounded, abortable concurrency shared by all AI surfaces. */
export class BoundedSlots {
  private active = 0;
  private waiting: (() => void)[] = [];
  constructor(private capacity: number) {}
  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const start = () => { signal?.removeEventListener("abort", abort); this.active++; resolve(); };
      const abort = () => { this.waiting = this.waiting.filter(item => item !== start); reject(signal?.reason); };
      if (this.active < this.capacity) start(); else { this.waiting.push(start); signal?.addEventListener("abort", abort, { once: true }); }
    });
    try { signal?.throwIfAborted(); return await work(); } finally { this.active--; this.waiting.shift()?.(); }
  }
}
