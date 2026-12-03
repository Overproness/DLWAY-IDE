"use client";

// Stage 5 — Results. Runs on the left, the chosen run on the right: what it measured, how it
// learned, its confusion counts, which paper figures it could fill, and the frozen configuration
// and hashes that identify it. Below, the paper's figure intents, which decide what future runs
// publish to the Dashboard.
//
// Measured values and the paper's reported values are never placed on one scale here: whether the
// two protocols are comparable has not been established, and the screen says so.

import { useState } from "react";
import { BarChart3, Download, FlaskConical, PencilLine, Quote, RefreshCw, RotateCcw, Undo2 } from "lucide-react";
import { figureMeasurements } from "@/lib/research/figures/measurements";
import type { FigureSpec, ResearchRun } from "@/lib/research/types";
import { cn } from "@/lib/utils";
import { Callout, Dot, Hint, HubButton, SectionLabel, Segmented, Tag, type HubTone } from "../datahub/ui/hub";
import { formatBytes, formatDuration, formatRelativeTime, plural } from "../datahub/ui/format";
import { ConfusionMatrix, LearningCurve } from "./charts";
import { FigureEditor } from "./FigureEditor";
import { RunVerification } from "./RunVerification";
import { ResearchErrorsDialog } from "../ml/errors/ErrorsDialogs";
import { PaperComparisonPanel } from "./PaperComparisonPanel";
import { DeployRunButton } from "./DeployRunButton";
import { BaselinesPanel } from "./BaselinesPanel";
import { VerdictTag } from "../builder/capsuleViews";
import { Card, Caution, CopyButton, Disclosure, EmptyState, Facts, MonoChip, PageColumn, SectionHeader, Switch } from "./kit";
import { figureKindLabel, formatDateTime, formatMetricValue, runStatusMeta, shortId } from "./labels";
import type { ResearchController } from "./useResearch";

const MATRIX_LIMIT = 12;

const FIGURE_STATUS: Record<string, { label: string; tone: HubTone }> = {
  ready: { label: "ready", tone: "success" },
  pending: { label: "pending", tone: "neutral" },
  unsupported: { label: "unsupported", tone: "neutral" },
  incomparable: { label: "incomparable", tone: "warn" },
};

/** What the out-of-memory guard did in a run, one line each: where it ran out and what the run continued at. */
export function memoryLines(recoveries: ResearchRun["recoveries"]): { text: string; changesNumbers: boolean }[] {
  const lines: { text: string; changesNumbers: boolean }[] = [];
  let ran: { step?: unknown; phase?: unknown } | null = null;
  for (const entry of recoveries ?? []) {
    if (entry.kind === "oom") {
      ran = entry as { step?: unknown; phase?: unknown };
      continue;
    }
    const to = entry.to as { microBatch?: number; accumulation?: number } | undefined;
    const changes = entry.changesNumbers === true;
    const where = ran && ran.step === entry.step ? `ran out of memory in the ${String(ran.phase ?? "forward")} pass` : "ran out of memory";
    lines.push({
      text: `Step ${String(entry.step)} · ${where}${to?.microBatch ? ` · continued at ${to.microBatch} × ${to.accumulation ?? 1}` : ""} · ${changes ? "the numbers change" : entry.action === "restart" ? "restarted from the last checkpoint" : "same effective batch"}`,
      changesNumbers: changes,
    });
    ran = null;
  }
  return lines;
}

function runtimeLabel(run: ResearchRun): string {
  if (run.runtime === "native-pytorch") return "Native PyTorch";
  if (run.runtime === "native-sklearn") return "Native scikit-learn";
  return run.runtime;
}

