"use client";

// The dock's Runs tab: every training run this project has kept, and the ones waiting their turn.
//
// A kept run is the record a Train leaves (lib/ml/modelSaving.ts): the model it made, the version of the
// dataset it read, the design it used, and how each epoch went. They are read back from the project, so
// they are here after a reload and after the person has been in another project and returned. Waiting
// runs are the training queue (lib/studio/trainingQueue.ts), shown above them.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, FileArchive, FlaskConical, Loader2, RefreshCw, Scale, X } from "lucide-react";
import { toast } from "sonner";
import { openDeploymentWith, openFineTuneWith } from "@/lib/ml/modelSaving";
import { browserModelAssetId, isBrowserModelPath } from "@/lib/ml/browserModels";
import { openModelDesignById } from "@/lib/ml/modelDesigns";
import { listTrainingRuns, restoreDesignFromRun, type RunSummary } from "@/lib/ml/runHistory";
import { getAsset, getProjectAssets } from "@/lib/project-store";
import { requestOpenView } from "@/lib/studioNavigation";
import type { WaitingRun } from "@/lib/portable/read";
import { undismissRuns } from "@/lib/portable/dismissed";
import { removeFolderRun } from "@/lib/portable/removeRun";
import { useRunFolders } from "@/lib/portable/runFolders";
import { cancelQueuedTraining, clearTrainingQueue, dismissQueuedTraining, useTrainingQueue, type QueuedTraining } from "@/lib/studio/trainingQueue";
import { cn } from "@/lib/utils";
import { formatDuration, formatRelativeTime, plural } from "../datahub/ui/format";
import { HubButton, StatBox, Tag } from "../datahub/ui/hub";
import { formatMetric } from "./RunChart";
import { ChartPane, seriesOf } from "./RunCharts";
import { CapsuleStrip } from "./CapsulePanel";
import { XrayStored } from "./XrayStored";
import { CompareRunsDialog, GroupSummary, RunAnnotations } from "./ExperimentsPanel";
import { errorHighlightsOf } from "@/lib/ml/errors/job";
import { evaluationOfModel } from "@/lib/ml/errors/sources";
import { VariantComparison } from "./VariantComparison";
import { repeatRun } from "@/lib/ml/applyAndCompare";
import { importCapsuleFile } from "@/lib/repro/archive/project";
import { MicroLabel } from "./ui";
import { useActiveDesign } from "./useActiveDesign";
import { PriorityBar, useElementWidth, type BarItem } from "../shell/PriorityBar";

// Below this width the list and the chosen run take turns instead of sharing the dock.
const SPLIT_AT = 820;

type Scope = "model" | "all";

/** Runs the person has been told were added, so two looks that share one answer (React runs an effect twice in development; the tab can be opened and focused in the same moment) say it once. */
const announced = new Set<string>();

function figure(run: RunSummary): string {
  const m = run.metrics;
  if (!m) return "—";
  if (m.valAccuracy !== undefined) return `val acc ${formatMetric(m.valAccuracy)}`;
  // A classical model often has test rows and no validation rows: their figure, not the training rows own.
  if (m.testAccuracy !== undefined) return `test acc ${formatMetric(m.testAccuracy)}`;
  if (m.accuracy !== undefined) return `acc ${formatMetric(m.accuracy)}`;
  if (m.valRmse !== undefined) return `val RMSE ${formatMetric(m.valRmse)}`;
  if (m.testRmse !== undefined) return `test RMSE ${formatMetric(m.testRmse)}`;
  if (m.valLoss !== undefined) return `val loss ${formatMetric(m.valLoss)}`;
  if (m.rmse !== undefined) return `RMSE ${formatMetric(m.rmse)}`;
  if (m.loss !== undefined) return `loss ${formatMetric(m.loss)}`;
  return "—";
}

const algorithmName = (run: RunSummary) => (run.algorithm ? run.algorithm.replace(/_/g, " ") : "classical");

const versionLabel = (run: { datasetName: string | null; datasetVersionNumber: number | null }) =>
  run.datasetName ? `${run.datasetName}${run.datasetVersionNumber ? ` · v${run.datasetVersionNumber}` : ""}` : "no dataset recorded";

