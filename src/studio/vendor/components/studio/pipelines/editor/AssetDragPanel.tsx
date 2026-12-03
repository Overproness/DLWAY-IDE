"use client";
import { useEffect, useMemo, useState } from "react";
import { Star, Hourglass, Repeat, Variable, Box, Brain, Database, Gauge, FileDown, Code2, ClipboardCheck, FolderDown, GitBranch, GitMerge, OctagonX, Layers, ListPlus, TableProperties, CloudDownload, LayoutDashboard, Package as PackageIcon, Plus, Repeat2, Shuffle, ShieldCheck, SlidersHorizontal, Sparkles, Target, Workflow } from "lucide-react";
import { classifyProjectAssets } from "@/lib/pipelines/assets/catalogue";
import { listPrepFlowSources, type PrepFlowSourceInfo } from "@/lib/pipelines/assets/prepFlowSources";
import { getProjectAssets, subscribeProject, type ProjectAsset, type ProjectAssetType } from "@/lib/project-store";
import { isBrowserModelAsset } from "@/lib/ml/browserModels";
import { describeRecipe, recipeSettingsOf } from "@/lib/ml/fineTuneRecipes";
import { DiskModelsSection } from "./DiskModelsSection";
import { stepsFor, type StepView } from "@/lib/pipelines/operations/stepShelf";
import { isFavourite } from "@/lib/library/shelf";
import { useShelf } from "@/components/studio/library/useShelf";

export const PIPELINE_ASSET_DRAG_MIME = "application/pipelines-asset-attach";
export const PIPELINE_OPERATION_DRAG_MIME = "application/pipelines-operation-attach";

export interface DraggedAssetPayload {
  assetId: string;
  type: ProjectAssetType;
  name: string;
}

/** A step that reads no existing asset — dragged from the Steps tab. */
export interface DraggedOperationPayload {
  operationId: string;
}

interface AssetDragPanelProps {
  projectId: string;
  /** Adds an existing asset as a step — the keyboard (and click) way to do what dragging it onto the canvas does. */
  onAddAsset?: (payload: DraggedAssetPayload) => void;
  onAddOperation?: (payload: DraggedOperationPayload) => void;
}

const TYPE_ICON: Partial<Record<ProjectAssetType, typeof Database>> = {
  dataSource: Database,
  datasetVersion: Database,
  transformRecipe: Sparkles,
  prepFlow: Workflow,
  modelGraph: Brain,
  modelArtifact: Box,
  fittedPreprocessing: SlidersHorizontal,
  fineTuneRecipe: Repeat2,
};

const TYPE_LABEL: Partial<Record<ProjectAssetType, string>> = {
  dataSource: "Dataset",
  datasetVersion: "Dataset version",
  transformRecipe: "Recipe",
  prepFlow: "PrepFlow",
  modelGraph: "Model graph",
  modelArtifact: "Trained model",
  fittedPreprocessing: "Fitted preprocessing",
  fineTuneRecipe: "Fine-tune recipe",
};

const STEP_ICON = { split: Shuffle, fit: SlidersHorizontal, apply: SlidersHorizontal, evaluate: Gauge, predict: Target, gate: ShieldCheck, package: PackageIcon, finetune: Repeat2, export: FileDown, code: Code2, report: LayoutDashboard, validate: ClipboardCheck, branch: GitBranch, merge: GitMerge, stop: OctagonX, save: FolderDown, nested: Layers, increment: ListPlus, table: TableProperties, download: CloudDownload, variable: Variable, wait: Hourglass, loop: Repeat } as const;

/** The second line of a row — the type, plus whatever tells same-named assets apart (every saved
 *  PrepFlow workflow is called "Untitled Workflow" until renamed, every recipe "<name> — recipe"). */
