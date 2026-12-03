"use client";

import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useJobStore, selectJobsForProject } from "@/lib/jobs/jobStore";
import { cancelJob, retryJob, pauseQueue, resumeQueue, getRunnerStats, resumeHeldJob } from "@/lib/jobs/runner";
import { pauseJob, resumeJob } from "@/lib/jobs/liveWork";
import type { Job, JobState } from "@/lib/jobs/types";
import { groupPipelineRuns, isRunRow, runRowInput } from "@/lib/jobs/pipelineRunRows";
import { listDefinitionsByProject } from "@/lib/pipelines/definitions/revisionStore";
import { pipelineNameOf, rememberPipelineNames } from "@/lib/pipelines/operations/pipelineNames";
import { cancelRun } from "@/lib/pipelines/runtime/coordinator";
import { cn } from "@/lib/utils";
import { Dot, FieldLabel, HubButton, HubScreen, HubTopBar, Pill, ProgressBar, Spacer } from "@/components/studio/datahub/ui/hub";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useNotificationPrefs } from "@/lib/jobs/notifyPrefs";
import { NotificationSettings } from "./NotificationSettings";
import { DriveSignInAgain } from "@/components/studio/datahub/DriveSignInAgain";
import { formatBytes, formatDuration, formatRate, formatRelativeTime } from "@/components/studio/datahub/ui/format";

// Job centre — design/DataHub Design.dc.html artboard 14b ("summary rail + queue as a ledger, no
// card stacking"; 14a is superseded). The rail's counts, worker usage and processed bytes are all
// read from the real job store / runner. Inbound throughput sums the byte rate of running jobs
// (lib/jobs/throughput.ts). Notify channels are in-app toasts, desktop alerts and a webhook
// (lib/jobs/notify.ts); email and Slack don't exist in a local-first app and aren't offered.

const LEDGER_COLUMNS = "grid-cols-[26px_minmax(0,1.35fr)_minmax(0,1fr)_210px_120px_150px]";
const RECENT_FINISHED_LIMIT = 5;

const STATE_ORDER: Record<JobState, number> = { running: 0, queued: 1, failed: 2, cancelled: 3, done: 4 };

function isToday(ts: number): boolean {
  return new Date(ts).toDateString() === new Date().toDateString();
}

function isFinished(job: Job): boolean {
  return job.state === "done" || job.state === "cancelled";
}

/** A dataset this job produced or worked on, when its handler records one. */
function datasetIdOf(job: Job): string | null {
  const refs = job.resultRefs as { id?: unknown; folderResult?: { datasetId?: unknown } } | undefined;
  if (typeof refs?.id === "string" && refs.id) return refs.id;
  if (typeof refs?.folderResult?.datasetId === "string") return refs.folderResult.datasetId;
  const input = job.input as { datasetId?: unknown } | undefined;
  return typeof input?.datasetId === "string" ? input.datasetId : null;
}

/** Bytes a job moved, whether it counts bytes as its unit or reports them alongside files/rows. */
function bytesOf(job: Job): number {
  const { unit, done, total, bytesDone, bytesTotal } = job.progress;
  if (bytesTotal !== undefined || bytesDone !== undefined) return bytesTotal ?? bytesDone ?? 0;
  return unit === "bytes" ? (total ?? done) : 0;
}

function subtitleOf(job: Job): string {
  if (isRunRow(job)) return `pipeline run · ${job.progress.done} step${job.progress.done === 1 ? "" : "s"} finished`;
  const { unit, done, total, bytesDone, bytesTotal } = job.progress;
  if (bytesTotal) {
    const count = total && unit !== "bytes" ? ` · ${total.toLocaleString()} ${unit}` : "";
    return job.state === "running" && bytesDone !== undefined
      ? `${job.kind} · ${formatBytes(bytesDone)} of ${formatBytes(bytesTotal)}${count}`
      : `${job.kind} · ${formatBytes(bytesTotal)}${count}`;
  }
  if (unit === "bytes" && (total ?? done) > 0) return `${job.kind} · ${formatBytes(total ?? done)}`;
  if (total && total > 0) return `${job.kind} · ${total.toLocaleString()} ${unit}`;
  return job.kind;
}

/** A finished job's own one-line account of what it did, when its handler gives one (an export to a bucket: what was written, and what was already there). */
function resultSummary(job: Job): string | null {
  const summary = (job.resultRefs as { summary?: unknown } | undefined)?.summary;
  return typeof summary === "string" && summary ? summary : null;
}

