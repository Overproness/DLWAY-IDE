// One LoRA run on a kernel, from DLWAY's side: send the script and the rows, start it as a process of its own, look at what it writes until
// it ends, ask it to stop when told to, and bring its adapter back. The state it keeps is only the offsets it has read to and what it has
// folded from the lines, so a run can be picked up again, from the start of its file, by anyone who knows its folder: after a reload, or on
// another day, as long as the kernel still has the folder.
//
// Two things are deliberate. A poll that finds the kernel busy (the editor, a pipeline) is skipped, not counted against the run. And "lost" is
// not "failed": when the kernel stops answering the run may well still be going, so the job says it lost contact and leaves the process alone.

import { KernelBusy, runFolder, type KernelApi, type PollAnswer, type RemoteFile } from "./api";
import { applyMetricLine, initialProgress, parseMetricLines, type KernelProgress } from "./protocol";
import { OOM_GUARD_PY } from "@/lib/training/oom/guardPy";
import { RUNNER_PY } from "./snippets";

export const DEFAULT_POLL_MS = 3000;
/** After this many looks in a row that did not work, the job says it has lost the kernel. */
export const LOST_AFTER_FAILURES = 8;
/** An adapter this large is left on the kernel: it would take many minutes to bring through the browser, and the person should choose to. */
export const MAX_FETCH_BYTES = 300 * 1024 * 1024;
/** How long a run is given to stop itself after being asked, before it is ended. */
export const STOP_GRACE_MS = 90_000;

export interface KernelRunFiles {
  /** The script, generated with the kernel option. */
  script: string;
  /** The rows, as the CSV the script reads. */
  dataset: string;
  datasetName: string;
  /** What starts the script; the real one unless a test brings its own. */
  runner?: string;
  /** The out-of-memory guard the script imports (`dlway_oom.py`); the real one unless a test brings its own. */
  guard?: string;
}

export type Contact = "ok" | "busy" | "lost";

export interface KernelJobView {
  progress: KernelProgress;
  /** The tail of what the run printed. */
  log: string[];
  contact: Contact;
  /** The person asked for it to stop and it has not ended yet. */
  stopping: boolean;
}