function describeRow(asset: ProjectAsset, assetsById: Map<string, ProjectAsset>, sources: PrepFlowSourceInfo[] | null): string {
  const typeLabel = TYPE_LABEL[asset.type] ?? asset.type;
  if (asset.type === "transformRecipe") {
    const datasetName = assetsById.get(asset.metadata?.datasetId as string)?.name;
    return datasetName ? `${typeLabel} · on ${datasetName}` : typeLabel;
  }
  if (asset.type === "prepFlow") {
    if (!sources) return `${typeLabel} · saved before pipelines, re-save it in PrepFlow`;
    const graph = asset.metadata?.graph as { nodes?: { type?: string }[] } | undefined;
    const steps = graph?.nodes?.filter((n) => n.type === "step").length ?? 0;
    const sourceNames = sources.map((s) => assetsById.get(s.datasetId)?.name ?? s.datasetName).join(" + ");
    return `${typeLabel} · ${steps} step${steps === 1 ? "" : "s"} · ${sourceNames}`;
  }
  if (asset.type === "modelGraph") {
    const graph = asset.metadata?.graph as { nodes?: unknown[]; training?: { epochs?: number } } | undefined;
    const layers = graph?.nodes?.length ?? 0;
    return `${typeLabel} · ${layers} node${layers === 1 ? "" : "s"}${graph?.training?.epochs ? ` · ${graph.training.epochs} epochs` : ""}`;
  }
  if (asset.type === "modelArtifact") {
    const target = asset.metadata?.targetColumn;
    const epochs = asset.metadata?.epochs;
    return `${typeLabel}${typeof target === "string" ? ` · predicts ${target}` : ""}${typeof epochs === "number" ? ` · ${epochs} epochs` : ""}`;
  }
  if (asset.type === "fineTuneRecipe") {
    const settings = recipeSettingsOf(asset);
    return settings ? `${typeLabel} · ${describeRecipe(settings)}` : typeLabel;
  }
  if (asset.type === "fittedPreprocessing") {
    const steps = asset.metadata?.stepCount;
    const rows = asset.metadata?.rowsFitted;
    return `${typeLabel}${typeof steps === "number" ? ` · ${steps} step${steps === 1 ? "" : "s"}` : ""}${typeof rows === "number" ? ` · fitted on ${rows} train rows` : ""}`;
  }
  return typeLabel;
}

type Tab = "existing" | "steps";

/** The small "+" on each item: what dragging onto the canvas does, for anyone who isn't dragging. */
function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-border text-muted-foreground hover:bg-muted hover:text-foreground">
      <Plus className="h-3 w-3" />
    </button>
  );
}

/** Side panel of what can be dragged onto the canvas: existing project work (datasets, recipes,
 *  PrepFlow workflows, model graphs) and, on the Steps tab, operations that need no existing asset —
 *  mirrors PrepFlowPanel/DatasetBrowserPanel.tsx's established "draggable rows onto the canvas"
 *  idiom, the current convention for "add existing work to a DAG editor" in this codebase. */
