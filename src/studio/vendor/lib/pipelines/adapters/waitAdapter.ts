// Wait: a step that holds the run until something happens — some seconds pass, a time of day arrives, a file turns up in the project folder, or a dataset gets a new version. What was wired into it goes on when it is
// over. A wait for a file or a dataset gives up after a time you set and then fails (or lets the run go on). It runs inside the coordinator, not in a job, so waiting never holds one of the few job slots, and a
// cancel ends it at once. The project has to stay open in the tab meanwhile: nothing runs while it is closed.
import { accessProjectFolder, readBytesFrom } from "../portability/projectFolder";
import { parseFolderPath } from "../portability/folderPath";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { waitAdapterConfigSchema } from "../schemas";
import type { ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface WaitConfig {
  projectId: string;
  until: "seconds" | "time" | "file" | "datasetVersion";
  seconds?: number;
  /** A time of day ("07:30", the next time it is that) or a date and time ("2026-10-20T07:30"). */
  time?: string;
  /** The file to wait for, inside the project folder. */
  path?: string;
  datasetId?: string;
  checkEverySeconds?: number;
  giveUpAfterSeconds?: number;
  onTimeout?: "fail" | "continue";
}

export const MAX_WAIT_SECONDS = 24 * 3600;

/** When a time written for this step arrives: the next "HH:MM" from `now`, or the date and time given. */
export function waitUntilTime(text: string, now: number): number | null {
  const clock = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (clock) {
    const h = Number(clock[1]);
    const m = Number(clock[2]);
    if (h > 23 || m > 59) return null;
    const at = new Date(now);
    at.setHours(h, m, 0, 0);
    if (at.getTime() <= now) at.setDate(at.getDate() + 1);
    return at.getTime();
  }
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : parsed;
}

const seconds = (ms: number): number => +(Math.max(0, ms) / 1000).toFixed(1);

/** Sleeps `ms`, waking early (false) if the run is cancelled. */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(false);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve(true);
    }, Math.max(0, ms));
    const stop = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", stop, { once: true });
  });
}

export const waitAdapter: OperationAdapter<WaitConfig> = {
  operationId: "control.wait",
  operationVersion: 1,
  owningModule: "control",
  inputPorts: [{ name: "after", kind: "Any", required: false }],
  outputPorts: [{ name: "after", kind: "Any", required: false }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "read-only",
  usesEngine: false,
  control: { role: "subrun", passThrough: ["after"] },
  capabilities: { cancellation: true, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: WaitConfig): Promise<ValidateResult> {
    const parsed = waitAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    const issues: ValidateResult["issues"] = [];
    if (config.until === "time" && waitUntilTime(config.time ?? "", Date.now()) === null) issues.push({ severity: "error", message: `“${config.time}” isn't a time. Write it as 07:30, or as a date and time such as 2026-10-20T07:30.` });
    if (config.until === "file") {
      const path = parseFolderPath((config.path ?? "").split("/").slice(0, -1).join("/"));
      if (!config.path || !path.ok) issues.push({ severity: "error", message: "Give the path of the file inside the project folder, such as incoming/orders.csv." });
    }
    return { ok: issues.length === 0, issues };
  },

  async execute(ctx: ExecuteContext<WaitConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const passOn: ExecuteResult["outputs"] = ctx.inputs.after ? { after: ctx.inputs.after } : {};
    const done = (note: string, warnings?: string[]): ExecuteResult => ({ ok: true, outputs: passOn, diagnostics: [note], note, ...(warnings ? { warnings } : {}) });
    const signal = ctx.cancellationSignal;
    const started = Date.now();

    if (config.until === "seconds") {
      const seconds = Math.min(config.seconds ?? 0, MAX_WAIT_SECONDS);
      await sleep(seconds * 1000, signal);
      return done(`Waited ${seconds} second${seconds === 1 ? "" : "s"}.`);
    }
    if (config.until === "time") {
      const at = waitUntilTime(config.time ?? "", started);
      if (at === null) return fail(`“${config.time}” isn't a time.`);
      if (at - started > MAX_WAIT_SECONDS * 1000) return fail("That is more than a day away; a wait is at most a day.");
      await sleep(at - started, signal);
      return done(`Waited until ${new Date(at).toLocaleString()}.`);
    }

    // waiting for something that may never come: look every so often, and give up after a while
    const every = Math.max(0.01, config.checkEverySeconds ?? 5) * 1000;
    const giveUp = Math.min(config.giveUpAfterSeconds ?? 600, MAX_WAIT_SECONDS) * 1000;
    let present: () => Promise<boolean>;
    let what: string;
    if (config.until === "file") {
      const parts = (config.path ?? "").split("/").filter(Boolean);
      const fileName = parts.pop();
      if (!fileName) return fail("Give the path of the file to wait for.");
      what = `the file ${config.path}`;
      present = async () => {
        const access = await accessProjectFolder(config.projectId, { prompt: false });
        if (!access.ok) throw new Error(access.reason);
        return (await readBytesFrom(access.root, parts, fileName)) !== null;
      };
    } else {
      if (!config.datasetId) return fail("Choose the dataset to wait for.");
      const before = await resolveDatasetVersion(config.projectId, config.datasetId, { policy: "latestReady" });
      const seen = before.ok ? before.version.id : null;
      what = "a new version of the dataset";
      present = async () => {
        const now = await resolveDatasetVersion(config.projectId, config.datasetId!, { policy: "latestReady" });
        return now.ok && now.version.id !== seen;
      };
    }
    for (;;) {
      let found: boolean;
      try {
        found = await present();
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      if (found) return done(`${what[0].toUpperCase()}${what.slice(1)} arrived after ${seconds(Date.now() - started)} s.`);
      if (Date.now() - started >= giveUp) {
        const message = `Gave up waiting for ${what} after ${seconds(giveUp)} s.`;
        return config.onTimeout === "continue" ? done(message, [message]) : fail(message);
      }
      if (!(await sleep(Math.min(every, Math.max(0, giveUp - (Date.now() - started))), signal))) return done("Stopped waiting, the run was cancelled.");
    }
  },
};
