"use client";
// Compare models: every model that has been scored in this project, side by side. Opens with the two charts from the Power BI lab (M1: precision,
// recall and F1 of each model; M2: train against validation ROC-AUC, to spot overfitting), a table of every metric with the best value of each
// marked, and a plain-words verdict on overfitting. It reads the evaluation records the Evaluate step leaves in the project, so it needs no setup
// and is always current: score a model again and these numbers change.
import { useEffect, useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ChartArea } from "@/components/studio/dashboard/ChartArea";
import { DEFAULT_MARKS, type MarksConfig } from "@/components/studio/dashboard/types";
import { toast } from "sonner";
import { getAssetsByType, subscribeProject } from "@/lib/project-store";
import { requestOpenView } from "@/lib/studioNavigation";
import { COMPARE_MODELS_PAGE_ID, ensureCompareModelsPage } from "@/lib/ml/compareModelsPage";
import { currentDashboardDocument } from "@/lib/dashboard-store";
import { modelConfusionTable, modelCurvesTable, modelResultsTable } from "@/lib/ml/modelTables";
import { saveTableCopy } from "@/lib/ml/saveTableCopy";
import { RocCurveChart } from "./RocCurveChart";
import {
  OVERFITTING_GAP,
  allMetrics,
  buildModelTables,
  comparabilityNotes,
  modelsIn,
  precisionRecallF1,
  rocCurves,
  trainVersusValidation,
  trainVersusValidationChart,
  type SplitName,
} from "@/lib/ml/modelResults";

const PERCENT: MarksConfig["valueFormat"] = { kind: "percentage", decimalPlaces: 1, percentageStored: "fraction" };
const SCORE: MarksConfig["valueFormat"] = { kind: "number", decimalPlaces: 3 };

const chartMarks = (valueFormat: MarksConfig["valueFormat"], title: string): MarksConfig => ({
  ...DEFAULT_MARKS,
  showLabels: true,
  showLegend: true,
  title,
  valueFormat,
  // Every number on these charts is a share or a score between 0 and 1, so the axis ends at 1 instead of leaving room above it.
  yAxisMin: 0,
  yAxisMax: 1,
});

const SPLITS: { value: SplitName; label: string }[] = [
  { value: "validation", label: "validation rows" },
  { value: "test", label: "test rows" },
  { value: "train", label: "train rows" },
];

const fixed = (value: number | null | undefined, digits = 3): string => (value === null || value === undefined ? "–" : value.toFixed(digits));

/** The comparison itself: used in a dialog (Pipelines) and as a tab of Model Builder's dock. `active` is false while it is not on screen, so it
 *  does not read the project for nothing. */
