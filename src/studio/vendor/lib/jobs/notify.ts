"use client";

// Job-finished alerts for a local-first app: jobs only run while a DLWAY tab is open, so the useful
// signal is a desktop alert when that tab is in the background, plus an optional webhook the
// browser fires itself. Nothing goes through the DLWAY server.

import { useJobStore } from "./jobStore";
import { useNotificationPrefs, type NotificationPrefs } from "./notifyPrefs";
import { webhookBody, type WebhookMessage } from "./webhookFormat";
import type { Job, JobKind } from "./types";

type FinishedJob = Job & { state: "done" | "failed" };

/** Background housekeeping — never worth interrupting someone for. A pipeline's steps are silent too: the run
 *  they belong to raises ONE alert when it ends (lib/pipelines/runtime/runNotify.ts), not one per step. */
const SILENT_KINDS = new Set<JobKind>(["gc", "sync", "pipelineStep", "integrity"]);

const KIND_LABEL: Record<JobKind, string> = {
  import: "Import",
  extract: "Extraction",
  convert: "Conversion",
  profile: "Profiling",
  transform: "Transform",
  export: "Export",
  sync: "Sync",
  gc: "Clean-up",
  archive: "Archive",
  pipelineStep: "Pipeline step",
  researchStage: "Research figures",
  ocr: "Research OCR",
  integrity: "Data check",
  explain: "Explanation",
  tune: "Tuning",
  "error-analysis": "Error analysis",
};

/** Jobs that were queued/running in `prev` and are done or failed in `next`. Jobs absent from `prev`
 *  (hydrated from IndexedDB at boot) are ignored, so a reload never replays old alerts. */
export function finishedTransitions(prev: Record<string, Job>, next: Record<string, Job>): FinishedJob[] {
  const out: FinishedJob[] = [];
  for (const [id, job] of Object.entries(next)) {
    const before = prev[id];
    if (!before || (before.state !== "running" && before.state !== "queued")) continue;
    if (job.state === "done" || job.state === "failed") out.push(job as FinishedJob);
  }
  return out;
}

export function shouldNotify(job: FinishedJob, prefs: NotificationPrefs, channel: "desktop" | "webhook", ctx: { hidden: boolean }): boolean {
  if (SILENT_KINDS.has(job.kind)) return false;
  if (job.updatedAt - job.createdAt < prefs.minDurationSec * 1000) return false;
  if (channel === "desktop") {
    if (!prefs.desktop) return false;
    if (prefs.onlyWhenHidden && !ctx.hidden) return false;
    return job.state === "done" ? prefs.onDone : prefs.onFailed;
  }
  if (!prefs.webhook.enabled || validateWebhookUrl(prefs.webhook.url) !== null) return false;
  return job.state === "done" ? prefs.webhook.onDone : prefs.webhook.onFailed;
}

