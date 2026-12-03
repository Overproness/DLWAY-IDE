"use client";
// Error analysis opened where there is no open dataset: from a pipeline run's evaluation step, a line of the Experiments table, and a Research run. Each reads the rows its evaluation
// scored (the recorded dataset version, or the data frozen with a Research run's generation) and shows the same panels as the Model Builder's Errors tab.

import { readErrorsPolicy } from "@/lib/ml/errors/sensitive";
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { analyseResearchRun, datasetOfEvaluation, researchPredictions, type ErrorsDataset } from "@/lib/ml/errors/sources";
import type { EvaluationErrors } from "@/lib/ml/errors/job";
import { listGenerations, listRuns, listSpecs } from "@/lib/research/repository";
import type { ResearchRun, ResearchSpec } from "@/lib/research/types";
import { Callout, ProgressBar } from "../../datahub/ui/hub";
import { ErrorsPanels, ErrorsView, type ErrorsComparison } from "./ErrorsView";

const CONTENT = "flex max-h-[88vh] max-w-[min(1100px,95vw)] flex-col gap-3 overflow-hidden sm:max-w-[min(1100px,95vw)]";

function Shell({ title, description, onClose, children }: { title: string; description: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={CONTENT}>
        <DialogHeader>
          <DialogTitle className="text-[14px]">{title}</DialogTitle>
          <DialogDescription className="text-[11.5px]">{description}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

const Waiting = ({ label }: { label: string }) => (
  <div className="space-y-1" aria-live="polite">
    <ProgressBar pct={20} />
    <p className="text-xs text-muted-foreground">{label}</p>
  </div>
);

/** An evaluation's errors, with the rows of the dataset version it was made on. */
export function EvaluationErrorsDialog({ projectId, evaluationId, compareWith, onClose }: { projectId: string; evaluationId: string; compareWith?: string; onClose: () => void }) {
  const [source, setSource] = useState<{ id: string; dataset: ErrorsDataset | null; note: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    datasetOfEvaluation(projectId, evaluationId).then(
      (found) => live && setSource({ id: evaluationId, ...found }),
      (error) => live && setSource({ id: evaluationId, dataset: null, note: error instanceof Error ? error.message : "The rows could not be read." }),
    );
    return () => {
      live = false;
    };
  }, [projectId, evaluationId]);
  const ready = source?.id === evaluationId ? source : null;
  return (
    <Shell title="Where the model fails" description="The rows this evaluation scored: the mistakes, the groups it does worse in, and the rows behind every count." onClose={onClose}>
      {!ready ? (
        <Waiting label="Reading the rows the model was evaluated on…" />
      ) : (
        <div className="space-y-3">
          {ready.note && <Callout tone="warn">{ready.note}</Callout>}
          <ErrorsView projectId={projectId} dataset={ready.dataset} initialEvaluationId={evaluationId} compareWith={compareWith} />
        </div>
      )}
    </Shell>
  );
}

interface ResearchLoaded {
  errors: EvaluationErrors;
  dataset: ErrorsDataset | null;
  comparisons: ErrorsComparison[];
}

/** A Research run's errors, worked out from its own frozen record; other runs of the same data and evaluation split can be set beside it. */
export function ResearchErrorsDialog({ run, compareWith, onClose }: { run: ResearchRun; compareWith?: string; onClose: () => void }) {
  const [state, setState] = useState<{ id: string; loaded: ResearchLoaded | null; problem: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    const load = async () => {
      if (run.mode === "smoke") return { loaded: null, problem: "A smoke check runs on synthetic data, so there is nothing to learn from its mistakes. Run the experiment in full." };
      const [generations, specs, runs, policy] = await Promise.all([listGenerations(run.projectId), listSpecs(run.projectId) as Promise<ResearchSpec[]>, listRuns(run.projectId), readErrorsPolicy(run.projectId)]);
      const titleOf = (item: ResearchRun) => `${specs.find((spec) => spec.hash === item.specHash)?.experiments.find((e) => e.id === item.experimentId)?.title ?? item.experimentId} (${item.id.slice(-6)})`;
      // Let the dialog paint before the analysis, which takes a moment on many rows.
      await new Promise((resolve) => setTimeout(resolve, 30));
      const analysed = analyseResearchRun(run, generations.find((g) => g.id === run.generationId), titleOf(run), policy.sensitiveInSlices);
      if (!analysed) return { loaded: null, problem: "This run has no held-out predictions to analyse." };
      // Same data, same task: the rows are the same rows. The pairing itself checks their true labels.
      const comparisons: ErrorsComparison[] = runs
        .filter((other) => other.id !== run.id && other.dataHash === run.dataHash && other.classes.length > 0 && run.classes.length > 0 && other.config.evaluationSplit === run.config.evaluationSplit)
        .flatMap((other) => (researchPredictions(other) ? [{ id: other.id, name: titleOf(other), load: async () => researchPredictions(other) }] : []));
      return { loaded: { ...analysed, comparisons }, problem: null };
    };
    load().then(
      (out) => live && setState({ id: run.id, ...out }),
      (error) => live && setState({ id: run.id, loaded: null, problem: error instanceof Error ? error.message : "The analysis failed." }),
    );
    return () => {
      live = false;
    };
  }, [run]);
  const ready = state?.id === run.id ? state : null;
  return (
    <Shell title="Where the model fails" description="This run's held-out predictions: the mistakes, the groups it does worse in, and the rows behind every count." onClose={onClose}>
      {!ready ? (
        <Waiting label="Looking for where the model fails…" />
      ) : ready.loaded ? (
        <div className="space-y-3">
          {compareWith && !ready.loaded.comparisons.some((c) => c.id === compareWith) && <Callout tone="warn">These two runs did not score the same rows of the same data, so they cannot be compared row by row.</Callout>}
          <ErrorsPanels projectId={run.projectId} result={ready.loaded.errors} dataset={ready.loaded.dataset} comparisons={ready.loaded.comparisons} compareWith={ready.loaded.comparisons.some((c) => c.id === compareWith) ? compareWith : undefined} />
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{ready.problem}</p>
      )}
    </Shell>
  );
}
