import type { JobContext, JobProgress } from "./types";

/** Rolling byte-rate estimate for one job. Lives in the runner, not the store: it's per-session
 *  bookkeeping that means nothing after a reload. */
export interface ThroughputState {
  startedAt: number;
  lastAt: number;
  lastBytes: number;
  /** Exponentially smoothed bytes/sec; 0 until the second sample. */
  rate: number;
}

/** Weight of the newest instantaneous sample. Low enough that one slow OPFS flush doesn't make
 *  the figure jump, high enough that a real stall shows within a couple of seconds. */
export const THROUGHPUT_SMOOTHING = 0.3;
/** The first moments of a transfer are dominated by setup cost, so no rate is shown before this. */
export const THROUGHPUT_WARMUP_MS = 1500;

export function advanceThroughput(prev: ThroughputState | undefined, bytesDone: number, now: number): ThroughputState {
  // No previous sample, or the counter went backwards (a new file in the same job restarted it).
  if (!prev || bytesDone < prev.lastBytes) {
    return { startedAt: prev?.startedAt ?? now, lastAt: now, lastBytes: bytesDone, rate: prev?.rate ?? 0 };
  }
  const dt = now - prev.lastAt;
  if (dt <= 0) return { ...prev, lastBytes: bytesDone };
  const instant = ((bytesDone - prev.lastBytes) * 1000) / dt;
  const rate = prev.rate === 0 ? instant : THROUGHPUT_SMOOTHING * instant + (1 - THROUGHPUT_SMOOTHING) * prev.rate;
  return { startedAt: prev.startedAt, lastAt: now, lastBytes: bytesDone, rate };
}

/** The rate/ETA fields to merge into a job's progress, or undefined ones while still warming up. */
export function throughputFields(
  state: ThroughputState,
  bytesTotal: number | undefined,
  now: number,
): Pick<JobProgress, "bytesPerSec" | "etaSec"> {
  if (now - state.startedAt < THROUGHPUT_WARMUP_MS || state.rate <= 0) return { bytesPerSec: undefined, etaSec: undefined };
  const remaining = bytesTotal !== undefined ? Math.max(0, bytesTotal - state.lastBytes) : undefined;
  return {
    bytesPerSec: state.rate,
    etaSec: remaining !== undefined ? remaining / state.rate : undefined,
  };
}

/** Wraps ctx.report for a byte-producing loop (putBlob's onProgress, a streamed fetch): reports
 *  at most every `intervalMs`, always lets the final byte through, and fills pct when the total
 *  is known. `offset`/`grandTotal` let a multi-file job report one continuous byte counter. */
export function createByteReporter(
  report: JobContext["report"],
  opts: { total?: number; offset?: number; grandTotal?: number; stage?: string; intervalMs?: number } = {},
): (bytes: number) => void {
  const interval = opts.intervalMs ?? 250;
  const offset = opts.offset ?? 0;
  const total = opts.grandTotal ?? opts.total;
  let lastEmit = 0;
  return (bytes) => {
    const now = Date.now();
    const done = offset + bytes;
    const finished = opts.total !== undefined && bytes >= opts.total;
    if (!finished && now - lastEmit < interval) return;
    lastEmit = now;
    report({
      bytesDone: done,
      bytesTotal: total,
      ...(total ? { pct: Math.min(100, (done / total) * 100) } : {}),
      ...(opts.stage ? { stage: opts.stage } : {}),
    });
  };
}