export function ResultsStage({ r }: { r: ResearchController }) {
  const selected = r.runs.find((run) => run.id === r.runFocus) ?? r.runs[0];
  return (
    <PageColumn className="space-y-8">
      <PaperComparisonPanel r={r} />
      <BaselinesPanel r={r} />
      <div>
        <SectionHeader
          level={2}
          title="Measured results"
          description="What each run of the generated project actually measured. Completed runs are frozen: a changed configuration needs a new run, never an edit to an old one."
          right={
            <HubButton variant="solid" onClick={r.openDashboard}>
              <BarChart3 aria-hidden className="h-3 w-3" />
              Open Dashboard
            </HubButton>
          }
        />
        {!selected ? (
          <EmptyState icon={<FlaskConical className="h-5 w-5" />} title="No runs yet" className="mt-4" actions={<HubButton onClick={() => r.setStage("Generate & run")}>Go to Generate &amp; run</HubButton>}>
            Run or import an evaluated experiment to populate its figure intents.
          </EmptyState>
        ) : (
          <div className="mt-4 grid items-start gap-5 @5xl:grid-cols-[280px_minmax(0,1fr)]">
            <RunList r={r} selectedId={selected.id} />
            <RunDetail key={selected.id} r={r} run={selected} />
          </div>
        )}
      </div>

      <FigureIntents r={r} />
    </PageColumn>
  );
}

// ─── Runs ───────────────────────────────────────────────────────────────────