function StatusMark({ state }: { state: JobState }) {
  if (state === "done") return <span className="text-xs text-hub-success">✓</span>;
  if (state === "cancelled") return <span className="text-xs text-muted-foreground">-</span>;
  if (state === "queued") return <Dot ring size={8} />;
  return <Dot tone={state === "failed" ? "danger" : "warn"} size={8} glow />;
}

export function JobCentre({
  projectId,
  onClose,
  onOpenDataset,
  onOpenAddData,
}: {
  projectId: string;
  onClose?: () => void;
  onOpenDataset?: (datasetId: string) => void;
  onOpenAddData?: () => void;
}) {
  const storedJobs = useJobStore(useShallow((s) => selectJobsForProject(s, projectId)));
  // A pipeline's steps are one row per RUN here (lib/jobs/pipelineRunRows.ts); its name comes from the project's pipelines.
  const [pipelineNamesLoaded, setPipelineNamesLoaded] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void listDefinitionsByProject(projectId)
      .then((definitions) => {
        rememberPipelineNames(definitions);
        if (!cancelled) setPipelineNamesLoaded((n) => n + 1);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-grouped when the names arrive
  const jobs = useMemo(() => groupPipelineRuns(storedJobs, pipelineNameOf), [storedJobs, pipelineNamesLoaded]);
  const removeJob = useJobStore((s) => s.removeJob);
  const updateJob = useJobStore((s) => s.updateJob);
  const [paused, setPaused] = useState(() => getRunnerStats().paused);
  const [showHistory, setShowHistory] = useState(false);
  const [expandedLogs, setExpandedLogs] = useState<Set<string>>(new Set());

  const sorted = useMemo(() => [...jobs].sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || b.updatedAt - a.updatedAt), [jobs]);
  const running = jobs.filter((j) => j.state === "running");
  const queued = jobs.filter((j) => j.state === "queued").sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt);
  const failed = jobs.filter((j) => j.state === "failed");
  const doneToday = jobs.filter((j) => j.state === "done" && isToday(j.updatedAt));
  const doneTodayBytes = doneToday.reduce((sum, j) => sum + bytesOf(j), 0);
  const stats = getRunnerStats();
  const inboundRate = running.reduce((sum, j) => sum + (j.progress.bytesPerSec ?? 0), 0);
  const notifyPrefs = useNotificationPrefs((s) => s.prefs);
  const maxQueuedPriority = Math.max(0, ...queued.map((j) => j.priority));

  const active = sorted.filter((j) => !isFinished(j));
  const finished = sorted.filter(isFinished);
  const visibleFinished = showHistory ? finished : finished.slice(0, RECENT_FINISHED_LIMIT);
  const hiddenFinished = finished.length - visibleFinished.length;

  const togglePause = () => {
    if (paused) resumeQueue();
    else pauseQueue();
    setPaused(!paused);
  };

  const clearFinished = () => {
    for (const job of storedJobs) if (job.state === "done" || job.state === "failed" || job.state === "cancelled") removeJob(job.id);
  };
  /** Dismissing a pipeline run's row dismisses the step jobs it stands for. */
  const dismiss = (job: Job) => {
    const run = runRowInput(job);
    if (run) for (const id of run.childJobIds) removeJob(id);
    else removeJob(job.id);
  };

  const toggleLogs = (id: string) =>
    setExpandedLogs((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const rail = [
    { value: running.length, label: "running", sub: running.length > 0 ? [...new Set(running.map((j) => j.kind))].join(" · ") : "nothing in flight", tone: "text-primary" },
    { value: queued.length, label: "queued", sub: paused ? "queue paused" : queued[0] ? `next: ${queued[0].title}` : "nothing waiting", tone: "text-foreground/70" },
    { value: failed.length, label: "failed", sub: failed.length > 0 ? "needs your input" : "all clear", tone: "text-hub-danger" },
    {
      value: doneToday.length,
      label: "done today",
      sub: doneTodayBytes > 0 ? `${formatBytes(doneTodayBytes)} processed` : `${doneToday.length} finished`,
      tone: "text-muted-foreground/60",
    },
  ];

  return (
    <HubScreen>
      <HubTopBar size="lg" crumbs={[{ label: "DataHub", onClick: onClose }, { label: "Jobs", strong: true }]} onClose={onClose}>
        <Spacer />
        <HubButton variant="text" className="text-muted-foreground hover:text-foreground" onClick={clearFinished}>
          Clear finished
        </HubButton>
        <HubButton variant="ghost" onClick={togglePause}>
          {paused ? "Resume queue" : "Pause queue"}
        </HubButton>
      </HubTopBar>

      <div className="flex min-h-0 flex-1 items-stretch">
        <aside className="flex w-[340px] shrink-0 flex-col overflow-y-auto border-r border-border/70 py-[34px] pl-10 pr-9">
          <div className="flex items-center gap-2.5">
            <span className="font-display text-[26px] font-bold tracking-[-0.01em]">Queue</span>
            <Dot tone={running.length > 0 ? "warn" : failed.length > 0 ? "danger" : "success"} size={8} glow />
          </div>
          <div className="mt-7 flex flex-col gap-[18px]">
            {rail.map((item) => (
              <div key={item.label} className="flex items-baseline gap-3.5">
                <span className={cn("w-11 font-display text-[34px] font-bold leading-none", item.tone)}>{item.value}</span>
                <span className="flex min-w-0 flex-col">
                  <span className="text-[13px] font-semibold">{item.label}</span>
                  <span className="truncate text-[11px] text-muted-foreground" title={item.sub}>
                    {item.sub}
                  </span>
                </span>
              </div>
            ))}
          </div>
          <div className="mb-5 mt-[26px] h-px bg-border" />
          <div className="font-mono text-[11px] leading-[1.9] text-muted-foreground">
            workers{" "}
            <span className="text-foreground/90">
              {stats.running} of {stats.maxConcurrent} busy
            </span>
            <br />
            queue <span className="text-foreground/90">{paused ? "paused" : "accepting work"}</span>
            {inboundRate > 0 && (
              <>
                <br />
                inbound <span className="text-foreground/90">{formatRate(inboundRate)}</span>
              </>
            )}
          </div>
          <div className="mt-auto flex flex-col gap-[9px] pt-8">
            <FieldLabel>notify on finish / fail</FieldLabel>
            <div className="flex flex-wrap gap-1">
              <Pill size="sm" active title="Import jobs raise in-app toasts while you work elsewhere">
                in-app
              </Pill>
              <Pill size="sm" active={notifyPrefs.desktop} title={notifyPrefs.desktop ? "Desktop alerts are on" : "Desktop alerts are off"}>
                desktop
              </Pill>
              <Pill size="sm" active={notifyPrefs.webhook.enabled && !!notifyPrefs.webhook.url} title={notifyPrefs.webhook.enabled ? notifyPrefs.webhook.url || "No URL set" : "Webhook is off"}>
                webhook
              </Pill>
            </div>
            <Popover>
              <PopoverTrigger asChild>
                <button type="button" className="self-start text-[11.5px] font-semibold text-primary hover:underline">
                  Notification settings…
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" side="right" className="w-[340px] p-4">
                <NotificationSettings idPrefix="jobs-notify" compact />
              </PopoverContent>
            </Popover>
            <span className="text-[11px] leading-[1.55] text-muted-foreground">
              Jobs keep running while you navigate. This queue also lives behind the jobs chip on the DataHub home.
            </span>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col overflow-y-auto pb-5 pl-10 pr-11 pt-[30px]">
          <div className={cn("grid items-center gap-3.5 border-b border-border pb-2.5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground/70", LEDGER_COLUMNS)}>
            <span />
            <span>job</span>
            <span>detail</span>
            <span>progress</span>
            <span>eta / took</span>
            <span className="text-right">actions</span>
          </div>

          {sorted.length === 0 ? (
            <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">No jobs yet, uploads, extraction, profiling and transforms show up here.</div>
          ) : (
            [...active, ...visibleFinished].map((job) => {
              const queuePosition = job.state === "queued" ? queued.findIndex((q) => q.id === job.id) : -1;
              const datasetId = datasetIdOf(job);
              const elapsed = job.updatedAt - job.createdAt;
              const pct = job.progress.pct;
              const logsOpen = expandedLogs.has(job.id) || (job.state === "failed" && !expandedLogs.has(`${job.id}:closed`) && job.id === failed[0]?.id);
              const rate = job.state === "running" ? job.progress.bytesPerSec : undefined;
              const detail =
                job.state === "failed"
                  ? `failed · ${job.attempts} attempt${job.attempts === 1 ? "" : "s"}`
                  : job.state === "queued" && job.pause === "paused"
                    ? "held after a reload · press Resume"
                  : job.state === "queued"
                    ? queuePosition > 0 || running.length > 0
                      ? `queued behind ${queuePosition + running.length} job${queuePosition + running.length === 1 ? "" : "s"}`
                      : "starting next"
                    : job.state === "running" && job.pause
                      ? job.pause === "paused"
                        ? "paused · nothing is running"
                        : "pausing · the running trial finishes first"
                    : job.state === "running"
                      ? [job.progress.stage ?? (job.progress.total ? `${job.progress.done.toLocaleString()} / ${job.progress.total.toLocaleString()} ${job.progress.unit}` : "working…"), rate ? formatRate(rate) : null]
                          .filter(Boolean)
                          .join(" · ")
                      : job.state === "cancelled"
                        ? `cancelled · ${formatRelativeTime(job.updatedAt)}`
                        : `done · ${resultSummary(job) ? `${resultSummary(job)} · ` : ""}${formatRelativeTime(job.updatedAt)}`;
              const eta =
                job.state === "running"
                  ? job.progress.etaSec !== undefined
                    ? `~${formatDuration(job.progress.etaSec * 1000)} left`
                    : pct && pct > 0 && pct < 100
                    ? `~${formatDuration((elapsed * (100 - pct)) / pct)} left`
                    : formatDuration(elapsed)
                  : job.state === "queued"
                    ? "-"
                    : formatDuration(elapsed);
              return (
                <div key={job.id} className={cn("border-b border-border/60 py-4 last:border-b-0", isFinished(job) && "opacity-55")}>
                  <div className={cn("grid items-center gap-3.5", LEDGER_COLUMNS)}>
                    <StatusMark state={job.state} />
                    <span className="flex min-w-0 flex-col gap-px">
                      <span className={cn("truncate text-[13.5px] font-semibold", job.state === "queued" && "text-foreground/85")} title={job.title}>
                        {isRunRow(job) ? "pipeline" : job.kind} · {job.title}
                      </span>
                      <span className="truncate font-mono text-[10.5px] text-muted-foreground">{subtitleOf(job)}</span>
                    </span>
                    <span className={cn("truncate font-mono text-[11px]", job.state === "failed" ? "text-hub-danger" : "text-muted-foreground")} title={detail}>
                      {detail}
                    </span>
                    <span className="flex items-center gap-2.5">
                      {job.state === "running" && pct !== undefined ? (
                        <>
                          <ProgressBar pct={pct} className="flex-1" />
                          <span className="w-9 text-right font-mono text-[11px] text-foreground/90">{Math.round(pct)}%</span>
                        </>
                      ) : job.state === "running" ? (
                        <span className="font-mono text-[11px] text-muted-foreground">working…</span>
                      ) : job.state === "queued" ? (
                        <span className="font-mono text-[11px] text-muted-foreground/70">{job.pause === "paused" ? "held" : "waiting…"}</span>
                      ) : job.state === "failed" ? (
                        <span className="font-mono text-[11px] text-muted-foreground/70">-</span>
                      ) : null}
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">{eta}</span>
                    <span className="flex items-center justify-end gap-2 text-xs font-semibold">
                      {isRunRow(job) && (job.state === "running" || job.state === "queued") && (
                        <button type="button" onClick={() => cancelRun(runRowInput(job)!.pipelineRunId)} className="text-muted-foreground hover:text-foreground">
                          Cancel run
                        </button>
                      )}
                      {!isRunRow(job) && job.state === "running" && job.pausable && (
                        <>
                          <button type="button" onClick={() => (job.pause ? resumeJob(job.id) : pauseJob(job.id))} className="text-primary hover:opacity-80">
                            {job.pause ? "Resume" : "Pause"}
                          </button>
                          <span className="text-muted-foreground/60">·</span>
                        </>
                      )}
                      {!isRunRow(job) && job.state === "running" && (
                        <button type="button" onClick={() => cancelJob(job.id)} className="text-muted-foreground hover:text-foreground">
                          Cancel
                        </button>
                      )}
                      {!isRunRow(job) && job.state === "queued" && (
                        <>
                          {job.pause === "paused" ? (
                            <button type="button" onClick={() => resumeHeldJob(job.id)} className="text-primary hover:opacity-80" aria-label={`Resume ${job.title}`}>
                              Resume
                            </button>
                          ) : (
                            <button type="button" onClick={() => updateJob(job.id, { priority: maxQueuedPriority + 1 })} className="text-primary hover:opacity-80">
                              Prioritise
                            </button>
                          )}
                          <span className="text-muted-foreground/60">·</span>
                          <button type="button" onClick={() => removeJob(job.id)} className="text-muted-foreground hover:text-foreground">
                            Remove
                          </button>
                        </>
                      )}
                      {job.state === "failed" && (
                        <>
                          {!isRunRow(job) && job.error?.reauth && (
                            <>
                              <DriveSignInAgain reauth={job.error.reauth} label="Sign in again & retry" onSignedIn={() => retryJob(job.id)} />
                              <span className="text-muted-foreground/60">·</span>
                            </>
                          )}
                          {!isRunRow(job) && job.error?.retryable !== false && (
                            <button type="button" onClick={() => retryJob(job.id)} className="text-primary hover:opacity-80">
                              Retry
                            </button>
                          )}
                          {!isRunRow(job) && <span className="text-muted-foreground/60">·</span>}
                          <button
                            type="button"
                            onClick={() => {
                              if (logsOpen) setExpandedLogs((prev) => new Set([...prev].filter((id) => id !== job.id)).add(`${job.id}:closed`));
                              else toggleLogs(job.id);
                            }}
                            className="text-muted-foreground hover:text-foreground"
                          >
                            Logs {logsOpen ? "▴" : "▾"}
                          </button>
                        </>
                      )}
                      {job.state === "done" &&
                        (datasetId && onOpenDataset ? (
                          <button type="button" onClick={() => onOpenDataset(datasetId)} className="text-muted-foreground hover:text-foreground">
                            {job.kind === "profile" ? "Open profile" : "Open dataset"}
                          </button>
                        ) : (
                          <button type="button" onClick={() => dismiss(job)} className="text-muted-foreground hover:text-foreground">
                            Dismiss
                          </button>
                        ))}
                      {job.state === "cancelled" && (
                        <button type="button" onClick={() => dismiss(job)} className="text-muted-foreground hover:text-foreground">
                          Dismiss
                        </button>
                      )}
                      {isRunRow(job) && job.state === "failed" && (
                        <>
                          <span className="text-muted-foreground/60">·</span>
                          <button type="button" onClick={() => dismiss(job)} className="text-muted-foreground hover:text-foreground">
                            Dismiss
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                  {job.state === "failed" && logsOpen && (
                    <div className="ml-10 mt-3 rounded-r-lg border-l-2 border-hub-danger/60 bg-background px-3.5 py-2.5 font-mono text-[11px] leading-[1.7]">
                      <span className="text-hub-danger">ERROR</span> <span className="text-muted-foreground">{job.error?.message ?? "The job failed."}</span>
                      {job.logs
                        .filter((entry) => entry.level !== "info")
                        .slice(-3)
                        .map((entry) => (
                          <div key={entry.timestamp + entry.message} className="text-muted-foreground/80">
                            <span className={entry.level === "error" ? "text-hub-danger" : "text-hub-warn"}>{entry.level}</span> {entry.message}
                          </div>
                        ))}
                      {(job.kind === "import" || job.kind === "extract") && onOpenAddData && !job.error?.reauth && (
                        <div>
                          <span className="text-muted-foreground/70">hint </span>
                          <span className="text-foreground/85">
                            {job.error?.retryable === false ? "this error won't go away on retry: " : ""}re-export as .zip / .tar.gz or upload the extracted folder:{" "}
                            <button type="button" onClick={onOpenAddData} className="text-primary hover:underline">
                              open Add data
                            </button>
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {finished.length > RECENT_FINISHED_LIMIT && (
            <button type="button" onClick={() => setShowHistory((v) => !v)} className="mt-auto self-start pt-3 font-mono text-[11px] text-muted-foreground/80 hover:text-foreground">
              {showHistory ? "hide older finished jobs" : `${hiddenFinished} older finished job${hiddenFinished === 1 ? "" : "s"} · view history`}
            </button>
          )}
        </div>
      </div>
    </HubScreen>
  );
}