/** The runs in the project folder that are not finished, as a line each: what state they are in, and what is known about them. */
function folderRunLine(folder: WaitingRun): { word: string; tone: "neutral" | "accent" | "danger"; detail: string } {
  if (folder.state === "prepared") return { word: "not started", tone: "neutral", detail: "Prepared by an export. Run it with the runner or the Desktop app." };
  if (folder.state === "invalid") return { word: "unreadable", tone: "danger", detail: folder.reason };
  const progress = folder.progress.epoch === null ? "no epoch yet" : `epoch ${folder.progress.epoch}${folder.progress.totalEpochs ? ` of ${folder.progress.totalEpochs}` : ""}`;
  if (folder.state === "running") return { word: "in progress elsewhere", tone: "accent", detail: `${progress}. It is being written to, so it will be added when it finishes.` };
  return { word: "incomplete", tone: "danger", detail: `Stopped writing at ${progress}${folder.hasCheckpoint ? "; its checkpoint is kept, so the runner can resume it with --resume" : ""}. There is no result to add.` };
}

function FolderRunRow({ folder }: { folder: WaitingRun }) {
  const line = folderRunLine(folder);
  return (
    <li className="flex items-start gap-2.5 rounded-lg px-2 py-1.5">
      <span aria-hidden className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", line.tone === "accent" ? "bg-primary" : line.tone === "danger" ? "bg-hub-danger" : "bg-muted-foreground/50")} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-mono text-[12px] text-foreground">{folder.id}</span>
        <span className={cn("block text-[11px] leading-snug", line.tone === "danger" ? "text-hub-danger" : "text-muted-foreground")}>{line.detail}</span>
      </span>
      <Tag tone={line.tone}>{line.word}</Tag>
    </li>
  );
}

function QueueRow({ entry, here }: { entry: QueuedTraining; here: boolean }) {
  const tone = entry.status === "failed" ? "danger" : entry.status === "running" || entry.status === "starting" || entry.status === "held" ? "accent" : "neutral";
  const word = entry.status === "held" ? "kept · waiting for OK" : entry.status === "queued" ? (here ? "waiting" : "waiting for its project") : entry.status === "starting" ? "starting" : entry.status === "running" ? "training" : entry.status === "cancelled" ? "stopped" : "failed";
  return (
    <li className="flex items-center gap-2.5 rounded-lg px-2 py-1.5">
      {entry.status === "starting" || entry.status === "running" ? <Loader2 aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" /> : <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/50" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] text-foreground">{entry.label}</span>
        {entry.reason && <span className={cn("block truncate text-[11px]", entry.status === "failed" ? "text-hub-danger" : "text-muted-foreground")}>{entry.reason}</span>}
      </span>
      <Tag tone={tone}>{word}</Tag>
      {(entry.status === "queued" || entry.status === "starting" || entry.status === "held") && (
        <button type="button" aria-label={`Take ${entry.label} out of the queue`} title="Take it out of the queue" onClick={() => cancelQueuedTraining(entry.id)} className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground">
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      )}
      {(entry.status === "failed" || entry.status === "cancelled") && (
        <button type="button" aria-label={`Dismiss ${entry.label}`} title="Dismiss" onClick={() => dismissQueuedTraining(entry.id)} className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground">
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      )}
    </li>
  );
}

/** What a run's place badge says on hover: the device and memory, the CUDA version, the seed and where its files are. */
function placeDetail(run: RunSummary): string {
  const h = run.hardware;
  return [
    run.runtime === "native-pytorch" ? "Trained with PyTorch" : "Trained in the browser with TensorFlow.js",
    h?.name ? `${h.name}${h.memoryGB ? `, ${h.memoryGB} GB` : ""}` : h?.device ? h.device : null,
    h?.cuda ? `CUDA ${h.cuda}` : null,
    run.seed !== null ? `seed ${run.seed}` : null,
    run.portableRunPath,
  ].filter(Boolean).join(" · ");
}