function RunList({ r, selectedId }: { r: ResearchController; selectedId: string }) {
  return (
    <nav aria-label="Runs" className="max-h-[264px] overflow-y-auto pr-1 @5xl:sticky @5xl:top-6 @5xl:max-h-[72vh]">
      <SectionLabel right={r.runs.length}>Runs</SectionLabel>
      <ul className="mt-2 space-y-1.5">
        {r.runs.map((run) => {
          const status = runStatusMeta(run.status);
          const active = run.id === selectedId;
          const headline = run.metrics[0];
          return (
            <li key={run.id}>
              <button
                type="button"
                aria-pressed={active}
                aria-label={`Run ${shortId(run.id)}, ${run.mode}, ${status.label}`}
                onClick={() => r.setRunFocus(run.id)}
                className={cn(
                  "w-full rounded-[10px] border px-3 py-2.5 text-left transition-colors",
                  active ? "border-primary/50 bg-primary/[0.07]" : "border-border bg-card/70 hover:border-primary/30",
                )}
              >
                <span className="flex items-center gap-2">
                  <Dot tone={status.tone} />
                  <span className="font-mono text-[12px] font-semibold text-foreground">{shortId(run.id)}</span>
                  <Tag tone={run.mode === "full" ? "accent" : "neutral"}>{run.mode}</Tag>
                  {run.environment.verifyOf && <Tag tone="neutral">repeat</Tag>}
                  <span className="ml-auto text-[11px] text-muted-foreground">{formatRelativeTime(run.startedAt)}</span>
                </span>
                <span className="mt-1 block truncate text-[11.5px] text-muted-foreground">
                  {status.label} · {runtimeLabel(run)}
                </span>
                {headline && (
                  <span className="mt-1 block truncate font-mono text-[11.5px] text-foreground/85">
                    {headline.metric.name} {formatMetricValue(headline.value)}
                  </span>
                )}
                {r.verifications[run.id]?.length ? (
                  <span className="mt-1 block">
                    <VerdictTag record={r.verifications[run.id].at(-1)!} />
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function RunDetail({ r, run }: { r: ResearchController; run: ResearchRun }) {
  const spec = r.spec!;
  const status = runStatusMeta(run.status);
  const experiment = spec.experiments.find((item) => item.id === run.experimentId);
  const native = run.runtime.startsWith("native-");
  const remoteReady = r.remoteStatus === "ready";
  const metricNames = [...new Set(run.history.map((row) => row.metric))];
  const [curveMetric, setCurveMetric] = useState<string>(metricNames.includes("loss") ? "loss" : (metricNames[0] ?? ""));
  const publication = r.publications[run.id];
  const figureJob = r.jobs["research-figures-" + run.id];
  const included = spec.figures.filter((figure) => figure.included);
  const [errorsOpen, setErrorsOpen] = useState(false);

  return (
    <article aria-label={`Run ${run.id}`} className="min-w-0 space-y-4">
      <Card className="p-5">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
          <h3 className="min-w-0 break-all font-mono text-[13.5px] font-semibold text-foreground">{run.id}</h3>
          <Tag tone={run.mode === "full" ? "accent" : "neutral"} filled>
            {run.mode === "full" ? "full run" : "smoke check"}
          </Tag>
          <Tag tone={status.tone} filled>
            {status.label}
          </Tag>
          {run.environment.imported === "true" && <Tag tone="neutral">imported</Tag>}
          {run.recoveries?.some((entry) => entry.changesNumbers === true) ? (
            <Tag tone="warn">precision changed during the run</Tag>
          ) : run.recoveries?.some((entry) => entry.kind === "recovery") ? (
            <Tag tone="accent">recovered from out-of-memory, same effective batch</Tag>
          ) : null}
          {run.environment.segmentState === "paused" && run.status === "running" && <Tag tone="warn">paused between segments</Tag>}
        </div>

        <Facts
          className="mt-3.5 @2xl:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]"
          items={[
            { label: "Runtime", value: runtimeLabel(run) },
            { label: "Started", value: formatDateTime(run.startedAt) },
            { label: "Experiment", value: experiment?.title || run.experimentId },
            { label: "Duration", value: run.finishedAt ? formatDuration(run.finishedAt - run.startedAt) : "-" },
            { label: "Evaluated rows", value: run.predictions.length ? run.predictions.length.toLocaleString() : "-" },
            { label: "Epochs recorded", value: run.history.length ? new Set(run.history.map((row) => row.epoch)).size : "-" },
          ]}
        />

        {run.diagnostic && (
          <div role="alert" className="mt-3.5">
            <Callout tone={run.status === "failed" ? "danger" : "warn"}>
              <span className="whitespace-pre-line break-words">{run.diagnostic}</span>
            </Callout>
          </div>
        )}
        {run.mode === "smoke" && run.status === "completed" && (
          <Hint className="mt-3.5">A smoke check runs on synthetic data. It shows the project trains, evaluates and reloads. It is not a result about the paper.</Hint>
        )}

        {run.metrics.length > 0 && (
          <div className="mt-4">
            <SectionLabel>Measured on the {run.metrics[0].metric.split} split</SectionLabel>
            <dl className="mt-2 grid gap-2 @2xl:grid-cols-2 @7xl:grid-cols-4">
              {run.metrics.map((measurement) => (
                <div key={`${measurement.metric.name}-${measurement.metric.split}-${measurement.metric.averaging}`} className="rounded-[10px] border border-border bg-background px-3.5 py-2.5">
                  <dt className="truncate text-[12px] text-muted-foreground" title={measurement.metric.definition || undefined}>
                    {measurement.metric.name}
                  </dt>
                  <dd className="mt-0.5 text-[21px] font-semibold leading-tight tracking-tight text-foreground">{formatMetricValue(measurement.value)}</dd>
                  <dd className="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground">
                    {measurement.metric.unit} · {measurement.metric.split} · {measurement.metric.averaging}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-3.5">
          <HubButton onClick={() => r.exportRun(run)}>
            <Download aria-hidden className="h-3 w-3" />
            Export run
          </HubButton>
          {run.status === "completed" && run.mode === "full" && run.predictions.length > 0 && (
            <HubButton onClick={() => setErrorsOpen(true)} title="Which held-out rows the model gets wrong, and where">
              Where it fails
            </HubButton>
          )}
          <DeployRunButton r={r} run={run} />
          {run.runtime === "native-pytorch" && run.status === "running" && r.generation && (
            <HubButton variant="solid" disabled={r.busy || !remoteReady} title={remoteReady ? undefined : "Connect the Python runtime first"} onClick={() => void r.resumeNative(run)}>
              Resume next segment
            </HubButton>
          )}
          {native && run.status === "execution_unknown" && r.generation && (
            <HubButton variant="solid" disabled={r.busy || !remoteReady} title={remoteReady ? "Checks the existing remote artifacts; starts no training" : "Connect the Python runtime first"} onClick={() => void r.reconcileNative(run)}>
              Reconcile remote run
            </HubButton>
          )}
          <HubButton disabled={r.busy || run.status !== "completed"} title="Publish this run's figures again; existing widgets keep their edits" onClick={() => void r.reconcileFigures(run)}>
            <RefreshCw aria-hidden className="h-3 w-3" />
            Reconcile figures
          </HubButton>
          <HubButton disabled={r.busy || run.status !== "completed"} title="Bring back generated figures that were deleted in Dashboard" onClick={() => void r.restoreFigures(run)}>
            <RotateCcw aria-hidden className="h-3 w-3" />
            Restore deleted figures
          </HubButton>
        </div>
      </Card>

      {errorsOpen && <ResearchErrorsDialog run={run} onClose={() => setErrorsOpen(false)} />}

      {metricNames.length > 0 && (
        <Card className="p-5">
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <h4 className="font-display text-[14.5px] font-semibold tracking-tight text-foreground">Training history</h4>
            <span className="flex-1" />
            {metricNames.length > 1 && <Segmented size="sm" value={curveMetric} onChange={setCurveMetric} options={metricNames.map((name) => ({ value: name, label: name }))} />}
          </div>
          <LearningCurve rows={run.history} metric={curveMetric} />
        </Card>
      )}

      {memoryLines(run.recoveries).length > 0 && (
        <Card className="p-5">
          <h4 className="font-display text-[14.5px] font-semibold tracking-tight text-foreground">GPU memory</h4>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            The run ran out of GPU memory and went on.
            {run.finalTraining ? ` It finished with ${run.finalTraining.microBatch} rows at a time, ${run.finalTraining.accumulation} times per step${run.finalTraining.checkpointing ? ", with activation checkpointing" : ""}${run.finalTraining.precision !== "fp32" ? `, in ${run.finalTraining.precision}` : ""}.` : ""}
          </p>
          <ul aria-label="Out-of-memory recoveries" className="mt-2.5 space-y-1">
            {memoryLines(run.recoveries).map((line, index) => (
              <li key={index} className="flex items-start gap-2 text-[12.5px] leading-snug text-foreground/85">
                <span aria-hidden className={`mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full ${line.changesNumbers ? "bg-hub-danger" : "bg-hub-warn"}`} />
                {line.text}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {run.classes.length > 1 && run.confusion.length === run.classes.length && (
        <Card className="p-5">
          <h4 className="font-display text-[14.5px] font-semibold tracking-tight text-foreground">Confusion counts</h4>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            Every evaluated row, over the complete declared class order ({plural(run.classes.length, "class", "classes")}).
          </p>
          {run.classes.length <= MATRIX_LIMIT ? (
            <ConfusionMatrix classes={run.classes} matrix={run.confusion} className="mt-3" />
          ) : (
            <p className="mt-3 text-[12.5px] text-muted-foreground">The matrix is too large to preview here. Open its figure in Dashboard.</p>
          )}
        </Card>
      )}

      <Card className="p-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h4 className="font-display text-[14.5px] font-semibold tracking-tight text-foreground">Paper figures from this run</h4>
          <span className="font-mono text-[11px] text-muted-foreground">
            {publication?.status === "completed" ? "published to Dashboard" : publication?.status === "pending" ? "publication in progress" : "not published"}
          </span>
        </div>
        {figureJob?.state === "failed" && (
          <div role="alert" className="mt-3">
            <Callout
              tone="danger"
              actions={
                <HubButton size="sm" onClick={() => r.retryFigureJob(run)}>
                  Retry publication
                </HubButton>
              }
            >
              Figure publication failed: {figureJob.error?.message ?? "see the Job Centre"}
            </Callout>
          </div>
        )}
        {included.length === 0 ? (
          <p className="mt-2 text-[12.5px] text-muted-foreground">No figure intent is included for this specification.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border rounded-[10px] border border-border">
            {included.map((figure) => {
              const data = figureMeasurements(figure, run);
              const meta = FIGURE_STATUS[data.status];
              return (
                <li key={figure.id} className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 px-3.5 py-2">
                  <span className="text-[12.5px] font-medium text-foreground">
                    {figure.label} {figure.title}
                  </span>
                  <Tag tone={meta.tone} filled={data.status === "ready"}>
                    {meta.label}
                  </Tag>
                  {data.status !== "ready" && <span className="min-w-0 text-[12px] text-muted-foreground">{data.reason}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <RunVerification r={r} run={run} />

      <Card className="space-y-3 p-5">
        <Disclosure summary="Validation and frozen configuration">
          <div className="space-y-3.5">
            {run.integrity && (
              <p className={cn("text-[12.5px] leading-snug", run.integrity.blocking.length ? "text-hub-danger" : "text-muted-foreground")}>
                Data integrity: {run.integrity.score} of 100 on {run.integrity.rows.toLocaleString()} rows.{" "}
                {run.integrity.blocking.length ? `${run.integrity.blocking.join("; ")}. The numbers of this run are likely too good.` : run.integrity.warnings.length ? run.integrity.warnings.join("; ") : "Nothing found."}
                {run.integrity.split === "none" ? " The data has no split column, so the checks between training and test did not run." : ""}
              </p>
            )}
            {run.checks.length > 0 && (
              <ul className="space-y-1">
                {run.checks.map((check) => (
                  <li key={check.name} className="flex items-baseline gap-2 text-[12.5px]">
                    <span aria-hidden className={check.passed ? "text-hub-success" : "text-hub-danger"}>
                      {check.passed ? "✓" : "✕"}
                    </span>
                    <span className="sr-only">{check.passed ? "Passed:" : "Failed:"}</span>
                    <span className="font-medium text-foreground">{check.name}</span>
                    <span className="min-w-0 text-muted-foreground">{check.detail}</span>
                  </li>
                ))}
              </ul>
            )}
            <div>
              <SectionLabel className="mb-1.5">Configuration this run consumed</SectionLabel>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-[9px] border border-border bg-foreground/[0.03] p-3 font-mono text-[11.5px] leading-relaxed text-foreground/90">
                {JSON.stringify(run.config, null, 2)}
              </pre>
            </div>
            <div>
              <SectionLabel className="mb-1.5">Identity</SectionLabel>
              <ul className="space-y-1">
                {(
                  [
                    ["spec", run.specHash],
                    ["config", run.configHash],
                    ["code", run.codeHash],
                    ["data", run.dataHash],
                  ] as const
                ).map(([name, hash]) => (
                  <li key={name} className="flex items-center gap-2">
                    <span className="w-12 shrink-0 font-mono text-[10.5px] uppercase tracking-[0.08em] text-muted-foreground">{name}</span>
                    <span className="min-w-0 flex-1 break-all font-mono text-[11px] text-foreground/85">{hash}</span>
                    <CopyButton text={hash} label={`Copy ${name} hash`} />
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Disclosure>
        {run.artifacts.length > 0 && (
          <Disclosure summary={`Artifacts (${run.artifacts.length})`}>
            <ul className="divide-y divide-border rounded-[9px] border border-border">
              {run.artifacts.map((artifact) => (
                <li key={artifact.path} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5">
                  <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-foreground/90" title={artifact.path}>
                    {artifact.path}
                  </span>
                  <MonoChip>{artifact.kind}</MonoChip>
                  <span className="font-mono text-[10.5px] text-muted-foreground">
                    {formatBytes(artifact.size)} · {artifact.blobHash ? "stored" : artifact.location}
                  </span>
                </li>
              ))}
            </ul>
          </Disclosure>
        )}
      </Card>
    </article>
  );
}

// ─── Figure intents ─────────────────────────────────────────────────────────

function FigureIntents({ r }: { r: ResearchController }) {
  const spec = r.spec!;
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <section aria-label="Paper figure intents">
      <SectionHeader
        title="Paper figure intents"
        count={spec.figures.length ? `${spec.figures.filter((figure) => figure.included).length} of ${spec.figures.length} included` : undefined}
        description="What each figure in the paper shows, read from its caption. A completed run fills the intents it has measurements for. Excluding a figure affects future publication; existing run pages keep their recorded history."
      />
      {spec.figures.length === 0 ? (
        <p className="mt-3 rounded-[12px] border border-dashed border-border px-6 py-7 text-center text-[12.5px] text-muted-foreground">No figure intent was found in the sources.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {spec.figures.map((figure) => (
            <FigureIntent
              key={figure.id}
              r={r}
              figure={figure}
              editing={editing === figure.id}
              onEdit={() => setEditing(editing === figure.id ? null : figure.id)}
              onSaved={() => setEditing(null)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function FigureIntent({ r, figure, editing, onEdit, onSaved }: { r: ResearchController; figure: FigureSpec; editing: boolean; onEdit: () => void; onSaved: () => void }) {
  const spec = r.spec!;
  return (
    <li className={cn("rounded-[12px] border border-border bg-card/70 px-4 py-3.5", !figure.included && "opacity-70")}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3.5 gap-y-2 @3xl:grid-cols-[auto_minmax(0,1fr)_auto]">
        <span className="pt-0.5">
          <Switch checked={figure.included} disabled={r.busy} label={`Include ${figure.title}`} title={figure.included ? "Published for future runs" : "Left out of future publication"} onChange={(included) => void r.setFigureIncluded(figure, included)} />
        </span>
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <strong className="text-[13.5px] font-semibold text-foreground">
              {figure.label} {figure.title}
            </strong>
            <Tag tone="accent">{figureKindLabel(figure.kind)}</Tag>
            <Tag tone={figure.supported ? "success" : "neutral"}>{figure.supported ? "supported intent" : "unsupported"}</Tag>
          </p>
          <p className="mt-1 font-mono text-[11px] text-muted-foreground">
            {figure.metric.name} · {figure.metric.split} · {figure.metric.unit} · averaging {figure.metric.averaging}
            {figure.kind === "confusion_matrix" ? ` · normalization ${figure.normalization}` : ""}
            {figure.positiveClass ? ` · positive class ${figure.positiveClass}` : ""}
          </p>
          {figure.caption && <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-relaxed text-foreground/80" title={figure.caption}>{figure.caption}</p>}
          {figure.diagnostic && <Caution className="mt-1.5">{figure.diagnostic}</Caution>}
          {figure.reported.length > 0 && (
            <div className="mt-2.5 rounded-[9px] border border-border bg-background px-3 py-2">
              <SectionLabel>Reported in the paper</SectionLabel>
              <ul className="mt-1 space-y-0.5">
                {figure.reported.map((reported, index) => (
                  <li key={index} className="flex flex-wrap items-baseline gap-x-2 text-[12.5px]">
                    <span className="text-foreground/90">{reported.method}</span>
                    <span className="font-mono font-semibold text-foreground">
                      {reported.value} <span className="font-normal text-muted-foreground">{figure.metric.unit}</span>
                    </span>
                    <button type="button" className="text-[11.5px] font-medium text-primary hover:underline" onClick={() => r.showEvidence(reported.evidence, `${figure.label}: ${reported.method} = ${reported.value}`)}>
                      Source
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-1.5 text-[11.5px] leading-snug text-muted-foreground">Protocol comparability with this project&apos;s runs has not been established. These are the paper&apos;s numbers, not measurements.</p>
            </div>
          )}
        </div>
        <div className="col-start-2 flex items-center gap-1.5 @3xl:col-start-3">
          <HubButton size="sm" variant="outline" disabled={!figure.evidence.length} onClick={() => r.showEvidence(figure.evidence, `${figure.label} ${figure.title}`)}>
            <Quote aria-hidden className="h-3 w-3" />
            Evidence
          </HubButton>
          <HubButton size="sm" variant="outline" aria-expanded={editing} onClick={onEdit}>
            {editing ? <Undo2 aria-hidden className="h-3 w-3" /> : <PencilLine aria-hidden className="h-3 w-3" />}
            Correct figure intent
          </HubButton>
        </div>
      </div>
      {editing && (
        <div className="mt-3">
          <FigureEditor
            key={spec.id + figure.id}
            figure={figure}
            experiments={spec.experiments}
            busy={r.busy}
            onCancel={onEdit}
            onSave={(corrected) => {
              void r.saveFigure(corrected).then((saved) => {
                if (saved) onSaved();
              });
            }}
          />
        </div>
      )}
    </li>
  );
}
