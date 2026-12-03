// One alert per pipeline RUN, not per step: a run that fails (or is held at a quality gate, or finishes with a
// warning) tells you, even when you are looking at another view or another tab. Uses the same preferences as
// Job Centre alerts (desktop alert, only-when-hidden, on done / on failed, webhook). Nothing but the pipeline's
// name, the run's status and its one-line summary leaves the app — never rows or file contents.
//
// What alerts: a failed run, a gated run, a run that finished with a warning ("on failed" — they need a look), and
// a succeeded run ("on done", and only when it lasted at least the minimum duration: a two-second run is not news).
// A failure alerts however short it was. A run someone cancelled does not alert: they were there.

import { requestOpenView } from "@/lib/studioNavigation";
import { notify } from "@/lib/governance/notifications";
import { recordActivity } from "@/lib/governance/activity";
import { desktopNotificationsSupported, sendWebhook } from "@/lib/jobs/notify";
import { useNotificationPrefs, type NotificationPrefs } from "@/lib/jobs/notifyPrefs";
import { webhookBody, type WebhookMessage } from "@/lib/jobs/webhookFormat";
import { subscribePipelineEvents } from "../events";
import { getDefinition } from "../definitions/revisionStore";
import { getRun } from "../runs/store";
import type { PipelineRun } from "../types";

export interface RunAlert {
  title: string;
  body: string;
  /** Needs a look (failed, gated, warning) as opposed to simply finished. */
  needsAttention: boolean;
}

function durationLabel(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} m ${s % 60} s` : `${Math.floor(m / 60)} h ${m % 60} m`;
}

/** A desktop alert has room for a sentence or two; the whole reason is in the run's details, one click away. */
export const MAX_ALERT_BODY = 240;

function brief(text: string): string {
  return text.length <= MAX_ALERT_BODY ? text : `${text.slice(0, MAX_ALERT_BODY - 1).trimEnd()}…`;
}

/** What to tell someone about a finished run, or null for a run that is not worth an alert (still going, cancelled). */
export function runAlertFor(run: PipelineRun, pipelineName: string): RunAlert | null {
  const summary = run.failureSummary ? `: ${run.failureSummary}` : "";
  switch (run.status) {
    case "failed":
      return { title: "Pipeline failed", body: brief(`${pipelineName}${summary || ", a step failed"}`), needsAttention: true };
    case "interrupted":
      return { title: "Pipeline interrupted", body: brief(`${pipelineName}${summary}`), needsAttention: true };
    case "blocked":
      return { title: "Pipeline blocked", body: brief(`${pipelineName}${summary}`), needsAttention: true };
    case "gated":
      return { title: "Pipeline held at a quality gate", body: brief(`${pipelineName}${summary}`), needsAttention: true };
    case "succeeded_with_warnings":
      return { title: "Pipeline finished with a warning", body: brief(`${pipelineName}${summary}`), needsAttention: true };
    case "succeeded":
      return { title: "Pipeline finished", body: `${pipelineName} · took ${durationLabel(run.updatedAt - run.createdAt)}`, needsAttention: false };
    default:
      return null; // queued, running, cancelling, cancelled, validating: nothing to announce
  }
}

export function shouldNotifyRun(run: PipelineRun, alert: RunAlert, prefs: NotificationPrefs, channel: "desktop" | "webhook", ctx: { hidden: boolean }): boolean {
  // A finished run that was brief is not news; a problem is, however brief.
  if (!alert.needsAttention && run.updatedAt - run.createdAt < prefs.minDurationSec * 1000) return false;
  if (channel === "desktop") {
    if (!prefs.desktop) return false;
    if (prefs.onlyWhenHidden && !ctx.hidden) return false;
    return alert.needsAttention ? prefs.onFailed : prefs.onDone;
  }
  if (!prefs.webhook.enabled || !prefs.webhook.url.trim().startsWith("https://")) return false;
  return alert.needsAttention ? prefs.webhook.onFailed : prefs.webhook.onDone;
}

export interface RunWebhookPayload {
  source: "dlway";
  event: "pipeline.done" | "pipeline.failed";
  pipeline: { id: string; name: string };
  run: { id: string; status: PipelineRun["status"]; startedAt: string; finishedAt: string; durationMs: number; summary?: string };
}

/** Deliberately minimal, like a job's webhook: what ran, how it ended, and the one-line summary. */
export function runWebhookPayload(run: PipelineRun, pipelineName: string, alert: RunAlert): RunWebhookPayload {
  return {
    source: "dlway",
    event: alert.needsAttention ? "pipeline.failed" : "pipeline.done",
    pipeline: { id: run.definitionId, name: pipelineName },
    run: {
      id: run.id,
      status: run.status,
      startedAt: new Date(run.createdAt).toISOString(),
      finishedAt: new Date(run.updatedAt).toISOString(),
      durationMs: run.updatedAt - run.createdAt,
      ...(run.failureSummary ? { summary: run.failureSummary } : {}),
    },
  };
}

/** Shows an alert whose click opens the run in Pipelines. */
function showDesktopAlert(run: PipelineRun, alert: RunAlert): void {
  try {
    const shown = new Notification(alert.title, { body: alert.body, tag: run.id });
    shown.onclick = () => {
      window.focus();
      requestOpenView({ view: "pipelines", target: { definitionId: run.definitionId, runId: run.id } });
      shown.close();
    };
  } catch {
    // Some platforms (Android Chrome) only allow alerts from a service worker.
  }
}

let stopNotifier: (() => void) | null = null;

/** Raises an alert when a pipeline run ends. Idempotent, like the job notifier. */
export function startRunNotifier(): () => void {
  if (stopNotifier) return stopNotifier;
  void useNotificationPrefs.getState().load();
  const unsubscribe = subscribePipelineEvents((event) => {
    if (event.kind !== "run") return;
    void (async () => {
      const run = await getRun(event.runId);
      if (!run) return;
      const definition = await getDefinition(run.definitionId).catch(() => undefined);
      const alert = runAlertFor(run, definition?.name ?? "A pipeline");
      if (!alert) return;
      // in the notifications centre and the activity log, whatever the alert preferences say about the desktop and the webhook
      void notify(run.projectId, [{ kind: "run", title: alert.title, body: alert.body, attention: alert.needsAttention, key: `run:${run.id}:${run.status}`, link: { view: "pipelines", target: { definitionId: run.definitionId, runId: run.id } } }]);
      void recordActivity(run.projectId, { kind: "refresh", action: `${definition?.name ?? "A pipeline"} ${run.status.replace(/_/g, " ")}`, target: run.definitionId, ...(run.failureSummary ? { detail: run.failureSummary } : {}) });
      const prefs = useNotificationPrefs.getState().prefs;
      const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
      if (shouldNotifyRun(run, alert, prefs, "desktop", { hidden }) && desktopNotificationsSupported() && Notification.permission === "granted") showDesktopAlert(run, alert);
      if (shouldNotifyRun(run, alert, prefs, "webhook", { hidden })) {
        const name = definition?.name ?? "A pipeline";
        const message: WebhookMessage = { title: alert.title, text: alert.body, problem: alert.needsAttention, facts: [["Pipeline", name], ["Status", run.status.replace(/_/g, " ")], ["Took", durationLabel(run.updatedAt - run.createdAt)]] };
        void sendWebhook(prefs.webhook.url.trim(), webhookBody(message, runWebhookPayload(run, name, alert), prefs.webhook.format));
      }
    })().catch(() => {});
  });
  stopNotifier = () => {
    unsubscribe();
    stopNotifier = null;
  };
  return stopNotifier;
}