function RunDetail({ run, projectId, canEdit, height, onOpenTab, onBack }: { run: RunSummary; projectId: string; canEdit: boolean; height: number; onOpenTab?: (tab: "errors" | "explain") => void; onBack?: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const m = run.metrics;
  const modelStillThere = !!run.modelPath && (!isBrowserModelPath(run.modelPath) || !!getAsset(browserModelAssetId(run.modelPath), projectId));
  const loss = seriesOf(run.history, "loss", "valLoss");
  const accuracy = seriesOf(run.history, "accuracy", "valAccuracy");
  const hasLoss = loss.some((entry) => entry.points.length > 0);
  const hasAccuracy = accuracy.some((entry) => entry.points.length > 0);
  const chartHeight = Math.max(88, height - 150);
  // What the analysis made after the run's evaluation says is worth a look (lib/ml/errors/auto.ts).
  const modelAssetId = run.modelPath && isBrowserModelPath(run.modelPath) ? browserModelAssetId(run.modelPath) : null;
  const evaluation = modelAssetId ? evaluationOfModel(getProjectAssets(projectId), modelAssetId) : null;
  const found = evaluation ? errorHighlightsOf(getAsset(evaluation.id, projectId)?.metadata) : [];

  const repeat = () => {
    const result = repeatRun(projectId, run.id, 3);
    if (result.ok) toast.success(`Queued ${result.queued} runs with seeds ${result.seeds.join(", ")}.`, { description: "They start one after another; the group's mean and interval show here." });
    else toast.error(result.reason);
  };
  const restore = () => {
    const restored = restoreDesignFromRun(projectId, run.id);
    if (restored) toast.success(`Restored as “${restored.name}”.`);
    else toast.error("This run did not keep its design.");
  };
  const button = (label: string, onClick: () => void, title: string, disabled = false) => (
    <HubButton size="xs" variant="outline" disabled={disabled} onClick={onClick} title={title}>
      {label}
    </HubButton>
  );
  const hasModel = modelStillThere && !!run.modelPath;
  // Highest first to stay in view: the model it came from, then what to do with the model it made.
  const actions: BarItem[] = [
    ...(run.modelGraphId && run.designName
      ? [{ id: "open", priority: 80, menu: { label: run.designChangedSince ? "Open model (edited since)" : "Open model", onSelect: () => openModelDesignById(projectId, run.modelGraphId!), disabled: !canEdit }, render: () => button(`Open model${run.designChangedSince ? " (edited since)" : ""}`, () => openModelDesignById(projectId, run.modelGraphId!), run.designChangedSince ? "Open the model this came from. It has been edited since this run." : "Open the model this came from", !canEdit) }]
      : []),
    ...(hasModel ? [{ id: "deploy", priority: 70, menu: { label: "Deploy", onSelect: () => openDeploymentWith(run.modelPath!) }, render: () => button("Deploy", () => openDeploymentWith(run.modelPath!), "Deploy this model: Deployment opens with a page already built") }] : []),
    ...(hasModel && onOpenTab && run.source === "builder"
      ? [
          { id: "fails", priority: 66, menu: { label: "Where it fails", onSelect: () => onOpenTab("errors"), detail: found[0] }, render: () => button("Where it fails", () => onOpenTab("errors"), "Open the Errors tab: which rows this model gets wrong, and where") },
          ...(found.length > 0
            ? [
                {
                  id: "found",
                  priority: 30,
                  drop: true,
                  render: () => (
                    <button type="button" onClick={() => onOpenTab("errors")} className="max-w-[26ch] truncate text-[11px] text-hub-warn underline-offset-2 hover:underline" title={`Found on its own after the evaluation: ${found.join("; ")}`}>
                      {found[0]}
                      {found.length > 1 ? ` +${found.length - 1}` : ""}
                    </button>
                  ),
                },
              ]
            : []),
          { id: "explain", priority: 60, menu: { label: "Explain", onSelect: () => onOpenTab("explain") }, render: () => button("Explain", () => onOpenTab("explain"), "Open the Explain tab: why the model answers as it does") },
        ]
      : []),
    ...(hasModel && !run.classical ? [{ id: "finetune", priority: 55, menu: { label: "Fine-tune", onSelect: () => openFineTuneWith(run.modelPath!) }, render: () => button("Fine-tune", () => openFineTuneWith(run.modelPath!), "Open Fine-Tune with this model chosen") }] : []),
    ...(run.source === "builder" && !run.classical && run.hasDesignSnapshot && !run.verifyOf && run.runtime !== "native-pytorch"
      ? [{ id: "repeat", priority: 50, menu: { label: "Repeat with 3 more seeds", onSelect: repeat, disabled: !canEdit, detail: "grouped with this run" }, render: () => button("Repeat with 3 more seeds", repeat, "Queue three more runs of the same design on the same data with new seeds, grouped with this one", !canEdit) }]
      : []),
    ...(run.hasDesignSnapshot && (run.designChangedSince || !run.designName)
      ? [{ id: "restore", priority: 40, menu: { label: "Restore the design it used", onSelect: restore, disabled: !canEdit }, render: () => button("Restore the design it used", restore, "Start a new model from the layers and settings this run used", !canEdit) }]
      : []),
    ...(run.portableRunPath
      ? [{ id: "remove", priority: 20, menu: { label: "Remove", onSelect: () => setConfirming(true), detail: "its files stay in the folder" }, render: () => button("Remove", () => setConfirming(true), "Remove this run from the Studio. Its files stay in the project folder, and it is not added again.") }]
      : []),
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Which run: its name and what it ran on, on one line that truncates the name before anything else. */}
      <div className="flex shrink-0 items-center gap-2 px-4 pt-3">
        {onBack && (
          <button type="button" onClick={onBack} aria-label="All runs" title="Back to all runs" className="-ml-1.5 grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground">
            <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
          </button>
        )}
        <span className="min-w-0 truncate text-[13px] font-semibold text-foreground" title={run.modelName ?? run.name}>{run.modelName ?? run.name}</span>
        <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">{versionLabel(run)}</span>
        {run.source === "pipeline" && <Tag tone="neutral" title="Trained by a pipeline step" className="shrink-0">pipeline</Tag>}
        {run.verifyOf && <Tag tone="accent" title="Made to check another run: it repeats that run, and its verdict is on that run" className="shrink-0">verification</Tag>}
        <Tag tone={run.runtime === "native-pytorch" ? "accent" : "neutral"} title={placeDetail(run)} className="shrink-0">{run.ranOn}</Tag>
        {run.runStatus !== "completed" && <Tag tone={run.runStatus === "failed" ? "danger" : "warn"} className="shrink-0">{run.runStatus}</Tag>}
      </div>
      {/* What can be done with it: one row; what does not fit goes into "More". */}
      {actions.length > 0 && (
        <div className="shrink-0 px-4 pb-2 pt-2">
          <PriorityBar items={actions} gap={6} moreLabel="More for this run" moreWidth={26} moreClassName="h-[22px] rounded-md border border-border text-foreground/90 hover:bg-foreground/[0.05] data-[state=open]:bg-foreground/[0.05]" />
        </div>
      )}
      {confirming && (
        <div role="alertdialog" aria-label="Remove this run" className="mx-4 mb-2 flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-hub-danger/30 bg-hub-danger/[0.06] px-3 py-1.5 text-[11.5px] text-foreground">
          <span className="min-w-0 flex-1">Remove this run from the Studio? Its files stay in the project folder, and it is not added again.</span>
          <HubButton
            size="xs"
            variant="danger"
            onClick={async () => {
              const removed = await removeFolderRun(projectId, run.id);
              if (removed) toast.success(`Removed “${run.modelName ?? run.name}”. Its files are still in the project folder, and it will not be added again.`);
              else toast.error("This run could not be removed.");
            }}
          >
            Remove it
          </HubButton>
          <HubButton size="xs" variant="outline" onClick={() => setConfirming(false)}>
            Keep
          </HubButton>
        </div>
      )}
      <div className="grid shrink-0 grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-1.5 px-4 pb-2">
        {run.classical ? <StatBox label="algorithm" value={algorithmName(run)} className="px-2.5 py-1.5" /> : <StatBox label="epochs" value={run.totalEpochs ? `${run.epochsCompleted} / ${run.totalEpochs}` : run.epochsCompleted} className="px-2.5 py-1.5" />}
        {m?.loss !== undefined && <StatBox label="loss" value={formatMetric(m.loss)} className="px-2.5 py-1.5" />}
        {m?.valLoss !== undefined && <StatBox label="val loss" value={formatMetric(m.valLoss)} className="px-2.5 py-1.5" />}
        {m?.accuracy !== undefined && <StatBox label="accuracy" value={formatMetric(m.accuracy)} className="px-2.5 py-1.5" />}
        {m?.valAccuracy !== undefined && <StatBox label="val accuracy" value={formatMetric(m.valAccuracy)} className="px-2.5 py-1.5" />}
        {m?.testAccuracy !== undefined && <StatBox label="test accuracy" value={formatMetric(m.testAccuracy)} className="px-2.5 py-1.5" />}
        {m?.rmse !== undefined && <StatBox label="RMSE" value={formatMetric(m.rmse)} className="px-2.5 py-1.5" />}
        {m?.valRmse !== undefined && <StatBox label="val RMSE" value={formatMetric(m.valRmse)} className="px-2.5 py-1.5" />}
        {m?.testRmse !== undefined && <StatBox label="test RMSE" value={formatMetric(m.testRmse)} className="px-2.5 py-1.5" />}
        {run.durationMs !== null && <StatBox label="took" value={formatDuration(run.durationMs)} className="px-2.5 py-1.5" />}
      </div>
      {run.source === "builder" && <XrayStored projectId={projectId} runId={run.id} />}
      {run.source === "builder" && <RunAnnotations projectId={projectId} runId={run.id} canEdit={canEdit} />}
      {run.source === "builder" && <GroupSummary projectId={projectId} runId={run.id} />}
      {run.source === "builder" && <VariantComparison projectId={projectId} runId={run.id} canEdit={canEdit} />}
      {/* A pipeline's step keeps a capsule too; only the ones that kept their design are new enough to have one. A pipeline's network can be verified in the Builder's runner; its classical script cannot. */}
      {run.runtime === "browser-tfjs" && (run.source === "builder" || run.hasDesignSnapshot || run.classical) && <CapsuleStrip runId={run.id} projectId={projectId} canVerify={canEdit && !run.verifyOf && (run.source === "builder" || (run.hasDesignSnapshot && !run.classical))} />}
      {!run.modelPath && (run.failure || run.modelNote) && (
        <p className={cn("shrink-0 px-4 pb-2 text-[11.5px] leading-snug", run.failure ? "text-hub-danger" : "text-muted-foreground")}>
          {run.failure ? `This run failed (${run.failure.code}): ${run.failure.message || "no message"}` : `No model was added from this run: ${run.modelNote}.${run.onnxOnly ? " Deploy it from Deployment, as the ONNX file the run wrote." : ""}`}
        </p>
      )}
      {hasLoss || hasAccuracy ? (
        <div className="flex min-h-0 flex-1 divide-x divide-border/70 overflow-x-auto">
          {hasLoss && <ChartPane title="Loss" series={loss} height={chartHeight} />}
          {hasAccuracy && <ChartPane title="Accuracy" series={accuracy} height={chartHeight} />}
        </div>
      ) : (
        <p className="px-4 py-3 text-[12px] text-muted-foreground">{run.classical ? "A classical model is fitted in one go, so there is no curve. Where it fails shows its mistakes." : "This run did not report its epochs, so there is no curve to show."}</p>
      )}
    </div>
  );
}