export function CompareModelsView({ projectId, active = true, onOpenDashboard }: { projectId: string; active?: boolean; onOpenDashboard?: () => void }) {
  // Re-read whenever the project changes, so scoring a model while this is open updates it.
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!active) return;
    return subscribeProject(() => setVersion((v) => v + 1));
  }, [active]);

  const tables = useMemo(() => {
    void version;
    if (!active) return null;
    return buildModelTables(getAssetsByType("evaluationRun", projectId), getAssetsByType("modelArtifact", projectId));
  }, [active, projectId, version]);

  const [split, setSplit] = useState<SplitName>("validation");
  const [pageTick, setPageTick] = useState(0);
  const pageExists = useMemo(() => {
    void version;
    void pageTick;
    return active && !!currentDashboardDocument(projectId)?.pages.some((p) => p.id === COMPARE_MODELS_PAGE_ID);
  }, [active, projectId, version, pageTick]);

  const openPage = (reset: boolean) => {
    const result = ensureCompareModelsPage(projectId, { reset });
    if (result === "nothing-to-compare") return toast.error("Score a model first.");
    setPageTick((t) => t + 1);
    toast.success(result === "reset" ? "The Compare models page was built again." : result === "added" ? "Added the Compare models page to the dashboard." : "Opening the Compare models page.");
    requestOpenView({ view: "dashboard" });
    onOpenDashboard?.();
  };
  const saveCopy = async (which: "results" | "curves" | "confusion") => {
    if (!tables) return;
    const table = which === "results" ? modelResultsTable(tables) : which === "curves" ? modelCurvesTable(tables) : modelConfusionTable(tables);
    try {
      await saveTableCopy(projectId, table);
      toast.success(`Saved a copy of ${table.name} to Data Hub.`, { description: "The copy is an ordinary dataset: it does not change when more models are scored." });
    } catch (err) {
      toast.error(`Could not save a copy: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const results = useMemo(() => tables?.results ?? [], [tables]);
  const models = useMemo(() => modelsIn(results), [results]);

  const m1 = useMemo(() => precisionRecallF1(results, split, "macro"), [results, split]);
  const [rocClass, setRocClass] = useState<string | undefined>(undefined);
  const roc = useMemo(() => (tables ? rocCurves(tables, split, rocClass) : { classes: [], cls: null, series: [] }), [tables, split, rocClass]);
  const overfit = useMemo(() => trainVersusValidation(results, "ROC-AUC", "macro"), [results]);
  const m2 = useMemo(() => trainVersusValidationChart(overfit), [overfit]);
  const everything = useMemo(() => allMetrics(results, split, "macro"), [results, split]);
  const notes = useMemo(() => comparabilityNotes(results), [results]);

  return (
    <div className="space-y-4">
      {models.length === 0 ? (
          <p className="rounded-md border border-dashed p-4 text-xs text-muted-foreground">
            Nothing has been scored yet. Train a model in <strong>Model Builder</strong>: it is scored on its train, validation and test rows when the run finishes. Or add an <strong>Evaluate Model</strong> step to a pipeline. Each score appears here.
          </p>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => openPage(false)} className="h-7 rounded-md border border-input bg-background px-2.5 text-xs hover:bg-muted">
                {pageExists ? "Open the dashboard page" : "Add as a dashboard page"}
              </button>
              {pageExists && (
                <button type="button" onClick={() => openPage(true)} className="h-7 rounded-md border border-input bg-background px-2.5 text-xs text-muted-foreground hover:bg-muted" title="Build the page again from scratch. Changes you made to it are lost.">
                  Reset the page
                </button>
              )}
              <span className="ml-auto flex items-center gap-1.5 text-[11px] text-muted-foreground">
                Save a copy to Data Hub:
                {(["results", "curves", "confusion"] as const).map((which) => (
                  <button key={which} type="button" onClick={() => void saveCopy(which)} className="h-7 rounded-md border border-input bg-background px-2 text-xs hover:bg-muted">
                    {which}
                  </button>
                ))}
              </span>
            </div>
            {notes.map((note) => (
              <p key={note} className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs" role="note">
                {note}
              </p>
            ))}

            <section aria-label="Precision, recall and F1 by model">
              <div className="mb-1 flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold">Precision, recall and F1 by model</h3>
                <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  Scored on
                  <select className="h-7 rounded-md border border-input bg-background px-2 text-xs" value={split} onChange={(e) => setSplit(e.target.value as SplitName)} aria-label="Rows scored">
                    {SPLITS.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="h-64 rounded-md border">
                <ChartArea
                  data={m1.rows}
                  measureKeys={m1.measures}
                  chartType="clustered-column"
                  marks={chartMarks(PERCENT, "")}
                  hasConfig={m1.rows.length > 0}
                  emptyHint={`No model has a score on the ${SPLITS.find((s) => s.value === split)!.label} yet.`}
                  width={900}
                  height={256}
                  groupByField="name"
                />
              </div>
              <p className="mt-1 text-[10px] text-muted-foreground">Each class averaged equally (macro). Pick another part of the data above.</p>
            </section>

            <section aria-label="ROC curves">
              <div className="mb-1 flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold">ROC curves</h3>
                {roc.classes.length > 1 && (
                  <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    Class
                    <select className="h-7 rounded-md border border-input bg-background px-2 text-xs" value={roc.cls ?? ""} onChange={(e) => setRocClass(e.target.value)} aria-label="Class the curves are for">
                      {roc.classes.map((c) => (
                        <option key={c} value={c}>
                          {c} against the rest
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <div className="h-72 rounded-md border">
                <RocCurveChart series={roc.series} emptyHint={`No classification model has an ROC curve on the ${SPLITS.find((s) => s.value === split)!.label} yet. Models that predict a number have none.`} />
              </div>
              <p className="mt-1 text-[10px] text-muted-foreground">
                {roc.classes.length > 1 ? "More than two classes: one curve per class, that class against all the others." : "Two classes: the curve is for the positive class."} Scored on the {SPLITS.find((s) => s.value === split)!.label} picked above. The closer a curve hugs the top left, the better.
              </p>
            </section>

            <section aria-label="Train against validation ROC-AUC">
              <h3 className="mb-1 text-xs font-semibold">Train against validation ROC-AUC</h3>
              <div className="h-64 rounded-md border">
                <ChartArea
                  data={m2.rows}
                  measureKeys={m2.measures}
                  chartType="clustered-column"
                  marks={chartMarks(SCORE, "")}
                  hasConfig={m2.rows.length > 0}
                  emptyHint="Needs a model scored with ROC-AUC. Evaluate it on the train rows and on the validation rows."
                  width={900}
                  height={256}
                  groupByField="name"
                />
              </div>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-xs" aria-label="Overfitting check">
                  <thead>
                    <tr className="border-b text-left text-[10px] uppercase tracking-wide text-muted-foreground">
                      <th className="py-1 pr-3 font-medium">Model</th>
                      <th className="py-1 pr-3 text-right font-medium">Train</th>
                      <th className="py-1 pr-3 text-right font-medium">Validation</th>
                      <th className="py-1 pr-3 text-right font-medium">Gap</th>
                      <th className="py-1 font-medium">Verdict</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overfit.rows.map((row) => (
                      <tr key={row.model} className="border-b last:border-0">
                        <td className="py-1 pr-3">{row.model}</td>
                        <td className="py-1 pr-3 text-right tabular-nums">{fixed(row.train)}</td>
                        <td className="py-1 pr-3 text-right tabular-nums">{fixed(row.validation)}</td>
                        <td className="py-1 pr-3 text-right tabular-nums">{fixed(row.gap)}</td>
                        <td className={`py-1 ${row.likelyOverfitting ? "font-medium text-destructive" : "text-muted-foreground"}`}>
                          {row.gap === null ? "Needs both train and validation scores" : row.likelyOverfitting ? "Likely overfitting" : "Looks fine"}
                        </td>
                      </tr>
                    ))}
                    {overfit.rows.length === 0 && (
                      <tr>
                        <td colSpan={5} className="py-2 text-muted-foreground">
                          No ROC-AUC yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                <p className="mt-1 text-[10px] text-muted-foreground">
                  Overfitting means a model does much better on the rows it learned from than on rows it has not seen. A gap above {OVERFITTING_GAP.toFixed(2)} in ROC-AUC is marked.
                </p>
              </div>
            </section>

            <section aria-label="All metrics">
              <h3 className="mb-1 text-xs font-semibold">All metrics on the {SPLITS.find((s) => s.value === split)!.label}</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b text-left text-[10px] uppercase tracking-wide text-muted-foreground">
                      <th className="py-1 pr-3 font-medium">Model</th>
                      {everything.metrics.map((metric) => (
                        <th key={metric} className="py-1 pr-3 text-right font-medium">
                          {metric}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {everything.rows.map((row) => (
                      <tr key={row.model} className="border-b last:border-0">
                        <td className="py-1 pr-3">{row.model}</td>
                        {everything.metrics.map((metric) => (
                          <td key={metric} className={`py-1 pr-3 text-right tabular-nums ${row.best.has(metric) ? "font-semibold text-primary" : ""}`}>
                            {fixed(row.values[metric], 3)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-1 text-[10px] text-muted-foreground">The best value of each metric is highlighted. Precision, recall and F1 are averaged over the classes.</p>
              </div>
            </section>
          </div>
        )}
    </div>
  );
}

export function CompareModelsDialog({ open, onOpenChange, projectId }: { open: boolean; onOpenChange: (open: boolean) => void; projectId: string }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Compare models</DialogTitle>
          <DialogDescription>
            Every model scored in this project, from the latest Evaluate Model result of each. Score a model on the train and validation rows to see how far it overfits.
          </DialogDescription>
        </DialogHeader>
        <CompareModelsView projectId={projectId} active={open} onOpenDashboard={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