export function AssetDragPanel({ projectId, onAddAsset, onAddOperation }: AssetDragPanelProps) {
  const [tab, setTab] = useState<Tab>("existing");
  // The steps tab: all of them, the starred ones, or the last used
  const library = useShelf(projectId);
  const [stepView, setStepView] = useState<StepView>("all");
  // The editor stays open while the user works in other views (a new recipe or PrepFlow save must
  // show up here without leaving and re-entering it), so recompute on every project change.
  const [revision, setRevision] = useState(0);
  useEffect(() => subscribeProject(() => setRevision((r) => r + 1)), []);

  const rows = useMemo(() => {
    const catalogue = classifyProjectAssets(projectId).filter((e) => e.bucket === "reusable-executable");
    const assetsById = new Map(getProjectAssets(projectId).map((a) => [a.id, a]));
    return catalogue
      .map((entry) => {
        const asset = assetsById.get(entry.assetId);
        if (!asset) return null;
        // A model saved only on disk can't be read by a run; it is offered for import below instead.
        if (asset.type === "modelArtifact" && !isBrowserModelAsset(asset)) return null;
        // A PrepFlow workflow saved before its graph was persisted has nothing to run — greyed out
        // here rather than only failing later at Run. Every workflow with a saved graph is usable,
        // however many sources it has.
        const sources = asset.type === "prepFlow" ? listPrepFlowSources(asset.metadata?.graph) : null;
        const runnable = asset.type !== "prepFlow" || sources !== null;
        return { assetId: entry.assetId, type: asset.type, name: asset.name, detail: describeRow(asset, assetsById, sources), runnable };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);
    // `revision` is the recompute trigger, not an input the body reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, revision]);

  const tabClass = (active: boolean) =>
    `flex-1 border-b-2 px-2 py-2 text-[11px] font-semibold uppercase tracking-wider transition-colors ${active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`;

  return (
    <aside className="flex h-full w-full flex-col bg-studio-sidebar">
      <div className="flex border-b border-studio-border" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "existing"} className={tabClass(tab === "existing")} onClick={() => setTab("existing")}>
          Existing work
        </button>
        <button type="button" role="tab" aria-selected={tab === "steps"} className={tabClass(tab === "steps")} onClick={() => setTab("steps")}>
          Steps
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {tab === "existing" && (
          <>
            {rows.length === 0 && (
              <p className="p-2 text-xs text-muted-foreground">No reusable datasets, recipes, PrepFlow workflows, or model graphs in this project yet.</p>
            )}
            {rows.map((row) => {
              const Icon = TYPE_ICON[row.type] ?? Database;
              return (
                <div
                  key={row.assetId}
                  draggable={row.runnable}
                  onDragStart={(e) => {
                    if (!row.runnable) return;
                    const payload: DraggedAssetPayload = { assetId: row.assetId, type: row.type, name: row.name };
                    e.dataTransfer.setData(PIPELINE_ASSET_DRAG_MIME, JSON.stringify(payload));
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                  title={
                    row.runnable
                      ? `Drag onto the canvas to add "${row.name}"`
                      : `"${row.name}" was saved before pipelines could run PrepFlow workflows, open it in PrepFlow and save it again`
                  }
                  className={`flex items-center gap-2 rounded-sm px-2 py-1.5 ${row.runnable ? "cursor-grab hover:bg-muted/50 active:cursor-grabbing" : "cursor-not-allowed opacity-40"}`}
                >
                  <Icon className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs" title={row.name}>
                      {row.name}
                    </p>
                    <p className="truncate text-[10px] text-muted-foreground" title={row.detail}>
                      {row.detail}
                    </p>
                  </div>
                  {row.runnable && onAddAsset && <AddButton label={`Add ${row.name} to the pipeline`} onClick={() => onAddAsset({ assetId: row.assetId, type: row.type, name: row.name })} />}
                </div>
              );
            })}
            <DiskModelsSection projectId={projectId} />
          </>
        )}

        {tab === "steps" && (
          <div className="mb-1 flex gap-1 px-1" role="group" aria-label="Which steps">
            {(["all", "favourites", "recent"] as StepView[]).map((view) => (
              <button key={view} type="button" aria-pressed={stepView === view} className={`flex-1 rounded px-1.5 py-0.5 text-[10px] ${stepView === view ? "bg-primary/15 font-semibold text-foreground" : "text-muted-foreground hover:bg-muted/50"}`} onClick={() => setStepView(view)}>
                {view === "all" ? "All" : view === "favourites" ? "★ Favourites" : "Recent"}
              </button>
            ))}
          </div>
        )}
        {tab === "steps" && stepView !== "all" && stepsFor(library.shelf, stepView).length === 0 && (
          <p className="p-2 text-xs text-muted-foreground">{stepView === "favourites" ? "Star a step to keep it here." : "Steps you add or drag onto the canvas show up here, the newest first."}</p>
        )}
        {tab === "steps" &&
          stepsFor(library.shelf, stepView).map((step) => {
            const Icon = STEP_ICON[step.icon];
            const starred = isFavourite(library.shelf, "step", step.operationId);
            return (
              <div
                key={step.operationId}
                draggable
                onDragStart={(e) => {
                  library.touch("step", step.operationId);
                  const payload: DraggedOperationPayload = { operationId: step.operationId };
                  e.dataTransfer.setData(PIPELINE_OPERATION_DRAG_MIME, JSON.stringify(payload));
                  e.dataTransfer.effectAllowed = "copy";
                }}
                title={`Drag onto the canvas to add a "${step.label}" step`}
                className="flex cursor-grab items-center gap-2 rounded-sm px-2 py-1.5 hover:bg-muted/50 active:cursor-grabbing"
              >
                <Icon className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs">{step.label}</p>
                  <p className="text-[10px] leading-snug text-muted-foreground">{step.detail}</p>
                </div>
                <button
                  type="button"
                  className={`rounded p-1 hover:bg-muted ${starred ? "text-amber-500" : "text-muted-foreground/50"}`}
                  aria-pressed={starred}
                  aria-label={starred ? `Remove the ${step.label} step from favourites` : `Add the ${step.label} step to favourites`}
                  onClick={() => library.toggleFavourite("step", step.operationId)}
                >
                  <Star className="h-3 w-3" fill={starred ? "currentColor" : "none"} />
                </button>
                {onAddOperation && <AddButton label={`Add the ${step.label} step to the pipeline`} onClick={() => { library.touch("step", step.operationId); onAddOperation({ operationId: step.operationId }); }} />}
              </div>
            );
          })}
      </div>
    </aside>
  );
}