interface RunsPaneProps {
  height: number;
  /** Models can be opened or restored; false while a run holds the canvas. */
  canEdit: boolean;
  /** Opens another tab of the dock (where the model fails, why it answers as it does). */
  onOpenTab?: (tab: "errors" | "explain") => void;
}

export function RunsPane({ height, canEdit, onOpenTab }: RunsPaneProps) {
  const { projectId, graphId, stamp } = useActiveDesign();
  const queue = useTrainingQueue();
  const folder = useRunFolders(projectId);
  const [scope, setScope] = useState<Scope>("model");
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [drilled, setDrilled] = useState(false);
  const [paneRef, paneWidth] = useElementWidth<HTMLDivElement>();
  const lastLook = useRef(0);
  const capsuleInput = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [comparing, setComparing] = useState(false);

  /** A capsule file from someone else (or another machine): checked, then added as a run that can be verified here. */
  const importCapsule = useCallback(
    async (file: File | undefined) => {
      if (!file || !projectId) return;
      setImporting(true);
      try {
        const result = await importCapsuleFile(projectId, file);
        if (!result.ok) return void toast.error("This capsule was not opened.", { description: result.reason });
        if (result.alreadyThere) return void toast.message("This capsule is already in the project.", { description: result.notes[0] });
        toast.success("Added the run from the capsule.", { description: [result.data === "imported-same" ? "Its data matches what the run read." : null, ...result.notes].filter(Boolean).join(" ") || "Open it, then choose Capsule and Verify." });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "The capsule could not be opened.");
      } finally {
        setImporting(false);
        if (capsuleInput.current) capsuleInput.current.value = "";
      }
    },
    [projectId],
  );

  // Runs made somewhere else (the Python runner, the Desktop app) are in the project folder. They are looked for when the tab opens, when the person comes
  // back to the browser (the likely moment a run finished), and when asked. Only a click may ask the browser for permission to read the folder again.
  const look = useCallback(
    async (prompt: boolean) => {
      if (!projectId) return;
      lastLook.current = Date.now();
      try {
        const { checkForNewRuns } = await import("@/lib/portable/importRuns");
        const result = await checkForNewRuns(projectId, { prompt });
        if (!result.ok) {
          if (prompt) toast.error(result.reason);
          return;
        }
        const fresh = result.imported.filter((run) => !announced.has(`${projectId}/${run.runId}`));
        fresh.forEach((run) => announced.add(`${projectId}/${run.runId}`));
        const bare = fresh.filter((run) => !run.hasModel).length;
        const scored = fresh.filter((run) => run.scoring?.ok).length;
        if (fresh.length > 0) toast.success(`Added ${plural(fresh.length, "run")} from the project folder${bare > 0 ? `; ${bare} without a model (select it to see why)` : ""}${scored > 0 ? `; ${scored === 1 ? "its model is" : "their models are"} scored on the folder's data, see Compare` : ""}.`);
        else if (prompt && result.imported.length === 0) toast.message(result.waiting.length > 0 ? "No new finished runs. Some are still going or incomplete (see the project folder list)." : "No new runs in the project folder.");
      } catch (error) {
        if (prompt) toast.error(error instanceof Error ? error.message : "Could not look in the project folder.");
      }
    },
    [projectId],
  );
  useEffect(() => {
    void look(false);
  }, [look]);
  useEffect(() => {
    const back = () => {
      if (Date.now() - lastLook.current > 20_000) void look(false);
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [look]);

  // Read again whenever the project changes: a run being kept is a change to it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const all = useMemo(() => listTrainingRuns(projectId), [projectId, stamp]);
  const ofModel = useMemo(() => (graphId ? all.filter((run) => run.modelGraphId === graphId) : []), [all, graphId]);
  // "This model" is only a useful default while it has runs; otherwise show everything rather than an empty list.
  const effectiveScope: Scope = scope === "model" && ofModel.length > 0 ? "model" : "all";
  const shown = effectiveScope === "model" ? ofModel : all;
  const selected = shown.find((run) => run.id === chosenId) ?? shown[0] ?? null;

  const mine = queue.filter((entry) => entry.projectId === projectId);
  const waiting = mine.filter((entry) => entry.status === "queued" || entry.status === "held").length;
  // A run for another project is not this project's to show, but it should not be a surprise either.
  const elsewhere = queue.filter((entry) => entry.projectId !== projectId && (entry.status === "queued" || entry.status === "running" || entry.status === "starting")).length;

  if (!projectId) {
    return <p className="grid h-full place-items-center px-6 text-center text-[12.5px] text-muted-foreground">Open a project to see the runs it has kept.</p>;
  }

  // Wide: the list and the chosen run side by side. Narrow (a small editor area): the list, and a run opens over it
  // with a way back, so neither is squeezed.
  const split = paneWidth === 0 || paneWidth >= SPLIT_AT;
  const showDetail = split || drilled;
  const listActions: BarItem[] = [
    {
      id: "check",
      priority: 70,
      compact: true,
      menu: { label: "Check for new runs", icon: <RefreshCw />, onSelect: () => void look(true), disabled: folder.checking, detail: "in the project folder" },
      render: (mode) => (
        <HubButton size="xs" variant="outline" disabled={folder.checking} onClick={() => void look(true)} aria-label="Check for new runs" title="Look in the project folder for runs made elsewhere (the Python runner, the DLWAY Desktop app) and add the finished ones">
          <RefreshCw aria-hidden className={cn("h-3 w-3", folder.checking && "animate-spin")} />
          {mode === "full" && "Check for new runs"}
        </HubButton>
      ),
    },
    { id: "compare", priority: 60, menu: { label: "Compare runs", icon: <Scale />, onSelect: () => setComparing(true) }, render: () => <HubButton size="xs" variant="outline" onClick={() => setComparing(true)} title="Is one run, or one group of runs, really better than another? The difference, its interval and what it rests on">Compare runs</HubButton> },
    { id: "experiments", priority: 50, menu: { label: "Open in Experiments", icon: <FlaskConical />, onSelect: () => requestOpenView({ view: "experiments" }) }, render: () => <HubButton size="xs" variant="outline" onClick={() => requestOpenView({ view: "experiments" })} title="Every run of the project (Builder, pipelines, tuning, Fine-Tune, Research) in one table">Open in Experiments</HubButton> },
    { id: "import", priority: 40, menu: { label: "Import capsule", icon: <FileArchive />, onSelect: () => capsuleInput.current?.click(), disabled: importing }, render: () => <HubButton size="xs" variant="outline" busy={importing} disabled={importing} onClick={() => capsuleInput.current?.click()} title="Open a capsule file (a run, its script, its data and its model) made by DLWAY, check it, and add it here to verify">Import capsule</HubButton> },
  ];

  return (
    <div ref={paneRef} className="flex h-full min-h-0">
      <div className={cn("min-w-0 flex-col", split ? "flex w-[min(22rem,40%)] shrink-0 border-r border-border/70" : drilled ? "hidden" : "flex flex-1")}>
        <div className="flex shrink-0 items-center gap-3 px-4 pb-1.5 pt-3">
          <span className="flex shrink-0 items-baseline gap-2">
            <MicroLabel>Runs</MicroLabel>
            <span className="whitespace-nowrap font-mono text-[10.5px] text-muted-foreground">{plural(shown.length, "kept run")}</span>
          </span>
          <input ref={capsuleInput} type="file" accept=".zip,.dlway-capsule.zip" className="hidden" onChange={(event) => void importCapsule(event.target.files?.[0])} aria-label="Choose a capsule file" />
          <div className="min-w-0 flex-1">
            <PriorityBar items={listActions} align="end" gap={6} moreLabel="More for runs" moreWidth={26} moreClassName="h-[22px] rounded-md border border-border text-foreground/90 hover:bg-foreground/[0.05] data-[state=open]:bg-foreground/[0.05]" />
          </div>
        </div>
        {ofModel.length > 0 && all.length > ofModel.length && (
          <div className="shrink-0 px-4 pb-1.5">
            <div role="tablist" aria-label="Which runs" className="inline-flex gap-0.5 rounded-md border border-border bg-foreground/[0.03] p-0.5">
              {(["model", "all"] as const).map((option) => (
                <button key={option} type="button" role="tab" aria-selected={effectiveScope === option} onClick={() => setScope(option)} className={cn("rounded px-2 py-[2px] font-mono text-[10.5px]", effectiveScope === option ? "bg-primary font-semibold text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                  {option === "model" ? `This model · ${ofModel.length}` : `All · ${all.length}`}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {folder.message && (
            <p role="status" className="mx-2 mb-2 rounded-lg border border-hub-danger/30 bg-hub-danger/[0.06] px-3 py-2 text-[11.5px] leading-snug text-hub-danger">{folder.message}</p>
          )}
          {folder.dismissed > 0 && (
            <p className="mx-2 mb-2 flex items-center gap-2 rounded-lg bg-foreground/[0.04] px-3 py-1.5 text-[11.5px] leading-snug text-muted-foreground">
              <span className="min-w-0 flex-1">{plural(folder.dismissed, "run")} you removed {folder.dismissed === 1 ? "is" : "are"} still in the project folder.</span>
              <button
                type="button"
                className="shrink-0 font-mono text-[10.5px] text-primary hover:underline"
                onClick={() => {
                  if (projectId) undismissRuns(projectId);
                  void look(true);
                }}
              >
                bring {folder.dismissed === 1 ? "it" : "them"} back
              </button>
            </p>
          )}
          {folder.waiting.length > 0 && (
            <section aria-label="Runs in the project folder that are not finished" className="mb-2 border-b border-border/60 pb-1.5">
              <div className="flex items-center gap-2 px-2 py-1">
                <MicroLabel>In the project folder</MicroLabel>
                <span className="font-mono text-[10.5px] text-muted-foreground">{plural(folder.waiting.length, "run")} not finished</span>
              </div>
              <ul>
                {folder.waiting.map((entry) => (
                  <FolderRunRow key={entry.id} folder={entry} />
                ))}
              </ul>
            </section>
          )}
          {(mine.length > 0 || elsewhere > 0) && (
            <section aria-label="Queue" className="mb-2 border-b border-border/60 pb-1.5">
              <div className="flex items-center gap-2 px-2 py-1">
                <MicroLabel>Queue</MicroLabel>
                <span className="font-mono text-[10.5px] text-muted-foreground">{[waiting > 0 ? `${waiting} waiting` : "", elsewhere > 0 ? `${elsewhere} in other projects` : ""].filter(Boolean).join(" · ")}</span>
                <span className="flex-1" />
                {waiting > 0 && (
                  <button type="button" onClick={() => projectId && clearTrainingQueue(projectId)} className="font-mono text-[10.5px] text-muted-foreground hover:text-foreground">
                    clear waiting
                  </button>
                )}
              </div>
              <ul>
                {mine.map((entry) => (
                  <QueueRow key={entry.id} entry={entry} here />
                ))}
              </ul>
            </section>
          )}
          {shown.length === 0 ? (
            <p className="px-3 py-6 text-center text-[12.5px] leading-relaxed text-muted-foreground">
              No runs kept yet. Every Train keeps the model it makes, the version of the dataset it read, the layers and settings it used, and its loss and accuracy by epoch, here.
            </p>
          ) : (
            <ul>
              {shown.map((run) => {
                const on = run.id === selected?.id;
                return (
                  <li key={run.id}>
                    <button type="button" aria-current={on && split} onClick={() => { setChosenId(run.id); setDrilled(true); }} className={cn("flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-foreground/[0.05]", on && split && "bg-primary/[0.09]")}>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="min-w-0 truncate text-[12.5px] font-medium text-foreground">{run.modelName ?? run.name}</span>
                          {run.runtime === "native-pytorch" && <Tag tone="accent" title={placeDetail(run)}>{run.hardware?.device ? run.hardware.device.toUpperCase() : "native"}</Tag>}
                          {run.verifyOf && <Tag tone="accent" title="Made to check another run">verification</Tag>}
                          {run.runStatus !== "completed" && <Tag tone={run.runStatus === "failed" ? "danger" : "warn"}>{run.runStatus}</Tag>}
                        </span>
                        <span className="mt-0.5 block truncate font-mono text-[10.5px] text-muted-foreground">
                          {versionLabel(run)} · {formatRelativeTime(run.ranAt)}
                          {effectiveScope === "all" && run.designName && run.designName !== run.modelName ? ` · ${run.designName}` : ""}
                        </span>
                      </span>
                      <span className="shrink-0 text-right font-mono text-[10.5px] text-muted-foreground">
                        <span className="block text-foreground/85">{figure(run)}</span>
                        <span className="block">{run.classical ? algorithmName(run) : `${run.totalEpochs ? `${run.epochsCompleted}/${run.totalEpochs}` : run.epochsCompleted} epochs`}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
      {comparing && <CompareRunsDialog projectId={projectId} onClose={() => setComparing(false)} />}
      {showDetail && (
        <div className="min-w-0 flex-1">
          {selected ? (
            <RunDetail key={selected.id} run={selected} projectId={projectId} canEdit={canEdit} height={height} onOpenTab={onOpenTab} onBack={split ? undefined : () => setDrilled(false)} />
          ) : (
            <p className="grid h-full place-items-center px-6 text-center text-[12.5px] text-muted-foreground">Select a run to see its curves and what it was trained on.</p>
          )}
        </div>
      )}
    </div>
  );
}
