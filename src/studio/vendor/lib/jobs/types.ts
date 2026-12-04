export type JobKind =
  | "import"
  | "extract"
  | "convert"
  | "profile"
  | "transform"
  | "export"
  | "sync"
  | "gc"
  | "archive"
  | "pipelineStep"
  | "researchStage"
  | "ocr"
  | "integrity"
  | "explain"
  | "tune"
  | "error-analysis";

/** Jobs whose work lives in the memory of the page that started them (the rows it holds, the closures that report back), so one cannot be re-run from its saved record: after a reload
 *  it is gone and is started again from the screen that offered it. */
export const LIVE_WORK_KINDS: ReadonlySet<JobKind> = new Set<JobKind>(["explain", "tune", "error-analysis"]);

export type JobState = "queued" | "running" | "done" | "failed" | "cancelled";

/**
 * A job that downloads a file through the download manager (lib/net/downloads), which keeps every whole part it fetched: a Kaggle import, a Hugging Face import that copies the
 * files, or an import or pull from Google Drive / OneDrive / Dropbox. Such a job is not lost by a reload: it is held, and when it is resumed it carries on from the last whole part.
 */
export function isDownloadJob(job: Pick<Job, "kind" | "input">): boolean {
  if (job.kind !== "import" || !job.input || typeof job.input !== "object") return false;
  const input = job.input as { kaggleImport?: unknown; hfImport?: unknown; driveImport?: unknown; drivePull?: unknown; mode?: unknown };
  return input.kaggleImport === true || input.driveImport === true || input.drivePull === true || (input.hfImport === true && input.mode !== "live");
}

export type JobProgressUnit = "rows" | "bytes" | "files" | "steps";

export interface JobProgress {
  /** 0-100; absent means indeterminate (spinner, not a bar). */
  pct?: number;
  unit: JobProgressUnit;
  done: number;
  total?: number;
  /** Short human label for the current phase, e.g. "Indexing…" — ImportQueueStatus's old role. */
  stage?: string;
  /** Bytes moved so far, independent of `unit` — a file-count job can still report bytes. */
  bytesDone?: number;
  bytesTotal?: number;
  /** Filled by the runner from successive bytesDone samples; absent while warming up. */
  bytesPerSec?: number;
  etaSec?: number;
}

export interface JobErrorInfo {
  message: string;
  retryable: boolean;
  /** A drive sign-in ran out: signing in again and retrying carries on (lib/cloudDrive). Names the account, never a token. */
  reauth?: { provider: "google" | "microsoft" | "dropbox"; accountId: string; shared?: boolean };
  /** A pipeline step's failure that can pass by itself; the run retries it (not the same as `retryable`, which re-queues a job by hand). */
  transient?: boolean;
}

export interface JobLogEntry {
  timestamp: number;
  level: "info" | "warn" | "error";
  message: string;
}

export const JOB_LOG_RING_SIZE = 200;

export interface Job {
  id: string;
  projectId: string;
  kind: JobKind;
  title: string;
  state: JobState;
  /** Higher runs first among queued jobs. */
  priority: number;
  progress: JobProgress;
  /** The work can be paused (it stops starting new pieces and finishes the one it is in). */
  pausable?: boolean;
  /** "pausing": a pause is asked for and the running piece is finishing. "paused": the work is waiting. Absent: not paused. */
  pause?: "pausing" | "paused";
  error?: JobErrorInfo;
  attempts: number;
  logs: JobLogEntry[];
  resultRefs?: Record<string, unknown>;
  /** Handler-specific, JSON-serializable — e.g. { fileName, formatId } for an import job. */
  input: unknown;
  createdAt: number;
  updatedAt: number;
}

export interface JobContext {
  job: Job;
  signal: AbortSignal;
  report(progress: Partial<JobProgress>): void;
  log(level: JobLogEntry["level"], message: string): void;
}

/** Returns resultRefs to store on the job, or void. Throwing (other than via an aborted signal)
 *  marks the job failed with the thrown message. */
export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown> | void>;