function durationLabel(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} m ${s % 60} s` : `${Math.floor(m / 60)} h ${m % 60} m`;
}

export function notificationContent(job: FinishedJob): { title: string; body: string } {
  const label = KIND_LABEL[job.kind] ?? job.kind;
  if (job.state === "failed") {
    return { title: `${label} failed`, body: `${job.title}: ${job.error?.message ?? "the job stopped with an error"}` };
  }
  return { title: `${label} finished`, body: `${job.title} · took ${durationLabel(job.updatedAt - job.createdAt)}` };
}

export interface WebhookPayload {
  source: "dlway";
  event: "job.done" | "job.failed";
  job: { id: string; kind: JobKind; title: string; state: "done" | "failed"; startedAt: string; finishedAt: string; durationMs: number; error?: string };
}

/** Deliberately minimal: what finished and how it went. Never rows, file contents or paths beyond
 *  the job's own title. */
export function webhookPayload(job: FinishedJob): WebhookPayload {
  return {
    source: "dlway",
    event: job.state === "done" ? "job.done" : "job.failed",
    job: {
      id: job.id,
      kind: job.kind,
      title: job.title,
      state: job.state,
      startedAt: new Date(job.createdAt).toISOString(),
      finishedAt: new Date(job.updatedAt).toISOString(),
      durationMs: job.updatedAt - job.createdAt,
      ...(job.state === "failed" && job.error ? { error: job.error.message } : {}),
    },
  };
}

/** Null when usable; otherwise what to fix. */
export function validateWebhookUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return "Enter the webhook URL.";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "That isn't a valid URL.";
  }
  if (parsed.protocol !== "https:") return "Use an https:// URL. Browsers block plain http requests from this page.";
  return null;
}

export type WebhookResult = { status: "delivered" } | { status: "unconfirmed" } | { status: "error"; message: string };

/** POSTs as text/plain so the browser sends a simple request (no preflight). If the endpoint
 *  doesn't allow cross-origin requests, retries in no-cors mode: the request still goes out, but
 *  the browser hides the response, so delivery can't be confirmed. */
export async function sendWebhook(url: string, payload: WebhookPayload | object, fetchImpl: typeof fetch = fetch): Promise<WebhookResult> {
  const init: RequestInit = { method: "POST", headers: { "Content-Type": "text/plain;charset=UTF-8" }, body: JSON.stringify(payload), keepalive: true };
  try {
    const res = await fetchImpl(url, { ...init, mode: "cors" });
    return res.ok ? { status: "delivered" } : { status: "error", message: `The endpoint answered ${res.status}${res.statusText ? ` ${res.statusText}` : ""}.` };
  } catch {
    try {
      await fetchImpl(url, { ...init, mode: "no-cors" });
      return { status: "unconfirmed" };
    } catch {
      return { status: "error", message: "Couldn't reach the endpoint. Check the URL and your connection." };
    }
  }
}

export function desktopNotificationsSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

// ── "Open Jobs" hand-off from a clicked alert ─────────────────────────────────────────────────────
// The alert may be clicked while another studio view is showing, so DataHub (which owns the job
// centre) may not be mounted yet. The request is kept here until DataHub reads it on mount, and an
// event covers the already-mounted case.

export const OPEN_JOBS_EVENT = "dlway:open-jobs";
let pendingOpenJobs = false;

export function requestOpenJobs(): void {
  pendingOpenJobs = true;
  window.dispatchEvent(new CustomEvent(OPEN_JOBS_EVENT));
}

/** True once per request. */
export function consumeOpenJobsRequest(): boolean {
  const pending = pendingOpenJobs;
  pendingOpenJobs = false;
  return pending;
}

let stopNotifier: (() => void) | null = null;

/** Subscribes to the job store and raises alerts. Idempotent, like startScheduler. */
export function startJobNotifier(): () => void {
  if (stopNotifier) return stopNotifier;
  void useNotificationPrefs.getState().load();
  let prevJobs = useJobStore.getState().jobs;
  const unsubscribe = useJobStore.subscribe((state) => {
    const finished = finishedTransitions(prevJobs, state.jobs);
    prevJobs = state.jobs;
    if (finished.length === 0) return;
    const prefs = useNotificationPrefs.getState().prefs;
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    for (const job of finished) {
      if (shouldNotify(job, prefs, "desktop", { hidden }) && desktopNotificationsSupported() && Notification.permission === "granted") {
        try {
          const { title, body } = notificationContent(job);
          const alert = new Notification(title, { body, tag: job.id });
          alert.onclick = () => {
            window.focus();
            requestOpenJobs();
            alert.close();
          };
        } catch {
          // Some platforms (Android Chrome) only allow alerts from a service worker.
        }
      }
      if (shouldNotify(job, prefs, "webhook", { hidden })) {
        const content = notificationContent(job);
        const message: WebhookMessage = { title: content.title, text: content.body, problem: job.state === "failed", facts: [["Job", job.title], ["Result", job.state], ["Took", durationLabel(job.updatedAt - job.createdAt)]] };
        void sendWebhook(prefs.webhook.url.trim(), webhookBody(message, webhookPayload(job), prefs.webhook.format)).then((result) => {
          const message =
            result.status === "delivered"
              ? "Webhook delivered."
              : result.status === "unconfirmed"
                ? "Webhook sent, but this endpoint doesn't confirm delivery."
                : `Webhook failed: ${result.message}`;
          useJobStore.getState().appendLog(job.id, result.status === "error" ? "warn" : "info", message);
        });
      }
    }
  });
  stopNotifier = () => {
    unsubscribe();
    stopNotifier = null;
  };
  return stopNotifier;
}