export interface KernelJobOptions {
  api: KernelApi;
  runId: string;
  onUpdate?: (view: KernelJobView) => void;
  pollMs?: number;
  /** Test seams. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

export type WatchEnd = "finished" | "lost" | "detached" | "missing";

const LOG_LINES = 400;
const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

export class AdapterTooLarge extends Error {
  constructor(readonly bytes: number, readonly folder: string) {
    super(`The adapter is ${(bytes / 1024 / 1024).toFixed(0)} MB, which is left on the kernel (in ${folder}/output) instead of being brought through the browser.`);
    this.name = "AdapterTooLarge";
  }
}

export class KernelJob {
  readonly folder: string;
  private progress: KernelProgress = initialProgress();
  private log: string[] = [];
  private contact: Contact = "ok";
  private offset = 0;
  private logOffset = 0;
  private stopAskedAt: number | null = null;
  private forced = false;
  private readonly api: KernelApi;
  private readonly listeners = new Set<(view: KernelJobView) => void>();
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  private readonly pollMs: number;

  constructor(private readonly options: KernelJobOptions) {
    this.api = options.api;
    this.folder = runFolder(options.runId);
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? Date.now;
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    if (options.onUpdate) this.listeners.add(options.onUpdate);
  }

  /** Calls `listener` with the view each time it changes. Returns what ends that. */
  listen(listener: (view: KernelJobView) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get view(): KernelJobView {
    return { progress: this.progress, log: this.log, contact: this.contact, stopping: this.stopAskedAt !== null };
  }

  private emit() {
    const view = this.view;
    for (const listener of this.listeners) listener(view);
  }

  /** Whether the person asked for it to stop. */
  get stopRequested(): boolean {
    return this.stopAskedAt !== null;
  }

  /** Sends the files and starts the run. Returns once it is started, which is when it runs on its own. */
  async start(files: KernelRunFiles, signal?: AbortSignal): Promise<void> {
    this.progress = { ...initialProgress(), message: "Sending the data to the kernel" };
    this.emit();
    await this.api.uploadFile(this.folder, "dataset.csv", files.dataset, signal);
    await this.api.uploadFile(this.folder, "dlway_oom.py", files.guard ?? OOM_GUARD_PY, signal);
    await this.api.uploadFile(this.folder, "finetune.py", files.script, signal);
    await this.api.uploadFile(this.folder, "runner.py", files.runner ?? RUNNER_PY, signal);
    this.progress = { ...this.progress, message: "Starting on the kernel" };
    this.emit();
    await this.api.launch(this.folder, signal);
  }

  /** One look: what the run wrote since the last, folded into the progress. Returns whether the run has ended. */
  async poll(signal?: AbortSignal): Promise<{ ended: boolean; missing: boolean }> {
    let answer: PollAnswer;
    try {
      answer = await this.api.poll(this.folder, { offset: this.offset, logOffset: this.logOffset }, signal);
    } catch (error) {
      if (error instanceof KernelBusy) {
        this.contact = "busy";
        this.emit();
        return { ended: false, missing: false };
      }
      throw error;
    }
    this.contact = "ok";
    if (answer.missing) return { ended: false, missing: true };
    this.offset = answer.offset;
    this.logOffset = answer.logOffset;
    if (answer.log) {
      this.log = [...this.log, ...answer.log.split(/\r?\n/).filter((line) => line.trim().length > 0)].slice(-LOG_LINES);
    }
    for (const line of parseMetricLines(answer.metrics).lines) this.progress = applyMetricLine(this.progress, line);

    const processEnded = !answer.alive;
    if (processEnded && !this.progress.finished) {
      // It ended, and the lines it wrote do not say how: read what is left once more (a look that reads nothing new is the last), then say what is known.
      if (answer.metrics.length > 0 && answer.offset < answer.metricsSize) return { ended: false, missing: false };
      const code = answer.exit?.code;
      const why = answer.exit?.killed ? "It was ended." : code === undefined ? "Its process is gone and it did not say why." : `Its process ended with exit code ${code}.`;
      const tail = this.log.slice(-3).join(" ").trim();
      this.progress = {
        ...this.progress,
        stage: "failed",
        message: "The run ended without finishing",
        error: { message: `${why}${tail ? ` The last it printed: ${tail.slice(-300)}` : ""}`, detail: null },
        finished: true,
      };
    }
    this.emit();
    return { ended: this.progress.finished, missing: false };
  }

  /** Looks until the run ends, the kernel cannot be reached, or the signal is aborted (the person left, or stopped watching). */
  async watch(signal?: AbortSignal): Promise<WatchEnd> {
    let failures = 0;
    let looks = 0;
    for (;;) {
      if (signal?.aborted) return "detached";
      try {
        const { ended, missing } = await this.poll(signal);
        if (missing) {
          this.progress = { ...this.progress, stage: "failed", message: "This run is not on the connected kernel", error: { message: "The run's folder is not on the kernel that is connected: it is a different kernel, or the folder was removed.", detail: null }, finished: true };
          this.emit();
          return "missing";
        }
        failures = 0;
        if (ended) return "finished";
      } catch (error) {
        if (signal?.aborted) return "detached";
        failures++;
        this.log = [...this.log, `Could not read the run: ${error instanceof Error ? error.message : String(error)}`].slice(-LOG_LINES);
        if (failures >= LOST_AFTER_FAILURES) {
          this.contact = "lost";
          this.emit();
          return "lost";
        }
      }
      await this.maybeForceStop(signal);
      looks++;
      // Easier on the kernel once a run settles into hours.
      await this.sleep(looks < 200 ? this.pollMs : this.pollMs * 2, signal);
    }
  }

  /** Asks the run to stop. It stops after its current step and keeps its best epoch; one that is not training yet cannot be asked, so it is ended. */
  async requestStop(signal?: AbortSignal): Promise<void> {
    if (this.stopAskedAt !== null) return;
    this.stopAskedAt = this.now();
    const graceful = this.progress.stage === "training";
    await this.api.stop(this.folder, !graceful, signal);
    if (!graceful) this.forced = true;
    this.emit();
  }

  private async maybeForceStop(signal?: AbortSignal): Promise<void> {
    if (this.stopAskedAt === null || this.forced || this.progress.finished) return;
    if (this.now() - this.stopAskedAt < STOP_GRACE_MS) return;
    this.forced = true;
    try {
      await this.api.stop(this.folder, true, signal);
    } catch {
      // The next look says whether it ended.
    }
  }

  /** The adapter's files, brought through the browser. Throws AdapterTooLarge, not a partial result, when it is too large. */
  async fetchAdapter(options: { signal?: AbortSignal; onProgress?: (doneBytes: number, totalBytes: number, name: string) => void; pieceBytes?: number; pauseMs?: number } = {}): Promise<{ name: string; bytes: Uint8Array }[]> {
    const { signal } = options;
    const files: RemoteFile[] = await this.api.list(this.folder, signal);
    const total = files.reduce((sum, file) => sum + file.size, 0);
    if (total > MAX_FETCH_BYTES) throw new AdapterTooLarge(total, this.folder);
    const out: { name: string; bytes: Uint8Array }[] = [];
    let done = 0;
    for (const file of files) {
      const bytes = new Uint8Array(file.size);
      let offset = 0;
      while (offset < file.size) {
        if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
        const piece = await this.api.readPiece(this.folder, file.name, offset, options.pieceBytes ?? 384 * 1024, signal);
        if (piece.bytes.length === 0) throw new Error(`The kernel returned nothing for ${file.name} at ${offset} of ${file.size} bytes.`);
        bytes.set(piece.bytes, offset);
        offset += piece.bytes.length;
        done += piece.bytes.length;
        options.onProgress?.(done, total, file.name);
        if (options.pauseMs && offset < file.size) await this.sleep(options.pauseMs, signal);
      }
      out.push({ name: file.name, bytes });
    }
    return out;
  }

  /** Removes the run's folder from the kernel. */
  cleanup(signal?: AbortSignal): Promise<boolean> {
    return this.api.cleanup(this.folder, signal);
  }
}
