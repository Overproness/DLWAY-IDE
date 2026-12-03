"use client";

// Transform window — design artboard 11a ("Power-Query pattern: ribbon · live grid · replayable
// steps · two-way code drawer"). A full-bleed DataHub screen: top bar with the preview-size toggle
// and "Apply & save → vN", the ribbon with ✨ Suggest cleanup, a left rail (queries, parameters,
// quality assertions, reuse), the live grid with the step editor and code drawer, and the applied
// steps on the right.
//
// Real behavior:
//  - Apply runs applyRecipe() on the full dataset and creates a real DatasetVersion. If the recipe
//    doesn't fully fold to SQL and no full-data loader exists it refuses instead of saving the sample.
//  - "full" preview counts rows first and only loads the whole table when it fits in the browser.
//  - Suggest cleanup profiles the source and proposes qualityIssues.ts's fixes (quickFix.ts steps).
//  - Quality assertions are the dataset's saved schema-editor constraints, checked live against the
//    transformed preview.
//  - Parameters: named values step settings bind to as {{name}}; resolved before preview, SQL
//    folding and Apply. Defaults travel with the template, this run's values land on the version.
//  - Save as template stores the recipe as a transformRecipe asset; "Start from template" loads one
//    back with its parameters. Copy exports the resolved pandas / SQL.
// Not built (omitted): scheduling ("on upstream change") and the ML ribbon group with fit-on-train
// — those live in PrepFlow, not DataHub.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
// Every transform registers itself when its module loads. The ribbon is built from that registry, and PrepFlow and the pipeline steps were the
// only things loading them, so in a session that had only opened Data Hub the ribbon held just the one or two transforms something else
// happened to import. The window loads them itself.
import "@/lib/ml/preprocessing/transforms/index";
import { PipelineRunner } from "@/lib/ml/preprocessing/pipeline";
import { defaultParams, getTransform } from "@/lib/ml/preprocessing/registry";
import { isTransformOnSurface } from "@/lib/ml/preprocessing/surfaces";
import { stepTitle } from "@/lib/dataHub/transform/stepNames";
import { dfToRecords, type CellValue, type DataFrame, type PreprocessingPipeline } from "@/lib/ml/preprocessing/types";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { useTransformSession, getSecondaryDatasetId, resolveSecondaryInputs } from "@/lib/dataHub/transform/useTransformSession";
import { pipelineFromSpecs, type StepSpec } from "@/lib/dataHub/transform/session";
import { applyRecipe } from "@/lib/dataHub/transform/apply";
import { withColumnFormats } from "@/lib/dataHub/transform/columnFormats";
import { loadDatasetSource } from "@/lib/dataHub/transform/loadDatasetSource";
import { listRecipesForProject, saveTransformRecipe, type TransformRecipeRecord } from "@/lib/dataHub/transform/recipeStore";
import { refreshUsedRecipes } from "@/lib/dataHub/transform/usedRecipes";
import { extractReferences } from "@/lib/dataHub/transform/parameters";
import { profileDataset } from "@/lib/dataHub/profile";
import { detectQualityIssues, type QualityIssue } from "@/lib/dataHub/profile/qualityIssues";
import { seedStepsForIssue } from "@/lib/dataHub/profile/quickFix";
import { checkConstraintsJs, describeConstraint } from "@/lib/dataHub/schema/constraints";
import type { DataHubCell } from "@/lib/dataHub/types";
import { dataFrameSource } from "@/components/studio/grid/adapters/dataFrameSource";
import { DataGrid } from "@/components/studio/grid/DataGrid";
import { transformGridMenu } from "./gridMenu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { parseClipboardText } from "@/components/studio/grid/selection";
import { planPaste, SPECIAL_KINDS, findSpecialCells, nextSpecialCell, pasteSpecialBlock, quickAnalysis, type GridShortcut, type PasteSpecialOptions, type QuickAnalysis, type SpecialKind } from "@/components/studio/grid/special";
import { quickChartWidget, withQuickChart } from "@/components/studio/grid/quickChart";
import { loadDashboardDocument, saveDashboardDocument } from "@/lib/dashboard-store";
import { QuickAnalysisDialog } from "./QuickAnalysisDialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CommentThreadsView } from "../../collab/CommentThreadsView";
import { PrintDialog } from "../../grid/PrintDialog";
import { ColumnUsageDialog } from "./ColumnUsageDialog";
import { recordActivity } from "@/lib/governance/activity";
import { GovernancePopover } from "../../governance/GovernancePopover";
import { ViewAsSelect } from "../../governance/ViewAsSelect";
import { useViewAs } from "../../governance/useViewAs";
import { applyMasks } from "@/lib/governance/masking";
import type { ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";
import { useComments } from "../../collab/useComments";
import { ChangesDialog } from "./ChangesDialog";
import { EntryRulesDialog } from "./EntryRulesDialog";
import { decideEntry, entryChoices, entryRulesFromConstraints, inputMessageFor, type EntryRule } from "@/lib/dataHub/schema/entryRules";
import { GridViewPanel } from "./GridViewPanel";
import { withNewRow } from "@/components/studio/grid/growSource";
import { applyGridView, loadViews, saveViews, slicerPredicates, withSavedView, type GridSlicer, type GridView } from "@/components/studio/grid/views";
import type { GridPredicate, GridSortKey } from "@/components/studio/grid/types";
import { changeLog } from "@/lib/dataHub/transform/changeLog";
import { Callout, FieldLabel, HubButton, HubScreen, HubTopBar, Panel, SectionLabel, Segmented, Spacer } from "../ui/hub";
import { repointRecipe, suggestedMapping, type SourceMismatch } from "@/lib/dataHub/transform/replaceSource";
import { formatCompact } from "../ui/format";
import { ADD_TRANSFORM_STEP_EVENT } from "../DataHubCommandPalette";
import { TransformRibbon } from "./TransformRibbon";
import { ColumnFromExamples, EXAMPLE_ROWS } from "./ColumnFromExamples";
import { ColumnMenu } from "./ColumnMenu";
import { ColumnTypeMenu } from "./ColumnTypeMenu";
import { addRowsEdit, autoSumEdit, repeatLastStepEdit, changeTypeEdit, editCellEdit, editCellsEdit, moveColumnEdit, pendingCellEdits, filterConditionEdit, filterValuesEdit, removeColumnEdit, renameColumnEdit, replaceValuesEdit, sortEdit, clearColumnFilterEdits, filteredColumns, type StepEdit, type StepRemoval } from "@/lib/dataHub/transform/columnActions";
import { loadDistinctValues } from "@/lib/dataHub/transform/distinctValues";
import { loadDayCounts } from "@/lib/dataHub/transform/dateTree";
import { castSpecsFor, detectColumnTypes } from "@/lib/dataHub/transform/detectTypes";
import { RIBBON_PRESETS } from "@/lib/dataHub/transform/ribbonPresets";
import { parseCellText, pickRowKeyColumn } from "@/lib/dataHub/transform/cellInput";
import { AppliedStepsList } from "./AppliedStepsList";
import { StepNotes } from "./StepNotes";
import { DEFAULT_VIEW, clampFrozen, columnDistributions, columnQualities, withView, type ViewOptions } from "@/lib/dataHub/transform/viewOptions";
import { fillFromSelection } from "@/lib/dataHub/transform/selectionParams";
import { StepInspector } from "./StepInspector";
import { CodeDrawer } from "./CodeDrawer";
import { Splitter } from "./Splitter";
import { useTransformLayout } from "./transformLayout";
import { ParametersPanel } from "./ParametersPanel";
import { MeasuresPanel } from "./MeasuresPanel";

const FULL_PREVIEW_MAX_ROWS = 200_000;

// Panel sizes, in pixels: a side rail is never dragged narrower than RAIL_MIN; the step editor never shorter than STEP_EDITOR_MIN (its heading and a line); and whatever the
// panels under the table are dragged to, the table keeps GRID_MIN.
const RAIL_MIN = 180;
const STEP_EDITOR_MIN = 64;
const GRID_MIN = 140;

export interface TransformWindowProps {
  recipeId: string;
  projectId: string;
  datasetId: string;
  baseVersionId: string;
  /** A LIMIT-10000 sample already materialized as a DataFrame. */
  baseSampleDf: DataFrame;
  /** FROM-clause reference for the full source — used for folding and as Apply's real source. */
  baseTableSql: string;
  engine: EngineHandle;
  /** Materializes the full dataset for Apply's JS fallback (and the "full" preview). */
  loadFullDataFrame?: () => Promise<DataFrame>;
  /** Steps to pre-populate the session with ("Fix in Transform"). Read once at mount. */
  initialSteps?: StepSpec[];
  onClose: () => void;
  onApplied?: (version: DatasetVersion) => void;
}

type ApplyState = { status: "idle" } | { status: "applying" } | { status: "done" } | { status: "error"; message: string };
type FullPreviewState = { status: "idle" } | { status: "loading" } | { status: "ready"; df: DataFrame } | { status: "error"; message: string };
type Suggestion = { key: string; label: string; steps: StepSpec[] };

function issueLabel(issue: QualityIssue): string {
  switch (issue.kind) {
    case "outliers":
      return `Filter ${issue.count.toLocaleString()} outlier${issue.count === 1 ? "" : "s"} in ${issue.column}`;
    case "outliers-iqr":
      return `Remove ${issue.count.toLocaleString()} IQR outlier${issue.count === 1 ? "" : "s"} in ${issue.column}`;
    case "constant-column":
      return `Drop constant column ${issue.column}`;
    case "mixed-type":
      return `Cast ${issue.column} to a number (${issue.count.toLocaleString()} non-numeric)`;
    case "duplicate-rows":
      return `Remove ${issue.count.toLocaleString()} duplicate row${issue.count === 1 ? "" : "s"}`;
  }
}

function dataFrameRows(df: DataFrame): DataHubCell[][] {
  const rows: DataHubCell[][] = [];
  for (let i = 0; i < df.rowCount; i++) rows.push(df.columns.map((c) => c.values[i] as DataHubCell));
  return rows;
}

export function TransformWindow({
  recipeId,
  projectId,
  datasetId,
  baseVersionId,
  baseSampleDf,
  baseTableSql,
  engine,
  loadFullDataFrame,
  initialSteps,
  onClose,
  onApplied,
}: TransformWindowProps) {
  const dataset = useDatasetStore((s) => s.datasets[datasetId]);
  const baseVersion = useDatasetStore((s) => s.versions[baseVersionId]);

  const initialPipeline = useMemo(() => (initialSteps && initialSteps.length > 0 ? pipelineFromSpecs(initialSteps) : undefined), [initialSteps]);
  const resolveDatasetIdByName = useCallback((name: string): string | null => {
    const match = Object.values(useDatasetStore.getState().datasets).find((d) => d.name.toLowerCase() === name.toLowerCase());
    return match?.id ?? null;
  }, []);

  const [previewMode, setPreviewModeLocal] = useState<"sample" | "full">("sample");
  const [fullPreview, setFullPreview] = useState<FullPreviewState>({ status: "idle" });
  // The formats the version being transformed already has (currency, percentage…) ride along on the rows, so the grid shows
  // them from the first moment and they are still there after the next Apply.
  const baseFormats = baseVersion?.columnFormats;
  const sampleWithFormats = useMemo(() => withColumnFormats(baseSampleDf, baseFormats), [baseSampleDf, baseFormats]);
  const fullWithFormats = useMemo(() => (fullPreview.status === "ready" ? withColumnFormats(fullPreview.df, baseFormats) : null), [fullPreview, baseFormats]);
  const previewBaseDf = previewMode === "full" && fullWithFormats ? fullWithFormats : sampleWithFormats;

  const {
    session,
    previewDf,
    previewError,
    isPreviewLoading,
    previewFailedStepId,
    previewFailedError,
    previewStepNotes,
    folding,
    pandas,
    resolvedPipeline,
    parameterValues,
    parameterIssues,
    setParameters,
    setParameterValue,
    loadTemplate,
    addStep,
    addSteps: appendSteps,
    replaceSteps,
    removeStep,
    removeStepsFrom,
    renameStep,
    moveStep,
    toggleStepEnabled,
    updateStepParams,
    setPreviewAtStep,
    setPreviewMode,
    refreshPreview,
    undo,
    redo,
    canUndo,
    canRedo,
  } = useTransformSession({ recipeId, datasetId, baseVersionId, pipeline: initialPipeline }, previewBaseDf, baseTableSql, projectId, engine);

  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [commandNote, setCommandNote] = useState<{ tone: "success" | "warn"; text: string } | null>(null);
  const canAddTool = useCallback((transformId: string) => {
    if (isTransformOnSurface(transformId, "dataHub")) return true;
    setCommandNote({ tone: "warn", text: "This preprocessing tool belongs in PrepFlow. Transform is for table and column editing." });
    return false;
  }, []);
  const addSteps = useCallback((specs: StepSpec[]) => {
    if (specs.every(spec => canAddTool(spec.transformId))) appendSteps(specs);
  }, [canAddTool, appendSteps]);
  // A tool opens as a draft: its settings are filled in against a live preview, and the step only stays if the person chooses "Add step".
  // Cancel removes it again, so nothing is left behind by clicking a tool to look at it.
  const [draftStepId, setDraftStepId] = useState<string | null>(null);
  // "Insert a step after this one" (from a step's menu): the next step added goes after that one instead of at the end.
  const [insertAfter, setInsertAfter] = useState<number | null>(null);
  const addDraftStep = useCallback(
    (transformId: string, params: Record<string, unknown>) => {
      if (!canAddTool(transformId)) return;
      const atIndex = insertAfter === null ? undefined : insertAfter + 1;
      const id = addStep(transformId, params, atIndex === undefined ? undefined : { atIndex });
      if (atIndex !== undefined) {
        setInsertAfter(null);
        setPreviewAtStep(atIndex);
      }
      setSelectedStepId(id);
      setDraftStepId(id);
    },
    [addStep, insertAfter, setPreviewAtStep, canAddTool],
  );
  const [applyState, setApplyState] = useState<ApplyState>({ status: "idle" });
  const [templateState, setTemplateState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [templateName, setTemplateName] = useState("");
  const [templates, setTemplates] = useState<TransformRecipeRecord[] | null>(null);
  // A template made on another table: its steps read columns this table may not have, so the person says which column is meant before the steps are loaded.
  const [pendingTemplate, setPendingTemplate] = useState<{ record: TransformRecipeRecord; report: SourceMismatch; mapping: Record<string, string> } | null>(null);
  const [copied, setCopied] = useState<"py" | "sql" | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);

  // ── Column header actions. Each is applied as a step: it extends the step before it when that is the same kind of change, else adds one.
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const applyEdit = useCallback(
    (edit: StepEdit | StepRemoval) => {
      if (edit.kind === "remove") {
        removeStep(edit.stepId);
        setSelectedStepId((current) => (current === edit.stepId ? null : current));
        setDraftStepId((current) => (current === edit.stepId ? null : current));
        return;
      }
      if (edit.kind === "add") {
        if (!canAddTool(edit.transformId)) return;
        const atIndex = insertAfter === null ? undefined : insertAfter + 1;
        setSelectedStepId(addStep(edit.transformId, edit.params, atIndex === undefined ? undefined : { atIndex }));
        if (atIndex !== undefined) {
          setInsertAfter(null);
          setPreviewAtStep(atIndex);
        }
      } else {
        updateStepParams(edit.stepId, edit.params);
        setSelectedStepId(edit.stepId);
      }
      setDraftStepId(null);
    },
    [addStep, updateStepParams, removeStep, insertAfter, setPreviewAtStep, canAddTool],
  );

  // Panel sizes the person dragged to (the left and right rails, the step editor, the code panel), remembered in this browser; a panel without one sizes itself.
  const [layout, setLayout] = useTransformLayout();
  const leftRailRef = useRef<HTMLElement>(null);
  const rightRailRef = useRef<HTMLElement>(null);
  const centerRef = useRef<HTMLDivElement>(null);
  const stepEditorRef = useRef<HTMLDivElement>(null);
  const codePanelRef = useRef<HTMLDivElement>(null);
  const columnHeight = () => centerRef.current?.clientHeight ?? 700;
  // A rail never takes more than 40% of the window, so the table keeps the rest.
  const railMax = () => Math.max(RAIL_MIN, Math.min(520, Math.round((typeof window === "undefined" ? 1200 : window.innerWidth) * 0.4)));

  // The columns selected in the grid (by their headers, or the columns of the cells selected). A tool picked in the ribbon takes them as its input.
  const [selectedColumns, setSelectedColumns] = useState<string[]>([]);
  const addToolStep = useCallback(
    (transformId: string, params: Record<string, unknown>) => {
      const filled = fillFromSelection(getTransform(transformId), params, selectedColumns);
      if (filled.instant) applyEdit({ kind: "add", transformId, params: filled.params });
      else addDraftStep(transformId, filled.params);
    },
    [selectedColumns, applyEdit, addDraftStep],
  );

  // Ctrl+H: Find and replace, over the selected columns (or every text column when none is selected). Opens the tool's form with them filled in.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "h") return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      e.preventDefault();
      addToolStep("find-replace", defaultParams("find-replace"));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [addToolStep]);

  // What a ribbon command that is not a tool has to say (Detect data types found nothing; it made a step).
  const [examplesOpen, setExamplesOpen] = useState(false);

  // Steps picked from the ⌘K palette while this window is open.
  useEffect(() => {
    const onAdd = (e: Event) => {
      const transformId = (e as CustomEvent<{ transformId?: string }>).detail?.transformId;
      if (transformId) addDraftStep(transformId, defaultParams(transformId));
    };
    window.addEventListener(ADD_TRANSFORM_STEP_EVENT, onAdd);
    return () => window.removeEventListener(ADD_TRANSFORM_STEP_EVENT, onAdd);
  }, [addDraftStep]);

  // Ctrl+Z goes back a change to the steps, Ctrl+Y or Ctrl+Shift+Z forward again. Inside a text box Ctrl+Z belongs to the box (it undoes typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (key === "y" || (key === "z" && e.shiftKey)) {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  const fullyFoldsToSql = folding.sql !== null && folding.blockedAtStepId === null;

  // The table as it is at the end of the recipe, as SQL — so a column's list of values is counted over every row, not the 10,000 of the preview.
  // Not available while an earlier step is being looked at, or when a step can't run as SQL; the list then reads the preview's rows and says so.
  const atEnd = session.previewAtStep === null || session.previewAtStep >= session.pipeline.steps.length - 1;
  const columnValuesSql = !atEnd ? null : fullyFoldsToSql ? folding.sql : session.pipeline.steps.every((st) => !st.enabled) ? `SELECT * FROM ${baseTableSql}` : null;

  const switchPreviewMode = async (mode: "sample" | "full") => {
    if (mode === "sample") {
      setPreviewModeLocal("sample");
      setPreviewMode("sample");
      return;
    }
    if (fullPreview.status === "ready") {
      setPreviewModeLocal("full");
      setPreviewMode("full");
      return;
    }
    if (!loadFullDataFrame) {
      setFullPreview({ status: "error", message: "A full preview isn't available for this source." });
      return;
    }
    setFullPreview({ status: "loading" });
    try {
      const countResult = await engine.query(`SELECT COUNT(*) FROM ${baseTableSql}`);
      const total = Number(countResult.rows[0]?.[0] ?? 0);
      if (total > FULL_PREVIEW_MAX_ROWS) {
        setFullPreview({ status: "error", message: `${total.toLocaleString()} rows is too many to preview in the browser. The sample stays on. Apply still runs on every row.` });
        return;
      }
      setFullPreview({ status: "ready", df: await loadFullDataFrame() });
      setPreviewModeLocal("full");
      setPreviewMode("full");
    } catch (err) {
      setFullPreview({ status: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleApply = async () => {
    if (parameterIssues.length > 0) {
      setApplyState({ status: "error", message: `${parameterIssues[0].message} Set it in Parameters on the left, then apply again.` });
      return;
    }
    if (!fullyFoldsToSql && !loadFullDataFrame) {
      setApplyState({
        status: "error",
        message:
          folding.blockedAtStepId !== null
            ? `A step can't run in SQL yet (blocked at "${folding.blockedAtStepId}") and there's no full-data loader, applying would only transform the ${session.sampleRows.toLocaleString()}-row sample.`
            : "This recipe has no steps yet, add at least one from the ribbon.",
      });
      return;
    }
    setApplyState({ status: "applying" });
    try {
      const loadSecondaryDataFrames: Record<string, () => Promise<DataFrame>> = {};
      for (const step of session.pipeline.steps) {
        if (!step.enabled) continue;
        const secondaryId = getSecondaryDatasetId(step);
        if (!secondaryId) continue;
        loadSecondaryDataFrames[step.id] = async () => {
          const source = await loadDatasetSource(projectId, secondaryId, engine, session.sampleRows);
          if (!source) throw new Error(`Couldn't load the secondary dataset for "${step.label ?? step.transformId}".`);
          return source.loadFull();
        };
      }
      // A step that follows the newest saved copy of its recipe runs that copy.
      const followed = await refreshUsedRecipes(session.pipeline.steps, projectId).catch(() => session.pipeline.steps);
      const result = await applyRecipe({
        projectId,
        datasetId,
        pipeline: followed === session.pipeline.steps ? session.pipeline : { ...session.pipeline, steps: followed },
        parameterValues: session.parameterValues,
        engine,
        baseTableSql,
        loadBaseDataFrame: loadFullDataFrame ?? (async () => baseSampleDf),
        loadSecondaryDataFrames,
      });
      if (!result.ok) {
        setApplyState({
          status: "error",
          message:
            result.reason === "too-many-rows-for-js-fallback"
              ? `Too large to run without folding (${result.rowCount.toLocaleString()} rows, limit ${result.maxRows.toLocaleString()}), reorder or simplify so more steps fold to SQL.`
              : result.message,
        });
        return;
      }
      setApplyState({ status: "done" });
      onApplied?.(result.version);
    } catch (err) {
      setApplyState({ status: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };

  const runSuggestions = async () => {
    setSuggesting(true);
    setSuggestError(null);
    try {
      const probe = await engine.query(`SELECT * FROM ${baseTableSql} LIMIT 0`);
      const source = { kind: "duckdb" as const, engine, tableSql: baseTableSql, columns: probe.columns };
      const profiles = await profileDataset(source);
      const issues = await detectQualityIssues(source, profiles);
      setSuggestions(
        issues
          .map((issue, i) => ({
            key: `${issue.kind}-${"column" in issue ? issue.column : i}`,
            label: issueLabel(issue),
            steps: seedStepsForIssue(issue, "column" in issue ? profiles.find((p) => p.header === issue.column) : undefined),
          }))
          .filter((s) => s.steps.length > 0),
      );
    } catch (err) {
      setSuggestError(err instanceof Error ? err.message : String(err));
    } finally {
      setSuggesting(false);
    }
  };

  const saveTemplate = async () => {
    setTemplateState("saving");
    try {
      const name = templateName.trim() || (session.pipeline.name !== "Untitled recipe" ? session.pipeline.name : `${datasetName} cleanup`);
      await saveTransformRecipe({ projectId, datasetId, baseVersionId, pipeline: { ...session.pipeline, name, fittedStates: {} } });
      setTemplateState("saved");
      setTemplates(null);
    } catch {
      setTemplateState("error");
    }
  };

  const openTemplates = async () => {
    const all = await listRecipesForProject(projectId).catch(() => [] as TransformRecipeRecord[]);
    // The same template applied many times is stored once per version; list each distinct one once.
    const seen = new Set<string>();
    const distinct = all
      .sort((a, b) => b.createdAt - a.createdAt)
      .filter((r) => r.pipeline.steps.length > 0 && !seen.has(r.hash) && seen.add(r.hash));
    setTemplates(distinct);
  };

  const copyCode = (kind: "py" | "sql") => {
    const text = kind === "py" ? pandas.code : folding.sql;
    if (!text) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(kind);
      setTimeout(() => setCopied(null), 1500);
    });
  };

  // Columns available to configure the selected step = the data going INTO it, not its output.
  const selectedStepIndex = session.pipeline.steps.findIndex((s) => s.id === selectedStepId);
  const [asyncStepInputDf, setAsyncStepInputDf] = useState<DataFrame | null>(null);
  useEffect(() => {
    if (selectedStepIndex <= 0) return;
    let cancelled = false;
    const prefix = resolvedPipeline.steps.slice(0, selectedStepIndex);
    const prefixPipeline: PreprocessingPipeline = { ...resolvedPipeline, steps: prefix };
    // A join or append before this step needs its second table, or the step would be set up against columns the join has since added.
    resolveSecondaryInputs(prefix, projectId, engine, session.sampleRows)
      .then((secondaryInputs) => (cancelled ? undefined : PipelineRunner.fitTransform(prefixPipeline, previewBaseDf, { secondaryInputs })))
      .then((result) => !cancelled && result && setAsyncStepInputDf(result.df))
      .catch(() => !cancelled && setAsyncStepInputDf(null));
    return () => {
      cancelled = true;
    };
  }, [selectedStepIndex, resolvedPipeline, previewBaseDf, projectId, engine, session.sampleRows]);
  const stepInputDf = selectedStepIndex > 0 ? (asyncStepInputDf ?? previewBaseDf) : previewBaseDf;

  // A fresh source id per distinct preview DataFrame — dataFrameSource caches by id.
  const activeDf = previewDf ?? previewBaseDf;
  // The rows the saved measures are worked out on in the rail: the preview as it is at this step.
  const measureRows = useMemo(() => dfToRecords(activeDf), [activeDf]);
  // The ribbon's presets (Keep top rows, Round up, ...), gathered by the group of the tab they sit in.
  const presetGroups = useMemo(() => {
    const groups: { tabId: string; caption: string; presets: (typeof RIBBON_PRESETS)[number][] }[] = [];
    for (const preset of RIBBON_PRESETS) {
      const group = groups.find((g) => g.tabId === preset.tabId && g.caption === preset.caption);
      if (group) group.presets.push(preset);
      else groups.push({ tabId: preset.tabId, caption: preset.caption, presets: [preset] });
    }
    return groups;
  }, []);

  const detectDataTypes = useCallback(() => {
    const found = detectColumnTypes(activeDf);
    if (found.length === 0) {
      setCommandNote({ tone: "warn", text: "No text column here holds only numbers, dates or yes/no words, so there is nothing to change." });
      return;
    }
    const words: Record<string, string> = { int64: "whole number", float64: "number", boolean: "yes/no", datetime: "date", string: "text", date: "date", time: "time", duration: "duration", currency: "currency", percentage: "percentage" };
    applyEdit({ kind: "add", transformId: "cast-type", params: { columns: castSpecsFor(found) } });
    setCommandNote({ tone: "success", text: `Added a Data type step: ${found.map((d) => `${d.column} → ${words[d.to]}`).join(", ")}.` });
  }, [activeDf, applyEdit]);
  const [gridTracked, setGridTracked] = useState({ id: 0, df: activeDf });
  let gridId = gridTracked.id;
  if (gridTracked.df !== activeDf) {
    gridId = gridTracked.id + 1;
    setGridTracked({ id: gridId, df: activeDf });
  }
  // looking as a role: the columns a masking rule hides from it are masked in what the grid shows (the table itself is not touched)
  const { role: viewAsRole, rules: maskRules } = useViewAs([datasetId]);
  const shownDf = useMemo(() => (maskRules[datasetId] ? applyMasks(activeDf, maskRules[datasetId], viewAsRole).df : activeDf), [activeDf, maskRules, datasetId, viewAsRole]);
  const baseGridSource = useMemo(() => dataFrameSource(`transform-preview-${gridId}${shownDf === activeDf ? "" : `-as-${viewAsRole}`}`, shownDf), [gridId, shownDf, activeDf, viewAsRole]);
  // How the grid is drawn (the View tab): the first columns held in place, and a bar of how full each column is. The data and its pages are the same.
  const [view, setView] = useState<ViewOptions>(DEFAULT_VIEW);
  const qualities = useMemo(() => (view.quality ? columnQualities(activeDf) : null), [view.quality, activeDf]);
  const frozen = clampFrozen(view.frozen, activeDf.columns.length);
  const filtered = useMemo(() => filteredColumns(session.pipeline.steps), [session.pipeline.steps]);
  const distributions = useMemo(() => (view.distribution ? columnDistributions(activeDf) : null), [view.distribution, activeDf]);
  const gridSource = useMemo(
    () => (frozen === 0 && !qualities && !distributions ? baseGridSource : { ...baseGridSource, columns: withView(baseGridSource.columns, frozen, qualities, distributions) }),
    [baseGridSource, frozen, qualities, distributions],
  );

  // ── My view: slicers, a filter and a sort laid over the grid without touching the recipe, and views kept in this browser (components/studio/grid/views.ts)
  const [slicers, setSlicers] = useState<GridSlicer[]>([]);
  const [viewFilters, setViewFilters] = useState<GridPredicate[]>([]);
  const [viewSort, setViewSort] = useState<GridSortKey[]>([]);
  const [savedViews, setSavedViews] = useState<GridView[]>([]);
  const [changesOpen, setChangesOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [usageColumn, setUsageColumn] = useState<string | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the views of a table are read from this browser when the table opens
    setSavedViews(loadViews(datasetId, typeof localStorage === "undefined" ? null : localStorage));
  }, [datasetId]);
  const viewed = useMemo(() => applyGridView(gridSource, { filters: [...viewFilters, ...slicerPredicates(slicers)], sort: viewSort }), [gridSource, viewFilters, slicers, viewSort]);
  // a table grows as rows are typed below it, unless a view changes which row is which
  const canGrow = atEnd && !viewed.active;
  const shownSource = useMemo(() => (canGrow ? withNewRow(viewed.source) : viewed.source), [canGrow, viewed.source]);
  const changeEntries = useMemo(() => (changesOpen ? changeLog(session.pipeline.steps) : []), [changesOpen, session.pipeline.steps]);

  // ── Editing cells. An edit changes only that cell (Excel's way); changing every matching value is offered afterwards, never done on its own.
  const [cellHint, setCellHint] = useState<{ column: string; from: CellValue; to: CellValue; others: number; canChangeAll: boolean } | null>(null);
  // A row can be found again by an id column when the rows in hand are the whole table. A sample's "unique" column may repeat beyond it.
  const rowsAreWholeTable = previewMode === "full" || (baseVersion?.stats.rowCount != null && baseVersion.stats.rowCount <= baseSampleDf.rowCount);
  const rowKeyColumn = useMemo(() => pickRowKeyColumn(activeDf, rowsAreWholeTable), [activeDf, rowsAreWholeTable]);
  const editedCells = useMemo(() => {
    if (!atEnd) return undefined;
    const edits = pendingCellEdits(session.pipeline.steps);
    if (edits.length === 0) return undefined;
    const marked = new Map<string, string>();
    for (const e of edits) {
      let row = e.row;
      const keyColumn = e.key ? activeDf.columns.find((c) => c.name === e.key!.column) : undefined;
      if (e.key && keyColumn) row = keyColumn.values.findIndex((v) => String(v) === String(e.key!.value));
      if (row >= 0) marked.set(`${row}:${e.column}`, e.from === null || e.from === undefined || e.from === "" ? "Edited by hand. It was empty." : `Edited by hand. It was “${String(e.from)}”.`);
    }
    return marked;
  }, [atEnd, session.pipeline.steps, activeDf]);

  // Notes and comments on cells (lib/collab/comments.ts): a cell is named by the value of the table's id column when it has one, so a comment stays with its row when the rows are sorted.
  const { store: commentStore } = useComments();
  const [commentCell, setCommentCell] = useState<{ row: number; columnKey: string } | null>(null);
  const rowNameOf = useCallback((row: number): string => {
    const keyed = rowKeyColumn ? activeDf.columns.find((c) => c.name === rowKeyColumn) : undefined;
    return keyed ? String(keyed.values[row] ?? row) : String(row);
  }, [rowKeyColumn, activeDf]);
  const cellNotes = useMemo(() => {
    const threads = commentStore.threads.filter((t) => t.target.kind === "cell" && t.target.dataset === datasetId);
    if (threads.length === 0) return undefined;
    const keyed = rowKeyColumn ? activeDf.columns.find((c) => c.name === rowKeyColumn) : undefined;
    const marked = new Map<string, string>();
    for (const t of threads) {
      const cell = t.target;
      if (cell.kind !== "cell") continue;
      const row = keyed ? keyed.values.findIndex((v) => String(v) === cell.row) : Number(cell.row);
      if (!(row >= 0)) continue;
      const first = t.messages[0];
      marked.set(`${row}:${cell.column}`, `${first.author}: ${first.text}${t.messages.length > 1 ? ` (+${t.messages.length - 1} more)` : ""}`);
    }
    return marked;
  }, [commentStore, datasetId, rowKeyColumn, activeDf]);

  // Rules for what may be typed in a cell (lib/dataHub/schema/entryRules.ts): the dataset's own constraints, and the rules kept in this browser.
  const [localRules, setLocalRules] = useState<EntryRule[]>([]);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [pendingEntry, setPendingEntry] = useState<{ row: number; columnName: string; text: string; message: string; title?: string } | null>(null);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the entry rules of a table are read from this browser when the table opens
      setLocalRules(JSON.parse(localStorage.getItem(`dlway:entry-rules:${datasetId}`) ?? "[]") as EntryRule[]);
    } catch {
      setLocalRules([]);
    }
  }, [datasetId]);
  const fixedRules = useMemo(() => entryRulesFromConstraints(dataset?.constraints?.list ?? []), [dataset?.constraints]);
  const entryRules = useMemo(() => [...fixedRules, ...localRules], [fixedRules, localRules]);
  const rowRecord = (row: number): Record<string, CellValue> => Object.fromEntries(activeDf.columns.map((c) => [c.name, (c.values[row] ?? null) as CellValue]));
  const commitCellEdit = (row: number, columnName: string, text: string, confirmed = false): string | null => {
    const column = activeDf.columns.find((c) => c.name === columnName);
    if (!column) return "That column isn't in the data any more.";
    if (!atEnd) return "Edit cells at the last step. The step you are looking at is not the table the edit would be applied to.";
    // the rules for this column decide first: stop refuses, a warning asks, information takes the value and says so
    const outcome = confirmed ? ({ action: "accept", message: null } as const) : decideEntry(entryRules, columnName, text, row < activeDf.rowCount ? rowRecord(row) : {}, activeDf);
    if (outcome.action === "refuse") return outcome.message;
    if (outcome.action === "confirm") {
      setPendingEntry({ row, columnName, text, message: outcome.message, title: outcome.title });
      return null;
    }
    if (outcome.action === "inform") setGridNotice(outcome.message);
    // typed in the empty row below the table: a new row
    if (row >= activeDf.rowCount) {
      if (text.trim() === "") return null;
      const added = parseCellText(text, column.type, columnName);
      if (!added.ok) return added.message;
      applyEdit(addRowsEdit(session.pipeline.steps, [{ values: { [columnName]: added.value } }]));
      return null;
    }
    const parsed = parseCellText(text, column.type, columnName);
    if (!parsed.ok) return parsed.message;
    const from = (column.values[row] ?? null) as CellValue;
    const blank = (v: CellValue) => v === null || v === "";
    if (blank(from) ? blank(parsed.value) : String(from) === String(parsed.value)) return null; // nothing changed
    const keyColumn = rowKeyColumn ? activeDf.columns.find((c) => c.name === rowKeyColumn) : undefined;
    const key = keyColumn ? { column: keyColumn.name, value: (keyColumn.name === columnName ? from : (keyColumn.values[row] ?? null)) as CellValue } : undefined;
    applyEdit(editCellEdit(session.pipeline.steps, { column: columnName, row, ...(key ? { key } : {}), from, to: parsed.value }));
    const others = blank(from) ? 0 : column.values.filter((v, i) => i !== row && String(v) === String(from)).length;
    setCellHint({ column: columnName, from, to: parsed.value, others, canChangeAll: (column.type === "string" || column.type === "text") && !blank(from) && !blank(parsed.value) });
    return null;
  };

  // The key a cell edit is found again by, from the row in the preview (an id column, when there is one that is unique).
  const keyOfRow = (row: number, columnName: string, from: CellValue) => {
    const keyColumn = rowKeyColumn ? activeDf.columns.find((c) => c.name === rowKeyColumn) : undefined;
    return keyColumn ? { column: keyColumn.name, value: (keyColumn.name === columnName ? from : (keyColumn.values[row] ?? null)) as CellValue } : undefined;
  };
  // Several cells at once (Delete over a selection, a block pasted from Excel): all of them are one "Edited cells" step.
  const commitCells = (changes: { row: number; columnName: string; text: string }[]): string | null => {
    if (!atEnd) return "Edit cells at the last step. The step you are looking at is not the table the edit would be applied to.";
    const edits = [];
    for (const change of changes) {
      const column = activeDf.columns.find((c) => c.name === change.columnName);
      if (!column || change.row < 0 || change.row >= activeDf.rowCount) continue;
      const parsed = parseCellText(change.text, column.type, change.columnName);
      if (!parsed.ok) return `${parsed.message} (${change.columnName}, row ${change.row + 1}). Nothing was changed.`;
      const from = (column.values[change.row] ?? null) as CellValue;
      const blank = (v: CellValue) => v === null || v === "";
      if (blank(from) ? blank(parsed.value) : String(from) === String(parsed.value)) continue;
      const key = keyOfRow(change.row, change.columnName, from);
      edits.push({ column: change.columnName, row: change.row, ...(key ? { key } : {}), from, to: parsed.value });
    }
    if (edits.length === 0) return "Nothing to change: those cells already hold that.";
    applyEdit(editCellsEdit(session.pipeline.steps, edits));
    return null;
  };

  const constraints = useMemo(() => dataset?.constraints?.list ?? [], [dataset]);
  const assertionResults = useMemo(() => {
    if (constraints.length === 0) return [];
    const headers = activeDf.columns.map((c) => c.name);
    return checkConstraintsJs(headers, dataFrameRows(activeDf), constraints);
  }, [constraints, activeDf]);

  const secondaryDatasetIds = [...new Set(session.pipeline.steps.map((s) => getSecondaryDatasetId(s)).filter((id): id is string => !!id))];
  const selectedStep = session.pipeline.steps.find((s) => s.id === selectedStepId) ?? null;
  const nextVersionNumber = (dataset?.versionCount ?? baseVersion?.versionNumber ?? 0) + 1;
  // ── Paste Special, Go To Special, Quick Analysis and the shortcuts a spreadsheet user reaches for (components/studio/grid/special.ts)
  const [goTo, setGoTo] = useState<{ row: number; columnKey: string; token: number } | null>(null);
  const [gridNotice, setGridNotice] = useState<string | null>(null);
  const [quick, setQuick] = useState<QuickAnalysis | null>(null);
  const pasteSpecialAt = async (at: { row: number; columnKey: string }, options: PasteSpecialOptions) => {
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      setGridNotice("The clipboard could not be read. Allow this page to read it, or paste with Ctrl+V.");
      return;
    }
    const clip = parseClipboardText(text);
    if (clip.length === 0) return setGridNotice("The clipboard is empty.");
    const names = activeDf.columns.map((c) => c.name);
    const first = names.indexOf(at.columnKey);
    if (first < 0) return setGridNotice("That column isn't in the data any more.");
    const result = pasteSpecialBlock(clip, (r, c) => activeDf.columns[first + c]?.values[at.row + r], options);
    const changes: { row: number; columnName: string; text: string }[] = [];
    result.cells.forEach((cells, r) => cells.forEach((value, c) => {
      const columnName = names[first + c];
      if (value !== null && columnName !== undefined && at.row + r < activeDf.rowCount) changes.push({ row: at.row + r, columnName, text: value });
    }));
    setGridNotice(commitCells(changes) ?? `Pasted ${changes.length.toLocaleString()} cell${changes.length === 1 ? "" : "s"}${result.unchanged > 0 ? `; ${result.unchanged.toLocaleString()} left as they were` : ""}.`);
  };
  const goToSpecialKind = (kind: SpecialKind) => {
    const calculated = new Set<string>();
    for (const s of session.pipeline.steps) {
      if (!s.enabled) continue;
      if (s.transformId === "derive-column" && typeof s.params.outputName === "string") calculated.add(s.params.outputName);
      if (s.transformId === "conditional-column" && typeof s.params.outputName === "string") calculated.add(s.params.outputName);
    }
    const cells = findSpecialCells(activeDf, kind, { calculatedColumns: calculated });
    const from = goTo ? { row: goTo.row, col: activeDf.columns.findIndex((c) => c.name === goTo.columnKey) } : null;
    const next = nextSpecialCell(cells, from);
    const label = SPECIAL_KINDS.find((k) => k.id === kind)?.label ?? kind;
    if (!next) return setGridNotice(`No cells of this kind: ${label.toLowerCase()}.`);
    setGoTo({ row: next.row, columnKey: activeDf.columns[next.col].name, token: Date.now() });
    setGridNotice(`${cells.length.toLocaleString()} cell${cells.length === 1 ? "" : "s"} of this kind (${label.toLowerCase()}). Press the menu item again for the next one.`);
  };
  const onGridShortcut = (shortcut: GridShortcut, columnKey: string | null) => {
    if (shortcut === "filter") return addDraftStep("filter-rows", { ...defaultParams("filter-rows") });
    if (shortcut === "autosum") {
      const column = activeDf.columns.find((c) => c.name === columnKey);
      return column && (column.type === "int64" || column.type === "float64") ? applyEdit(autoSumEdit(column.name)) : setGridNotice("Select a cell in a column of numbers to total it.");
    }
    const edit = repeatLastStepEdit(session.pipeline.steps);
    return edit ? applyEdit(edit) : setGridNotice("There is no step to repeat.");
  };
  const addQuickChart = (chart: QuickAnalysis["charts"][number]) => {
    const widget = quickChartWidget(chart, datasetId, { x: 20, y: 20 }, () => crypto.randomUUID());
    saveDashboardDocument(withQuickChart(loadDashboardDocument(), widget));
    setGridNotice(`Added “${chart.label}” to the dashboard.`);
  };

  const datasetName = dataset?.name ?? datasetId;
  const rowsShown = activeDf.rowCount;
  const parameterUsage = useMemo(() => {
    const byStepId = new Map(session.pipeline.steps.map((s, i) => [s.id, s.label ?? `step ${i + 1} (${s.transformId})`]));
    return Object.fromEntries(Object.entries(extractReferences(session.pipeline)).map(([name, ids]) => [name, ids.map((id) => byStepId.get(id) ?? id)]));
  }, [session.pipeline]);
  const selectedStepIssues = selectedStep ? parameterIssues.filter((i) => i.stepId === selectedStep.id).map((i) => i.message) : [];
  const draftStep = selectedStep && selectedStep.id === draftStepId ? selectedStep : null;
  // What still has to be filled in before a draft can become a step: the tool's own check (e.g. "Pick a column."), then any bound parameter that has no value.
  const draftProblem = draftStep ? (getTransform(draftStep.transformId)?.validateParams?.(draftStep.params as never) ?? selectedStepIssues[0] ?? null) : null;
  const cancelDraft = () => {
    if (!draftStepId) return;
    removeStep(draftStepId);
    setSelectedStepId(null);
    setDraftStepId(null);
  };

  return (
    <HubScreen>
      <HubTopBar
        crumbs={[
          { label: "DataHub", onClick: onClose },
          { label: "Transform", strong: true },
          {
            label: (
              <span className="font-mono text-xs text-primary">
                {datasetName} · v{nextVersionNumber} <span className="text-muted-foreground">draft{baseVersion ? ` · based on v${baseVersion.versionNumber}` : ""}</span>
              </span>
            ),
          },
        ]}
        onClose={onClose}
        closeTitle="Close without applying"
      >
        <Spacer />
        <ViewAsSelect assetIds={[datasetId]} />
        <GovernancePopover assetId={datasetId} name={datasetName} columns={activeDf.columns.map((c) => c.name)} frame={activeDf} onErase={(step, summary) => { applyEdit({ kind: "add", transformId: step.transformId, params: { ...defaultParams(step.transformId), ...step.params } }); void recordActivity(projectId, { kind: "erase", action: summary, target: datasetName }); }} />
        <span className="text-[11.5px] text-muted-foreground">{isPreviewLoading ? "previewing…" : "preview:"}</span>
        <Segmented
          size="sm"
          value={previewMode}
          onChange={(mode) => void switchPreviewMode(mode)}
          options={[
            { value: "sample", label: `${formatCompact(baseSampleDf.rowCount)} sample` },
            { value: "full", label: fullPreview.status === "loading" ? "loading…" : "full", disabled: fullPreview.status === "loading" },
          ]}
        />
        <HubButton variant="ghost" size="sm" disabled={!canUndo} onClick={undo} title="Undo the last change to the steps (Ctrl+Z)" aria-label="Undo">
          ↶ Undo
        </HubButton>
        <HubButton variant="ghost" size="sm" disabled={!canRedo} onClick={redo} title="Do again what Undo took back (Ctrl+Y)" aria-label="Redo">
          ↷ Redo
        </HubButton>
        <HubButton variant="gradient" busy={applyState.status === "applying"} disabled={applyState.status === "applying" || session.pipeline.steps.length === 0} onClick={() => void handleApply()}>
          Apply &amp; save → v{nextVersionNumber}
        </HubButton>
      </HubTopBar>

      {(applyState.status === "done" || applyState.status === "error" || fullPreview.status === "error") && (
        <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/70 px-4 py-2">
          {applyState.status === "done" && <Callout tone="success">Saved a new dataset version.</Callout>}
          {applyState.status === "error" && (
            <Callout
              tone="danger"
              actions={
                <HubButton variant="text" size="xs" className="text-muted-foreground" onClick={() => setApplyState({ status: "idle" })}>
                  dismiss
                </HubButton>
              }
            >
              {applyState.message}
            </Callout>
          )}
          {fullPreview.status === "error" && (
            <Callout
              tone="warn"
              actions={
                <HubButton variant="text" size="xs" className="text-muted-foreground" onClick={() => setFullPreview({ status: "idle" })}>
                  dismiss
                </HubButton>
              }
            >
              {fullPreview.message}
            </Callout>
          )}
        </div>
      )}

      {commandNote && (
        <div className="shrink-0 border-b border-border/70 px-4 py-2">
          <Callout
            tone={commandNote.tone}
            actions={
              <HubButton variant="text" size="xs" className="text-muted-foreground" onClick={() => setCommandNote(null)}>
                dismiss
              </HubButton>
            }
          >
            {commandNote.text}
          </Callout>
        </div>
      )}

      {examplesOpen && (
        <ColumnFromExamples
          open={examplesOpen}
          onOpenChange={setExamplesOpen}
          columns={activeDf.columns.map((c) => c.name)}
          rows={Array.from({ length: Math.min(EXAMPLE_ROWS, activeDf.rowCount) }, (_, i) => Object.fromEntries(activeDf.columns.map((c) => [c.name, c.values[i]])))}
          initialColumns={selectedColumns}
          taken={new Set(activeDf.columns.map((c) => c.name))}
          onAdd={(params) => applyEdit({ kind: "add", transformId: "derive-column", params: { ...defaultParams("derive-column"), ...params } })}
        />
      )}
      <TransformRibbon
        onAddStep={addToolStep}
        commands={[
          ...presetGroups.map((group) => ({
            tabId: group.tabId,
            caption: group.caption,
            commands: group.presets.map((preset) => ({ id: preset.id, label: preset.label, hint: preset.hint, icon: preset.icon, small: true, onRun: () => addToolStep(preset.transformId, { ...defaultParams(preset.transformId), ...preset.params }) })),
          })),
          { tabId: "add-column", caption: "From scratch", commands: [{ id: "column-from-examples", label: "Column from examples", hint: "Type the result you want for a few rows and the tool works out the rule, as a formula", icon: "examples", onRun: () => setExamplesOpen(true) }] },
          { tabId: "home", caption: "Query", commands: [{ id: "refresh-preview", label: "Refresh preview", hint: "Run the preview again from the source: the table you started from, and the second table of a join or append, are read again", icon: "refresh", onRun: refreshPreview }] },
          { tabId: "transform", caption: "Any column", commands: [{ id: "detect-types", label: "Detect data types", hint: "Look at the text columns and turn the ones that hold only numbers, dates or yes/no words into those, in one Data type step", icon: "detect", onRun: detectDataTypes }] },
        ]}
        view={{ options: view, columnCount: activeDf.columns.length, onChange: (patch) => setView((current) => ({ ...current, ...patch })) }}
        right={
          <Popover onOpenChange={(open) => open && suggestions === null && !suggesting && void runSuggestions()}>
            <PopoverTrigger asChild>
              <button type="button" className="flex shrink-0 items-center gap-1.5 rounded-full border border-primary/40 bg-primary/[0.08] px-3 py-[3px] text-[11.5px] font-semibold text-primary hover:bg-primary/15">
               Suggest cleanup
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="flex w-80 flex-col gap-1 p-2">
              <span className="px-1.5 pb-1 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">From a profile of {datasetName}</span>
              {suggesting && <span className="px-1.5 py-2 text-xs text-muted-foreground">Profiling the full table…</span>}
              {suggestError && <span className="px-1.5 py-2 text-xs text-hub-danger">{suggestError}</span>}
              {suggestions?.length === 0 && <span className="px-1.5 py-2 text-xs text-hub-success">✓ No quality issues found.</span>}
              {suggestions?.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => {
                    addSteps(s.steps);
                    setSuggestions((prev) => prev?.filter((x) => x.key !== s.key) ?? null);
                  }}
                  className="rounded-md px-2 py-1.5 text-left text-xs hover:bg-primary/10"
                >
                  ＋ {s.label}
                </button>
              ))}
              {suggestions && suggestions.length > 0 && (
                <button type="button" onClick={() => void runSuggestions()} className="px-2 pt-1 text-left text-[11px] text-muted-foreground hover:text-foreground">
                  re-check
                </button>
              )}
            </PopoverContent>
          </Popover>
        }
      />

      <div className="flex min-h-0 flex-1 items-stretch">
        {/* ── Left rail ── (automatically never narrower than it was designed for; wider windows give it more room, so measures and formulas have space to be read; drag its edge to size it yourself) */}
        <aside ref={leftRailRef} style={layout.left ? { width: layout.left } : undefined} className={cn("flex shrink-0 flex-col gap-[7px] overflow-y-auto border-r border-border/70 p-3", layout.left === undefined && "w-[clamp(230px,20vw,340px)]")}>
          <SectionLabel>Queries</SectionLabel>
          <div className="flex flex-col gap-0.5 text-[12.5px]">
            <span className="truncate rounded-[7px] bg-primary/[0.12] px-2.5 py-[5px] font-semibold text-primary" title={datasetName}>
              {datasetName}
            </span>
            {secondaryDatasetIds.map((id) => (
              <span key={id} className="truncate rounded-[7px] px-2.5 py-[5px] text-muted-foreground" title="Joined / appended in this recipe">
                {useDatasetStore.getState().datasets[id]?.name ?? id}
              </span>
            ))}
          </div>

          <SectionLabel className="mt-1.5" right={parameterIssues.length > 0 ? <span className="text-hub-danger">{parameterIssues.length} to fix</span> : undefined}>
            Parameters
          </SectionLabel>
          <ParametersPanel
            parameters={session.pipeline.parameters ?? []}
            values={parameterValues}
            sessionValues={session.parameterValues}
            usage={parameterUsage}
            columns={baseSampleDf.columns.map((c) => c.name)}
            onChange={setParameters}
            onValueChange={setParameterValue}
          />

          <SectionLabel className="mt-1.5" right="saved on the dataset">
            Measures
          </SectionLabel>
          <MeasuresPanel datasetId={datasetId} columns={activeDf.columns.map((c) => c.name)} rows={measureRows} />

          <SectionLabel className="mt-1.5" right={constraints.length > 0 ? "on preview" : undefined}>
            Quality assertions
          </SectionLabel>
          {constraints.length === 0 ? (
            <span className="text-[11px] leading-normal text-muted-foreground">No constraints, add them in the schema editor and they&apos;re checked here as you transform.</span>
          ) : (
            <div className="flex flex-col gap-1 font-mono text-[11px]">
              {assertionResults.map(({ constraint, count }) => (
                <span
                  key={constraint.id}
                  className={cn("flex items-center justify-between gap-2 rounded-lg border px-2.5 py-[5px]", count > 0 ? "border-hub-warn/40 bg-hub-warn/[0.05]" : "border-border")}
                  title={count > 0 ? `${count.toLocaleString()} rows in the preview violate this` : "Holds on the preview"}
                >
                  <span className="truncate text-foreground/70">{describeConstraint(constraint)}</span>
                  <span className={count > 0 ? "text-hub-warn" : "text-hub-success"}>{count > 0 ? `${formatCompact(count)} ✕` : "✓"}</span>
                </span>
              ))}
            </div>
          )}

          <Panel className="mt-auto flex flex-col gap-[5px] bg-foreground/[0.03] px-[11px] py-2.5">
            <FieldLabel>reuse</FieldLabel>
            <input
              id="transform-template-name"
              aria-label="Template name"
              className="w-full min-w-0 rounded-md border border-border bg-background px-1.5 py-[3px] text-[11.5px] outline-none placeholder:text-muted-foreground/60 focus:border-primary/60"
              placeholder={session.pipeline.name !== "Untitled recipe" ? session.pipeline.name : `${datasetName} cleanup`}
              value={templateName}
              onChange={(e) => {
                setTemplateName(e.target.value);
                if (templateState !== "saving") setTemplateState("idle");
              }}
            />
            <button type="button" disabled={templateState === "saving" || session.pipeline.steps.length === 0} onClick={() => void saveTemplate()} className="text-left text-[11.5px] text-primary hover:underline disabled:opacity-50">
              {templateState === "saved" ? "Saved as template ✓" : templateState === "saving" ? "Saving…" : templateState === "error" ? "Save failed, retry" : "Save as template"}
            </button>
            <Popover onOpenChange={(open) => open && void openTemplates()}>
              <PopoverTrigger asChild>
                <button type="button" className="text-left text-[11.5px] text-primary hover:underline">
                  Start from template…
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" side="right" className="flex w-72 flex-col gap-1 p-2">
                <span className="px-1.5 pb-1 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Templates in this project</span>
                {templates === null && <span className="px-1.5 py-2 text-xs text-muted-foreground">Loading…</span>}
                {templates?.length === 0 && <span className="px-1.5 py-2 text-xs text-muted-foreground">No templates yet. Build a recipe and choose Save as template.</span>}
                {templates && templates.length > 0 && session.pipeline.steps.length > 0 && (
                  <span className="px-1.5 pb-1 text-[11px] text-hub-warn">Picking one replaces the {session.pipeline.steps.length} current step{session.pipeline.steps.length === 1 ? "" : "s"}.</span>
                )}
                {pendingTemplate && (
                  <div className="flex flex-col gap-1.5 rounded-md border border-hub-warn/50 p-2" data-testid="match-columns">
                    <span className="text-xs font-semibold">Match the columns of “{pendingTemplate.record.pipeline.name}”</span>
                    <span className="text-[11px] text-muted-foreground">{datasetName} lacks some columns the steps read. Say which column of {datasetName} each one is.</span>
                    {pendingTemplate.report.missing.map((m) => (
                      <label key={m.column} className="flex items-center gap-1.5 text-[11px]">
                        <span className="w-24 truncate font-mono" title={m.column}>
                          {m.column}
                        </span>
                        →
                        <select
                          aria-label={`Column for ${m.column}`}
                          value={pendingTemplate.mapping[m.column] ?? ""}
                          onChange={(e) => setPendingTemplate((p) => (p ? { ...p, mapping: { ...p.mapping, [m.column]: e.target.value } } : p))}
                          className="min-w-0 flex-1 rounded border border-border bg-background px-1 py-0.5"
                        >
                          <option value="">(keep “{m.column}”)</option>
                          {previewBaseDf.columns.map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                    <div className="flex gap-1.5">
                      <HubButton
                        size="sm"
                        variant="gradient"
                        onClick={() => {
                          const moved = repointRecipe(pendingTemplate.record.pipeline, previewBaseDf, pendingTemplate.mapping);
                          void refreshUsedRecipes(moved.pipeline.steps, projectId).catch(() => moved.pipeline.steps).then((steps) => loadTemplate({ ...moved.pipeline, steps }));
                          setSelectedStepId(null);
                          setTemplateName(pendingTemplate.record.pipeline.name);
                          setPendingTemplate(null);
                        }}
                      >
                        Load with these
                      </HubButton>
                      <HubButton size="sm" variant="ghost" onClick={() => setPendingTemplate(null)}>
                        Cancel
                      </HubButton>
                    </div>
                  </div>
                )}
                {!pendingTemplate && templates?.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      // a template made on this table fits it; one from another table is checked against this one first
                      const report = t.datasetId === datasetId ? null : repointRecipe(t.pipeline, previewBaseDf).report;
                      if (report && report.missing.length > 0) {
                        setPendingTemplate({ record: t, report, mapping: suggestedMapping(report) });
                        return;
                      }
                      void refreshUsedRecipes(t.pipeline.steps, projectId).catch(() => t.pipeline.steps).then((steps) => loadTemplate({ ...t.pipeline, steps }));
                      setSelectedStepId(null);
                      setTemplateName(t.pipeline.name);
                    }}
                    className="flex flex-col rounded-md px-2 py-1.5 text-left hover:bg-primary/10"
                  >
                    <span className="truncate text-xs font-semibold">{t.pipeline.name}</span>
                    <span className="truncate font-mono text-[10.5px] text-muted-foreground">
                      {t.pipeline.steps.length} step{t.pipeline.steps.length === 1 ? "" : "s"}
                      {t.pipeline.parameters?.length ? ` · ${t.pipeline.parameters.map((p) => p.name).join(", ")}` : ""} · from {useDatasetStore.getState().datasets[t.datasetId]?.name ?? "a deleted dataset"}
                    </span>
                  </button>
                ))}
              </PopoverContent>
            </Popover>
            <span className="text-[11.5px] text-muted-foreground">
              Copy:{" "}
              <button type="button" disabled={!pandas.code} onClick={() => copyCode("py")} className="text-foreground/85 hover:text-primary disabled:opacity-40">
                {copied === "py" ? "copied ✓" : ".py"}
              </button>{" "}
              ·{" "}
              <button type="button" disabled={!folding.sql} onClick={() => copyCode("sql")} className="text-foreground/85 hover:text-primary disabled:opacity-40">
                {copied === "sql" ? "copied ✓" : "SQL"}
              </button>
            </span>
          </Panel>
        </aside>
        <Splitter orientation="vertical" label="Resize the left panel" getSize={() => leftRailRef.current?.offsetWidth ?? 260} onSize={(left) => setLayout({ left })} min={RAIL_MIN} max={railMax} onReset={() => setLayout({ left: undefined })} />

        {/* ── Grid, step editor, code ── */}
        <div ref={centerRef} className="flex min-w-0 flex-1 flex-col overflow-y-auto border-r border-border/70">
          {previewError && (
            <div className="shrink-0 px-3.5 pt-2.5">
              <Callout tone="danger">{previewError}</Callout>
            </div>
          )}
          <div className="min-h-[140px] flex-1">
            <DataGrid
              source={shownSource}
              renamingKey={renamingKey}
              onRenameStart={setRenamingKey}
              onRenameEnd={(key, next) => {
                if (renamingKey !== key) return;
                setRenamingKey(null);
                if (next !== null && next.trim() !== "" && next.trim() !== key) applyEdit(renameColumnEdit(session.pipeline.steps, key, next.trim()));
              }}
              onCellEdit={viewed.active ? undefined : commitCellEdit}
              showWhitespace={view.whitespace}
              showQuality={view.quality}
              showDistribution={view.distribution}
              onColumnsSelected={setSelectedColumns}
              onColumnMove={(key, toIndex) => {
                if (!atEnd) return;
                applyEdit(moveColumnEdit(session.pipeline.steps, activeDf.columns.map((c) => c.name), key, toIndex));
              }}
              cellChoices={(row, key) => {
                const rule = entryRules.find((r) => r.column === key && r.kind === "list");
                return rule ? entryChoices(rule, row < activeDf.rowCount ? rowRecord(row) : {}, activeDf) : null;
              }}
              cellMessage={(_row, key) => inputMessageFor(entryRules, key)}
              onShortcut={onGridShortcut}
              goTo={goTo}
              onClearCells={viewed.active ? undefined : (cells) => commitCells(cells.map((c) => ({ row: c.row, columnName: c.columnKey, text: "" })))}
              onPasteBlock={viewed.active ? undefined : (at, block) => {
                const plan = planPaste(block, at, activeDf.columns.map((c) => c.name), activeDf.rowCount);
                if (!plan) return "That column isn't in the data any more.";
                const { changes, outside } = plan;
                // below the last row, the pasted rows are new rows of the table
                const grown: { values: Record<string, CellValue> }[] = [];
                for (const row of plan.grown) {
                  const values: Record<string, CellValue> = {};
                  for (const [name, text] of Object.entries(row)) {
                    const parsed = parseCellText(text, activeDf.columns.find((c) => c.name === name)?.type ?? "string", name);
                    if (parsed.ok && !(parsed.value === null || parsed.value === "")) values[name] = parsed.value;
                  }
                  if (Object.keys(values).length > 0) grown.push({ values });
                }
                const message = commitCells(changes);
                if (message && changes.length > 0) return message;
                if (grown.length > 0) {
                  if (!atEnd) return "Add rows at the last step.";
                  applyEdit(addRowsEdit(session.pipeline.steps, grown));
                }
                return message ?? (outside > 0 ? `${outside.toLocaleString()} cell${outside === 1 ? "" : "s"} fell to the right of the table and were left out.` : grown.length > 0 ? `Added ${grown.length.toLocaleString()} row${grown.length === 1 ? "" : "s"} below the table.` : null);
              }}
              editedCells={editedCells}
              cellNotes={cellNotes}
              contextMenu={(target) => transformGridMenu(target, { comments: setCommentCell, usage: setUsageColumn, steps: session.pipeline.steps, df: activeDf, atEnd, applyEdit, startRename: setRenamingKey, addTool: (transformId, params, instant) => (instant ? applyEdit({ kind: "add", transformId, params: { ...defaultParams(transformId), ...params } }) : addDraftStep(transformId, { ...defaultParams(transformId), ...params })), frozen, setFrozen: (count) => setView((current) => ({ ...current, frozen: count })), columnOrder: activeDf.columns.map((c) => c.name), pasteSpecial: (at, options) => void pasteSpecialAt(at, options), goToSpecial: goToSpecialKind, quickAnalysis: (range) => setQuick(quickAnalysis(activeDf, range)) })}
              columnLead={(col) => <ColumnTypeMenu columnName={col.key} type={col.type} onPick={(target) => applyEdit(changeTypeEdit(session.pipeline.steps, col.key, target))} />}
              columnMenu={(col) => (
                <ColumnMenu
                  columnName={col.key}
                  columnType={col.type}
                  filtered={filtered.has(col.key)}
                  onClearFilter={() => clearColumnFilterEdits(session.pipeline.steps, col.key).forEach(applyEdit)}
                  loadDays={() => loadDayCounts({ engine, selectSql: columnValuesSql, df: activeDf, column: col.key, columnIsDateTime: col.type === "datetime" })}
                  loadValues={(search) => loadDistinctValues({ engine, selectSql: columnValuesSql, df: activeDf, column: col.key, search, numeric: col.type === "float64" || col.type === "int64" })}
                  onSort={(direction) => applyEdit(sortEdit(session.pipeline.steps, col.key, direction))}
                  onKeep={(selection) => applyEdit(filterValuesEdit(session.pipeline.steps, col.key, selection))}
                  onCondition={(condition) => applyEdit(filterConditionEdit(session.pipeline.steps, condition))}
                  onReplace={(from, to) => applyEdit(replaceValuesEdit(session.pipeline.steps, col.key, from, to))}
                  onRename={() => setRenamingKey(col.key)}
                  onRemove={() => applyEdit(removeColumnEdit(session.pipeline.steps, col.key))}
                  onChangeType={(target) => applyEdit(changeTypeEdit(session.pipeline.steps, col.key, target))}
                />
              )}
            />
          </div>
          <div className="flex shrink-0 items-center gap-2 border-t border-border/60 px-3.5 py-1 font-mono text-[10.5px] text-muted-foreground" data-testid="grid-footer">
            <span>
              {activeDf.columns.length.toLocaleString()} column{activeDf.columns.length === 1 ? "" : "s"} · {activeDf.rowCount.toLocaleString()} row{activeDf.rowCount === 1 ? "" : "s"}
            </span>
            <span className="text-muted-foreground/70">
              {previewMode === "full" ? "· all rows of the table" : `· preview of the first ${formatCompact(baseSampleDf.rowCount)} rows`}
            </span>
            <GridViewPanel
              columns={activeDf.columns.map((c) => ({ name: c.name, type: c.type, values: c.values }))}
              slicers={slicers}
              onSlicers={setSlicers}
              filters={viewFilters}
              onFilters={setViewFilters}
              sort={viewSort}
              onSort={setViewSort}
              views={savedViews}
              active={viewed.active}
              onSaveView={(name) => {
                const next = withSavedView(savedViews, { id: crypto.randomUUID(), name, sort: viewSort, filters: [...viewFilters, ...slicerPredicates(slicers)] });
                setSavedViews(next);
                saveViews(datasetId, next, typeof localStorage === "undefined" ? null : localStorage);
              }}
              onApplyView={(v) => { setSlicers([]); setViewFilters(v.filters); setViewSort(v.sort); }}
              onDeleteView={(id) => {
                const next = savedViews.filter((v) => v.id !== id);
                setSavedViews(next);
                saveViews(datasetId, next, typeof localStorage === "undefined" ? null : localStorage);
              }}
            />
            <button type="button" className="rounded border border-border px-1.5 py-0.5 text-[10.5px] text-muted-foreground hover:text-foreground" onClick={() => setChangesOpen(true)} aria-label="Show changes">Changes</button>
            <button type="button" className="rounded border border-border px-1.5 py-0.5 text-[10.5px] text-muted-foreground hover:text-foreground" onClick={() => setPrintOpen(true)} aria-label="Print setup">Print</button>
            <button type="button" className="rounded border border-border px-1.5 py-0.5 text-[10.5px] text-muted-foreground hover:text-foreground" onClick={() => setRulesOpen(true)} aria-label="Entry rules">Entry rules{entryRules.length > 0 ? ` (${entryRules.length})` : ""}</button>
            {selectedColumns.length > 0 && <span className="ml-auto truncate text-muted-foreground/80" title={selectedColumns.join(", ")}>{selectedColumns.length === 1 ? `${selectedColumns[0]} selected: pick a tool and it uses this column` : `${selectedColumns.length} columns selected`}</span>}
          </div>
          {pendingEntry && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/70 bg-amber-500/10 px-3.5 py-1.5 text-xs" role="alertdialog" aria-label={pendingEntry.title ?? "Check this value"} data-testid="entry-confirm">
              {pendingEntry.title && <b>{pendingEntry.title}</b>}
              <span>{pendingEntry.message}</span>
              <HubButton variant="outline" size="xs" onClick={() => { const p = pendingEntry; setPendingEntry(null); setGridNotice(commitCellEdit(p.row, p.columnName, p.text, true)); }}>Keep it</HubButton>
              <HubButton variant="ghost" size="xs" onClick={() => setPendingEntry(null)}>Do not change the cell</HubButton>
            </div>
          )}
          {rulesOpen && (
            <EntryRulesDialog
              df={activeDf}
              rules={localRules}
              fixed={fixedRules}
              onChange={(next) => {
                setLocalRules(next);
                try { localStorage.setItem(`dlway:entry-rules:${datasetId}`, JSON.stringify(next)); } catch { /* storage that cannot be written is the same as none */ }
              }}
              onClose={() => setRulesOpen(false)}
              defaultColumn={selectedColumns[0]}
            />
          )}
          {gridNotice && (
            <div className="flex shrink-0 items-center gap-2 border-t border-border/70 bg-primary/[0.06] px-3.5 py-1.5 text-xs" role="status" data-testid="grid-notice">
              <span>{gridNotice}</span>
              <HubButton variant="ghost" size="xs" onClick={() => setGridNotice(null)}>Dismiss</HubButton>
            </div>
          )}
          {changesOpen && <ChangesDialog entries={changeEntries} onClose={() => setChangesOpen(false)} />}
          {usageColumn && projectId && <ColumnUsageDialog projectId={projectId} datasetId={datasetId} datasetName={datasetName} headers={activeDf.columns.map((c) => c.name)} measures={dataset?.measures} column={usageColumn} onClose={() => setUsageColumn(null)} />}
          {printOpen && (
            <PrintDialog
              title={dataset?.name ?? "table"}
              columns={activeDf.columns.map((c) => ({ name: c.name, type: c.type, format: (activeDf.metadata?.columnFormats as Record<string, ColumnFormatSpec> | undefined)?.[c.name] }))}
              rows={Array.from({ length: activeDf.rowCount }, (_, r) => activeDf.columns.map((c) => c.values[r] ?? null))}
              selectedColumns={selectedColumns}
              onClose={() => setPrintOpen(false)}
            />
          )}
          {commentCell && (
            <Dialog open onOpenChange={(open) => !open && setCommentCell(null)}>
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>
                    Comments on {commentCell.columnKey}, row {rowNameOf(commentCell.row)}
                  </DialogTitle>
                </DialogHeader>
                <CommentThreadsView target={{ kind: "cell", dataset: datasetId, column: commentCell.columnKey, row: rowNameOf(commentCell.row) }} allowNote />
              </DialogContent>
            </Dialog>
          )}
          {quick && <QuickAnalysisDialog analysis={quick} onClose={() => setQuick(null)} onAddTotal={(column) => { applyEdit(autoSumEdit(column)); setQuick(null); }} onAddChart={(chart) => { addQuickChart(chart); setQuick(null); }} />}
          {cellHint && (
            <div className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-border/70 bg-primary/[0.06] px-3.5 py-1.5 text-xs">
              <span>
                Changed 1 cell in <span className="font-medium">{cellHint.column}</span>: “{String(cellHint.from ?? "")}” → “{String(cellHint.to ?? "")}”.
              </span>
              {cellHint.canChangeAll && cellHint.others > 0 && (
                <>
                  <span className="text-muted-foreground">
                    Also change the other {cellHint.others.toLocaleString()} “{String(cellHint.from)}” in the preview{previewMode === "full" ? "" : " (and in the rest of the table)"}?
                  </span>
                  <HubButton
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      applyEdit(replaceValuesEdit(session.pipeline.steps, cellHint.column, [String(cellHint.from)], String(cellHint.to)));
                      setCellHint(null);
                    }}
                  >
                    Change them all
                  </HubButton>
                </>
              )}
              <span className="flex-1" />
              <HubButton variant="text" size="xs" className="text-muted-foreground" onClick={() => setCellHint(null)}>
                dismiss
              </HubButton>
            </div>
          )}
          <Splitter orientation="horizontal" label="Resize the step editor" invert getSize={() => stepEditorRef.current?.offsetHeight ?? 120} onSize={(steps) => setLayout({ steps })} min={STEP_EDITOR_MIN} max={() => Math.max(STEP_EDITOR_MIN, columnHeight() - GRID_MIN - (codePanelRef.current?.offsetHeight ?? 0))} onReset={() => setLayout({ steps: undefined })} />
          <div ref={stepEditorRef} style={layout.steps ? { height: layout.steps } : undefined} className={cn("flex shrink-0 flex-col gap-2 overflow-y-auto border-t border-border/70 px-3.5 py-3", layout.steps === undefined && "max-h-[34%]")}>
            <SectionLabel right={selectedStep ? undefined : `${rowsShown.toLocaleString()} rows in preview`}>
              {selectedStep ? `Step editor · ${stepTitle(selectedStep, getTransform(selectedStep.transformId)?.name)}` : "Step editor"}
            </SectionLabel>
            {selectedStep && <StepNotes note={previewStepNotes[selectedStep.id]} failedError={previewFailedStepId === selectedStep.id ? previewFailedError : null} rowsInPreview={previewDf?.rowCount} before={stepInputDf} after={previewDf} draft={selectedStep.id === draftStepId} />}
            <StepInspector
              step={selectedStep}
              previewDf={stepInputDf}
              stepOutputDf={previewDf}
              onParamsChange={updateStepParams}
              projectId={projectId}
              engine={engine}
              excludeDatasetId={datasetId}
              sampleRows={session.sampleRows}
              parameters={session.pipeline.parameters ?? []}
              parameterValues={parameterValues}
              parameterIssues={selectedStepIssues}
            />
            {draftStep && (
              <div className="sticky bottom-0 z-10 -mx-3.5 -mb-3 flex items-center justify-end gap-2 border-t border-border/60 bg-background px-3.5 pb-3 pt-2">
                {draftProblem && <span className="mr-auto text-[11.5px] text-hub-warn">{draftProblem}</span>}
                <HubButton variant="ghost" size="sm" onClick={cancelDraft}>
                  Cancel
                </HubButton>
                <HubButton variant="gradient" size="sm" disabled={!!draftProblem} onClick={() => setDraftStepId(null)}>
                  Add step
                </HubButton>
              </div>
            )}
          </div>
          <div ref={codePanelRef} className="shrink-0">
          <CodeDrawer
            bodyHeight={layout.code}
            onBodyHeightChange={(code) => setLayout({ code })}
            maxBodyHeight={() => Math.max(60, columnHeight() - GRID_MIN - (stepEditorRef.current?.offsetHeight ?? 0) - 40)}
            folding={folding}
            sql={folding.sql}
            pandas={pandas}
            engine={engine}
            stepCount={session.pipeline.steps.length}
            onAddSteps={addSteps}
            onReplaceSteps={replaceSteps}
            resolveDatasetIdByName={resolveDatasetIdByName}
          />
          </div>
        </div>

        {/* ── Applied steps ── */}
        <Splitter orientation="vertical" label="Resize the applied steps panel" invert getSize={() => rightRailRef.current?.offsetWidth ?? 280} onSize={(right) => setLayout({ right })} min={RAIL_MIN} max={railMax} onReset={() => setLayout({ right: undefined })} />
        <aside ref={rightRailRef} style={layout.right ? { width: layout.right } : undefined} className={cn("flex shrink-0 flex-col gap-3 overflow-y-auto p-3", layout.right === undefined && "w-[clamp(250px,20vw,360px)]")}>
          <AppliedStepsList
            steps={session.pipeline.steps}
            previewAtStep={session.previewAtStep}
            folding={folding}
            failedStepId={previewFailedStepId}
            failedError={previewFailedError}
            notes={previewStepNotes}
            selectedStepId={selectedStepId}
            onSelectStep={(stepId, index) => {
              setSelectedStepId(stepId);
              setPreviewAtStep(index);
              // Looking at another step keeps the draft as a step.
              if (stepId !== draftStepId) setDraftStepId(null);
            }}
            onToggleStep={toggleStepEnabled}
            onRemoveStep={(stepId) => {
              removeStep(stepId);
              if (selectedStepId === stepId) setSelectedStepId(null);
              if (draftStepId === stepId) setDraftStepId(null);
            }}
            onReorder={moveStep}
            onRenameStep={renameStep}
            onInsertAfter={(index) => setInsertAfter((current) => (current === index ? null : index))}
            insertingAfter={insertAfter}
            onRemoveFrom={(index) => {
              const removed = session.pipeline.steps.slice(index).map((s) => s.id);
              removeStepsFrom(index);
              if (selectedStepId && removed.includes(selectedStepId)) setSelectedStepId(null);
              if (draftStepId && removed.includes(draftStepId)) setDraftStepId(null);
              setInsertAfter(null);
            }}
          />
          <Panel className="mt-auto flex flex-col gap-[5px] bg-foreground/[0.03] px-[11px] py-2.5 font-mono text-[11px] text-muted-foreground">
            <span>
              output: <span className="text-foreground/90">new version v{nextVersionNumber}</span>
            </span>
            <span>
              runs: <span className="text-foreground/90">{fullyFoldsToSql ? "fully in SQL" : folding.foldedCount > 0 ? `${folding.foldedCount} in SQL, rest in JS` : "in JS"}</span>
            </span>
            <span className="text-muted-foreground/70">
              {previewMode === "full" ? `preview is all ${rowsShown.toLocaleString()} rows` : `preview is a ${formatCompact(baseSampleDf.rowCount)} sample`} · full run on Apply
            </span>
          </Panel>
        </aside>
      </div>
    </HubScreen>
  );
}
