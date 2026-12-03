"use client";
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { loadRunSummaries, type RunSummary } from "@/lib/pipelines/runs/compare";
import type { PipelineRun } from "@/lib/pipelines/types";
import { ComparisonTable } from "./ComparisonTable";

const MAX_RUNS = 20;
const ACTIVE = new Set(["queued", "validating", "running", "cancelling"]);

/** The recent finished runs of a pipeline side by side. */
export function CompareRunsDialog({ open, onOpenChange, projectId, runs }: { open: boolean; onOpenChange: (open: boolean) => void; projectId: string; runs: PipelineRun[] }) {
  const [summaries, setSummaries] = useState<RunSummary[] | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const recent = [...runs].filter((r) => !ACTIVE.has(r.status)).sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_RUNS);
    void loadRunSummaries(projectId, recent).then((rows) => {
      if (!cancelled) setSummaries(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [open, projectId, runs]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>Compare runs</DialogTitle>
          <DialogDescription>
            The {MAX_RUNS} most recent finished runs, oldest first: the parameter values each was given and the numbers it produced. The best value of each metric is highlighted.
          </DialogDescription>
        </DialogHeader>
        {summaries === null ? <p className="text-xs text-muted-foreground">Reading runs…</p> : <ComparisonTable summaries={summaries} />}
      </DialogContent>
    </Dialog>
  );
}
