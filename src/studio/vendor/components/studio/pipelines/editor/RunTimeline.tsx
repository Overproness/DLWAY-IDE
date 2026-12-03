"use client";
import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Download } from "lucide-react";
import { downloadBlob } from "@/lib/download";
import { describeRunEvent, getRunEvents } from "@/lib/pipelines/runs/events";
import type { PipelineRun, RunEvent } from "@/lib/pipelines/types";

/** Events shown before "show all"; a run records a handful per step, so this is rarely reached. */
const SHOWN = 200;

/** Seconds since the run started, as "+12.3 s" — what happened, in order, without a clock to read. */
function elapsed(from: number, at: number): string {
  const s = Math.max(0, (at - from) / 1000);
  return s < 60 ? `+${s.toFixed(1)} s` : `+${Math.floor(s / 60)} m ${Math.round(s % 60)} s`;
}

/** What the coordinator did during one run, in order: admitted, each step started / retried / settled, cancel asked,
 *  run ended. Collapsed by default — the step rows above are the summary; this is for "what happened, and when". */
export function RunTimeline({ run, live, names }: { run: PipelineRun; live: boolean; names: Map<string, string> }) {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<RunEvent[] | null>(null);
  const [all, setAll] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const load = () =>
      getRunEvents(run.id)
        .then((rows) => {
          if (!cancelled) setEvents(rows);
        })
        .catch(() => {
          if (!cancelled) setEvents([]);
        });
    void load();
    if (!live) {
      return () => {
        cancelled = true;
      };
    }
    const timer = setInterval(() => void load(), 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [open, run.id, run.status, live]);

  const shown = events && !all ? events.slice(0, SHOWN) : (events ?? []);
  const download = () => {
    const nameOf = (nodeId: string) => names.get(nodeId) ?? nodeId;
    const body = { run: { id: run.id, pipelineId: run.definitionId, status: run.status, startedAt: new Date(run.createdAt).toISOString(), failureSummary: run.failureSummary }, events: (events ?? []).map((e) => ({ ...e, at: new Date(e.timestamp).toISOString(), text: describeRunEvent(e, nameOf) })) };
    downloadBlob(new Blob([JSON.stringify(body, null, 2)], { type: "application/json" }), `pipeline-run-${run.id}-timeline.json`);
  };

  return (
    <div className="border-t border-border/60 pt-1.5" data-testid="run-timeline">
      <button type="button" className="flex w-full items-center gap-1 text-left text-[10px] font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        Timeline
      </button>
      {open && events === null && <p className="mt-1 text-[10px] text-muted-foreground">Loading…</p>}
      {open && events && events.length === 0 && <p className="mt-1 text-[10px] leading-snug text-muted-foreground">No timeline was recorded for this run (it ran before timelines existed, or its events could not be saved).</p>}
      {open && events && events.length > 0 && (
        <div className="mt-1 space-y-1">
          <ol className="space-y-0.5 text-[10px] leading-snug" aria-label="Run timeline">
            {shown.map((event) => {
              const bad = event.type === "node.failed" || event.type === "node.interrupted" || event.type === "node.blocked" || (event.type === "run.ended" && event.payload.status === "failed");
              return (
                <li key={event.sequence} className="flex gap-1.5">
                  <span className="w-14 shrink-0 text-right font-mono text-muted-foreground">{elapsed(run.createdAt, event.timestamp)}</span>
                  <span className={bad ? "text-hub-danger" : event.type === "node.retry_wait" || event.type === "run.cancel_requested" ? "text-hub-warn" : "text-foreground/90"}>{describeRunEvent(event, (id) => names.get(id) ?? id)}</span>
                </li>
              );
            })}
          </ol>
          {!all && events.length > SHOWN && (
            <button type="button" className="text-[10px] text-primary underline-offset-2 hover:underline" onClick={() => setAll(true)}>
              Show all {events.length.toLocaleString()} events
            </button>
          )}
          <button type="button" className="flex items-center gap-1 text-[10px] text-primary underline-offset-2 hover:underline" onClick={download}>
            <Download className="h-3 w-3" /> Download the timeline
          </button>
        </div>
      )}
    </div>
  );
}
