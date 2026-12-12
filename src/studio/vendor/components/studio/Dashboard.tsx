import { useState, useCallback, useMemo, useEffect, useLayoutEffect, useRef } from "react";
import { Copy, X, Plus,Pencil,Link2, Eye, Layers, Check, Undo2, PanelLeftOpen, PanelRightOpen } from "lucide-react";
import { DashboardToolbar, ExportMenu, ToolDivider, ToolGroup } from "./dashboard/toolbar/DashboardToolbar";
import { ToolButton } from "./dashboard/toolbar/ToolButton";
import { editorDock } from "./dashboard/editorDock";
import { useElementWidth } from "./shell/PriorityBar";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { toPng } from "html-to-image";
import { FieldList } from "./dashboard/FieldList";
import { canRepeatValue, defaultAggFor, nextAggFor, ROWS_FIELD, ROWS_FIELD_ID, shelfItemId } from "./dashboard/aggFns";
import { booleanCategoryOrder, booleanWordsOf, isBooleanLikeColumn } from "@/lib/ml/preprocessing/booleanWords";
import { Shelf } from "./dashboard/Shelf";
import { MarksPanel } from "./dashboard/MarksPanel";
import { ChartTypePalette } from "./dashboard/ChartTypePalette";
import { CanvasWidget } from "./dashboard/CanvasWidget";
import { CanvasControls, type ZoomMode } from "./dashboard/CanvasControls";
import { CanvasMinimap, type ViewportMetrics } from "./dashboard/CanvasMinimap";
import { CANVAS_PADDING, clampCanvasSize, clampZoom, fitWidgetsToCanvas, fitZoom, withCanvasSize, type CanvasSize } from "./dashboard/canvasView";
import { toast } from "sonner";
import { openCursorForSource } from "@/lib/dataHub/cursor";
import { useTheme } from "@/hooks/use-theme";
import type { DataSource, SharedDataset } from "@/lib/dataHub/types";
import { DataHubCell, DataRegistry, CursorDataSource } from "@/lib/dataHub/types";
import type {
  DashboardWidget,
  Field,
  DashboardFilters,
  DashboardPage,
  FilterCondition,
  FilterScope,
  CrossFilterState,
  DrillthroughContext,
  DashboardBookmark,
  DashboardStory,
  CalculatedField,
  AggFn,
  FieldGrouping,
  ShelfRole,
  DashboardParameter,
} from "./dashboard/types";
import { DEFAULT_MARKS, applyParameterTemplate, createDashboardPage, createFilterId, createShelfState, createCalculatedFieldId, SINGLE_FIELD_SHELVES, createParameterId, createStoryId } from "./dashboard/types";
import { augmentRecordsWithCalculatedFields, calculatedFieldColumnId, compileMeasures, evaluateMeasure, parseExpression } from "./dashboard/calculatedFields";
import { assertDataSourceAvailable } from "@/lib/dataHub/dependencies";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { createMeasureId, defaultFormatFor, isDatasetMeasureFieldId, measureIdOf, measuresAsFields } from "@/lib/formula/datasetMeasures";
import { checkField, createFieldId, fieldIdOf, fieldsAsCalculated, isDatasetFieldId } from "@/lib/formula/datasetFields";
import type { DatasetField } from "@/lib/dataHub/model/types";
import type { ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";
import { ParametersPanel } from "./dashboard/ParametersPanel";
import { allowsRawValues, getShelfSlots } from "./dashboard/shelfConfig";
import { getColorTarget } from "./dashboard/colorModes";
import {
  aggregateCursorDataset,
  AggregateResult,
} from "./dashboard/aggregateCursor";
import { aggregateDatabaseDataset } from "@/components/studio/dashboard/aggregate";
import { streamedRequestFor } from "./dashboard/streamedRequests";
import { DashboardEngine } from "./dashboard/engine/engineTable";
import { engineSlicerRecords } from "./dashboard/engine/engineChart";
import { useAccountStore } from "@/lib/account-store";
import { applyRowFilters, getDistinctValues, slicerRecords } from "./dashboard/filterEngine";
import type { CalculatedItem } from "./dashboard/calculatedItems";
import { insertAfter, pagesPerValue, valuesToSplitBy } from "./dashboard/pagesPerValue";
import { RecommendedPivotsPanel } from "./dashboard/RecommendedPivotsPanel";
import { InspectPanel } from "./dashboard/InspectPanel";
import { CommentsPanel } from "./collab/CommentsPanel";
import { GovernancePopover } from "./governance/GovernancePopover";
import { AssetWarningsBanner } from "./governance/AssetWarningsBanner";
import { ViewAsSelect } from "./governance/ViewAsSelect";
import { StagesPanel } from "./dashboard/StagesPanel";
import { useViewAs } from "./governance/useViewAs";
import { maskRecords, rolesOf, seesFull } from "@/lib/governance/masking";
import { OTHERS_ROLE } from "@/lib/governance/viewAs";
import { appZip, buildApp, type AppAudience } from "@/lib/export/appBundle";
import { pinTile, resolvePinnedTiles, unpinTile } from "./dashboard/pinnedTiles";
import { fieldsInUse } from "./dashboard/usedFields";
import { batchAggregations, sliceBatchResult, type AggregationRequest } from "./dashboard/queryBatching";
import { cachedResult, createResultCache, resultKey } from "./dashboard/resultCache";
import { AppPackager } from "./dashboard/AppPackager";
import { mayWriteBack } from "./dashboard/writeback";
import { scorecard as scorecardOf, type Goal } from "./dashboard/goals";
import { checkIn as checkInOnGoal, loadGoals, saveGoal } from "./dashboard/goalStore";
import type { ScorecardHost } from "./dashboard/ScorecardTable";
import { saveWriteback } from "./dashboard/writebackSave";
import type { WritebackHost } from "./dashboard/WritebackTable";
import { dashboardPdf, rgbFromRgba, type DashboardPageImage } from "@/lib/export/dashboardPdf";
import { writePptx } from "@/lib/export/pptx";
import { crosstabWorkbook, summarizedExport, underlyingExport, visualCsv, visualWorkbook } from "@/lib/export/visualData";
import { loadComments, commentsAsText } from "@/lib/collab/comments";
import { personName, recordActivity } from "@/lib/governance/activity";
import { mergeDashboards, type Resolution } from "@/lib/governance/merge";
import { getProfile } from "@/lib/account-store";
import { inspectDashboard, type InspectionIssue } from "./dashboard/inspect";
import { pivotWidget, recommendPivots, type PivotSuggestion } from "./dashboard/recommendedPivots";
import { syncSlicerSelections } from "./dashboard/slicerModel";
import { nextSlide, applyBookmarkToPages, applyBookmarkToParameters, applyParameterActions, isWebAddress, bookmarkOfPage, chartFromPivot, clearSelection, crossFilterEffect, crossFilterValues, drillthroughConditions, linkPivotCharts, unlinkPivotChart, drillthroughTargets, nextCrossFilter, selectionSummary, storyStep, withoutDrillthrough } from "./dashboard/interactions";
import { SelectionsBar } from "./dashboard/SelectionsBar";
import { applyPersonalization, applyQueryParameters, applyViewerState, captureViewerState, filtersFromQuery, isViewRemembered, loadViewerState, queryFromView, saveViewerState, setViewRemembered, type ViewerState } from "./dashboard/viewerState";
import { applyLabel, basisOf, heldView, pendingChanges } from "./dashboard/holdChanges";
import { ChartArea } from "./dashboard/ChartArea";
import { withAiSplit } from "./dashboard/aiSplit";
import { PerformancePanel } from "./dashboard/PerformancePanel";
import { AutoRefreshBar } from "./dashboard/AutoRefreshBar";
import { planAdHocCalculation } from "./dashboard/adHocCalc";
import { effectivePrivacyOf } from "@/lib/governance/assets";
import { signatureOfRows } from "./dashboard/autoRefresh";
import { useAutoRefresh } from "./dashboard/useAutoRefresh";
import { type WorkflowStatus } from "./dashboard/WorkflowButton";
import { changedControls, runWorkflow } from "@/lib/pipelines/dataApp";
import { AskPanel } from "./dashboard/qa/AskPanel";
import type { QaHost } from "./dashboard/qa/QaBox";
import type { QaOutcome } from "./dashboard/qa/session";
import { askRecords } from "./dashboard/qa/session";
import { schemaFromRecords } from "./dashboard/qa/schema";
import { suggestFieldSynonyms, suggestQuestions } from "./dashboard/qa/suggest";
import { parseTermDefinition, withTerm } from "./dashboard/qa/terms";
import { queryToVisual } from "./dashboard/qa/widget";
import { pageFromDescription } from "./dashboard/qa/page";
import type { QaSchema, QaTerm } from "./dashboard/qa/types";
import { explainValue } from "@/lib/assist/insights";
import { aiOffReason } from "@/lib/ai/switches";
import { VersionsPanel } from "./dashboard/VersionsPanel";
import { addVersion, canRedo, canUndo, designOf, emptyHistory, recordEdit, redoEdit, removeVersion, snapshotsToMerge, undoEdit, type DashboardVersion, type DesignHistory, type VersionSnapshot } from "./dashboard/history";
import { measureLayout, measureTimed, timelineOf, withRenderTimes, type PerfEntry, type PerfEvent } from "./dashboard/perfRecorder";
import { widgetSql } from "./dashboard/widgetQuery";
import { isObjectType } from "./dashboard/ObjectWidgets";
import { WidgetSettings } from "./dashboard/WidgetSettings";
import { fillMeasureTokens } from "./dashboard/titleText";
import { ArrangePanel } from "./dashboard/ArrangePanel";
import { TemplatesPanel } from "./dashboard/TemplatesPanel";
import { DASHBOARD_TEMPLATES, buildFromTemplate } from "./dashboard/templates";
import { SelectionPane } from "./dashboard/SelectionPane";
import { PHONE_WIDTH, alignWidgets, distributeWidgets, flipBooleanParameter, groupMembers, groupWidgets, tileLayout, ungroupWidgets, wrapInContainer, zOrder, moveWidget, phoneLayout, reflowContainers, resolvePageSize, scaleToPage, settleInContainers, shownWidgets, snapToGrid } from "./dashboard/layout";
import { formatOfSwitchedMeasure, refreshListParameters } from "./dashboard/parameters";
import { InteractionsPanel } from "./dashboard/InteractionsPanel";
import { computeWidgetChartData as computeChartData, effectiveConditionsFor as effectiveConditionsForWidget, parameterConstants, resolveWidgetShelvesForParams, streamedMeasureIds, tooltipChartData, valueLabelsFor } from "./dashboard/chartData";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { computeResultsForDataset } from "@/lib/pipelines/report/chartResults";
import { FiltersShelf, conditionSummary } from "./dashboard/FiltersShelf";
import { BookmarksPanel } from "./dashboard/BookmarksPanel";
import { StoryPanel } from "./dashboard/StoryPanel";
import { loadDashboardDocument, createDashboardSaver, publishDashboardDraft, clearDashboardDraft, DASHBOARD_ASSET_ID, DASHBOARD_EXTERNAL, type DashboardDocument } from "@/lib/dashboard-store";
import { getActiveProjectId } from '@/lib/project-store';
import { PipelineRefreshBanner } from "@/components/studio/dashboard/PipelineRefreshBanner";
import { D4Notice } from "@/components/studio/dashboard/D4Notice";
import { findD4Impact } from "@/components/studio/dashboard/d4Impact";
import { DashboardDataVersions } from "@/components/studio/dashboard/DashboardDataVersions";
import { useDatasetPins, usePinnedSources } from "@/components/studio/dashboard/datasetPins";
import { useLiveModelSources } from "@/components/studio/dashboard/liveModelSources";

const NO_DATASET = "__none__";

function inlineToShared(
  source: Extract<DataSource, { access: "inline" }>,
): SharedDataset {
  return {
    name: source.name,
    headers: source.headers,
    rows: source.rows,
    records: source.records,
  };
}

async function cursorToShared(
  source: Extract<DataSource, { access: "cursor" }>,
  sampleSize = 5000,
): Promise<SharedDataset> {
  const cursor = await openCursorForSource(source);
  const rows = await cursor.getSampleRows(sampleSize);
  const records = rows.map((row) => {
    const rec: Record<string, DataHubCell> = {};
    cursor.headers.forEach((h, i) => {
      rec[h] = row[i];
    });
    return rec;
  });
  return { name: source.name, headers: cursor.headers, rows, records };
}

function detectColType(
  dataset: SharedDataset,
  header: string,
): "float64" | "str" | "mixed" {
  // Blank/missing cells are excluded from the ratio (not just from the numerator) — a real-world
  // CSV column like Latitude/Longitude that's numeric everywhere it HAS a value but has a handful
  // of blank rows (missing geodata, trailing empty rows, …) used to count every blank against the
  // numeric ratio and fall all the way to "str", silently reclassifying it as a dimension — which
  // then made it undroppable on any measure-only shelf well (e.g. Azure Map's Latitude/Longitude,
  // scatter's X/Y) even though downstream aggregation already treats blanks as 0/ignorable
  // (`Number(row[m]) || 0`) everywhere else.
  const vals = dataset.records
    .map((r) => r[header])
    .filter((v) => v !== "" && v != null);
  if (vals.length === 0) return "str";
  // True/false columns (real booleans, or Yes/No text) are categories: Number(true) is 1, so without this a boolean column was a measure.
  if (isBooleanLikeColumn(vals)) return "str";
  const numericCount = vals.filter(
    (v) => typeof v === "number" || !isNaN(Number(v)),
  ).length;
  if (numericCount === vals.length) return "float64";
  if (numericCount === 0) return "str";
  return "str";
}

/** Year-like integer columns (e.g. "year", or a plain 4-digit-year column
 *  regardless of name) read as fully numeric via detectColType, but they're
 *  a category/date axis, not something to SUM — Tableau/Power BI both treat
 *  them as a discrete field by default. Caught here so e.g. Gapminder's
 *  "year" lands in Dimensions and can be dropped straight onto a Columns/
 *  Rows well without the user having to manually flip its type first. */
function looksLikeYearColumn(dataset: SharedDataset, header: string): boolean {
  if (/\byear\b/i.test(header)) return true;
  const vals = dataset.records.map((r) => r[header]).filter((v) => v !== "" && v != null);
  if (vals.length === 0) return false;
  return vals.every((v) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1000 && n <= 2100;
  });
}

// ── PNG export helpers ────────────────────────────────────────────────────
// Each chart tile renders inside a sandboxed, cross-origin iframe (see
// ChartArea.tsx's <iframe sandbox="allow-scripts">, deliberately without
// allow-same-origin so generated D3 code can never touch the parent page).
// html-to-image (used for the rest of the canvas — widget chrome, native
// controls like Slicer/Button) can't rasterize a cross-origin iframe's
// content at all; that's the browser's same-origin policy, not something a
// library option can work around. So each iframe is asked directly (via
// postMessage) to hand back its own content as a self-contained SVG image —
// see ChartArea.tsx's "dlway-capture" listener — which is then drawn on top
// of the base screenshot at that iframe's exact on-canvas position.
interface ChartCapture {
  dataUrl: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

function requestChartCapture(iframe: HTMLIFrameElement, canvasRect: DOMRect, zoom = 1): Promise<ChartCapture | null> {
  const win = iframe.contentWindow;
  if (!win) return Promise.resolve(null);
  const rect = iframe.getBoundingClientRect();
  return new Promise((resolve) => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== win) return;
      const data = e.data as { source?: string; type?: string; dataUrl?: string } | undefined;
      if (data?.source !== "dlway-chart" || data?.type !== "capture-result") return;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(
        data.dataUrl
          ? { dataUrl: data.dataUrl, x: (rect.left - canvasRect.left) / zoom, y: (rect.top - canvasRect.top) / zoom, width: rect.width / zoom, height: rect.height / zoom }
          : null,
      );
    };
    const timer = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      resolve(null);
    }, 5000);
    window.addEventListener("message", onMessage);
    win.postMessage("dlway-capture", "*");
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Image failed to load"));
    img.src = src;
  });
}

async function compositeChartCaptures(
  base: HTMLImageElement,
  captures: ChartCapture[],
  scale: number,
): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = base.width;
  canvas.height = base.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return base.src;
  ctx.drawImage(base, 0, 0);
  for (const capture of captures) {
    const img = await loadImageElement(capture.dataUrl);
    ctx.drawImage(img, capture.x * scale, capture.y * scale, capture.width * scale, capture.height * scale);
  }
  return canvas.toDataURL("image/png");
}

const CANVAS_ID = "dashboard-canvas";
const MINIMAP_PREF_KEY = "dlway:dashboard:minimap";

interface DashboardViewProps {
  dataRegistry: DataRegistry;
  active?: boolean;
}

/** The numbers of the visuals already worked out, kept while the page is open (see dashboard/resultCache.ts). */
const sharedChartResults = createResultCache<ReturnType<typeof computeChartData>>(300);

export function DashboardView({ dataRegistry, active = true }: DashboardViewProps) {
  const [exporting, setExporting] = useState(false), [exportError, setExportError] = useState('');
  // ── Persistence — restore a previously-saved dashboard for this project, if
  // any (see lib/dashboard-store.ts). NOT read via a useState lazy initializer:
  // this component is server-rendered for the initial HTML (it's "use client"
  // but still SSR'd, per Next.js default), and localStorage doesn't exist on
  // the server — a lazy initializer reading it would make the very first
  // client render's state differ from what the server sent, which is exactly
  // a React hydration mismatch. So every piece of state below still starts at
  // the same SSR-safe default it always did, and gets hydrated afterward in
  // an effect further down (which only ever runs client-side, after mount —
  // by definition too late to affect the server-rendered HTML).

  const { resolvedTheme } = useTheme();
  // The dashboard can be held on one version of a dataset (see dashboard/datasetPins.ts); everything below draws from `sources`.
  const { pins: datasetPins, setPin: setDatasetPin } = useDatasetPins();
  const pinnedSources = usePinnedSources(dataRegistry.sources, datasetPins);
  // The model results (Model results, Model curves, Model confusion) are offered like any dataset once a model has been scored.
  const liveSources = useLiveModelSources();
  const sources = useMemo(() => [...pinnedSources, ...liveSources.filter((live) => !pinnedSources.some((s) => s.id === live.id))], [pinnedSources, liveSources]);
  // ── Multi-dashboard pages ────────────────────────────────────────────────────
  // Each page owns its own widgets + filters; everything else (dataset cache,
  // aggregation cache, field-type overrides) is shared across pages since it's
  // keyed by widget/dataset id, which stay globally unique.
  const [pages, setPages] = useState<DashboardPage[]>(() => [createDashboardPage("Dashboard 1")]);
  const [activePageId, setActivePageId] = useState<string>(() => pages[0].id);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Dashboard-tab rename / drill-through-config / delete dialogs (replace
  // window.prompt/window.confirm so they match the rest of the app's UI).
  const [renameTarget, setRenameTarget] = useState<DashboardPage | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [drillthroughTarget, setDrillthroughTarget] = useState<DashboardPage | null>(null);
  const [splitTarget, setSplitTarget] = useState<DashboardPage | null>(null);
  const [splitValue, setSplitValue] = useState("");
  const [drillthroughValue, setDrillthroughValue] = useState("");
  const [deletePageTarget, setDeletePageTarget] = useState<DashboardPage | null>(null);
  // Right rail tab — Format (MarksPanel) vs Filters (FiltersShelf), its own
  // dedicated pane instead of a cramped row squeezed under the shelves.
  const [rightPanelTab, setRightPanelTab] = useState<"format" | "filters">("format");
  // Reading view: what a viewer sees — a locked filter cannot be changed and a hidden one is not listed.
  const [readingView, setReadingView] = useState(false);
  const activePage = pages.find((p) => p.id === activePageId) ?? pages[0];
  // a chart made from a pivot table follows that pivot's fields
  // (a viewer who switched a visual to another chart type sees that one; see viewerState.ts)
  const [viewerChartTypes, setViewerChartTypes] = useState<Record<string, string>>({});
  const pivoted = useMemo(
    () => linkPivotCharts(applyPersonalization(resolvePinnedTiles(activePage.widgets, pages, (source, page) => effectiveConditionsForWidget(source, { page, globalFilters: [], widgets: page.widgets, datasetCache: {} })), viewerChartTypes)),
    [activePage.widgets, pages, viewerChartTypes],
  );
  const filters = activePage.filters;

  // ── Page canvas: fixed page size, zoom and minimap ───────────────────────────
  const fixedCanvas = useMemo(() => withCanvasSize(activePage).canvas, [activePage]);
  const [zoomMode, setZoomMode] = useState<ZoomMode>("fit");
  const [showMinimap, setShowMinimap] = useState(false);
  const [viewport, setViewport] = useState<ViewportMetrics>({ scrollLeft: 0, scrollTop: 0, clientWidth: 0, clientHeight: 0, originLeft: CANVAS_PADDING, originTop: CANVAS_PADDING });
  const viewportRef = useRef<HTMLDivElement>(null);
  const pageBoxRef = useRef<HTMLDivElement>(null);
  // The phone layout shows the visuals marked for the phone, one under another; a page that follows the window is drawn at the size of the window (or of the range), with its visuals scaled with it.
  const [phoneView, setPhoneView] = useState(false);
  const phone = useMemo(() => phoneLayout(pivoted), [pivoted]);
  const followed = useMemo(
    () => (viewport.clientWidth > 0 ? resolvePageSize(activePage, fixedCanvas, { width: viewport.clientWidth - 2 * CANVAS_PADDING, height: viewport.clientHeight - 2 * CANVAS_PADDING }) : fixedCanvas),
    [activePage, fixedCanvas, viewport.clientWidth, viewport.clientHeight],
  );
  const canvasSize = phoneView ? { width: PHONE_WIDTH, height: phone.height } : followed;
  const pageScale = useMemo(() => ({ sx: canvasSize.width / fixedCanvas.width, sy: canvasSize.height / fixedCanvas.height }), [canvasSize, fixedCanvas]);
  const widgets = useMemo(() => (phoneView ? phone.widgets : scaleToPage(pivoted, fixedCanvas, canvasSize)), [phoneView, phone, pivoted, fixedCanvas, canvasSize]);
  const zoom = zoomMode === "fit" ? fitZoom({ width: viewport.clientWidth, height: viewport.clientHeight }, canvasSize) : clampZoom(zoomMode);
  const zoomRef = useRef(zoom);
  // Where to keep the page steady after a zoom: the page point that was under (clientX, clientY).
  const zoomAnchor = useRef<{ pageX: number; pageY: number; viewX: number; viewY: number } | null>(null);

  // The minimap preference is per browser, and off until the user turns it on. Read after mount
  // because localStorage does not exist on the server render.
  useEffect(() => {
    try {
      /* eslint-disable-next-line react-hooks/set-state-in-effect -- restoring a client-only preference post-mount */
      setShowMinimap(localStorage.getItem(MINIMAP_PREF_KEY) === "1");
    } catch {
      /* storage blocked: stay off */
    }
  }, []);
  const changeMinimap = useCallback((on: boolean) => {
    setShowMinimap(on);
    try {
      localStorage.setItem(MINIMAP_PREF_KEY, on ? "1" : "0");
    } catch {
      /* the choice still applies for this visit */
    }
  }, []);

  const measureViewport = useCallback(() => {
    const el = viewportRef.current;
    const box = pageBoxRef.current;
    if (!el) return;
    setViewport((prev) => {
      const next = {
        scrollLeft: el.scrollLeft,
        scrollTop: el.scrollTop,
        clientWidth: el.clientWidth,
        clientHeight: el.clientHeight,
        originLeft: box?.offsetLeft ?? CANVAS_PADDING,
        originTop: box?.offsetTop ?? CANVAS_PADDING,
      };
      return Object.keys(next).every((k) => next[k as keyof ViewportMetrics] === prev[k as keyof ViewportMetrics]) ? prev : next;
    });
  }, []);

  const changeZoom = useCallback(
    (mode: ZoomMode, anchor?: { viewX: number; viewY: number }) => {
      const el = viewportRef.current;
      const box = pageBoxRef.current;
      if (el && box && mode !== "fit") {
        const viewX = anchor?.viewX ?? el.clientWidth / 2;
        const viewY = anchor?.viewY ?? el.clientHeight / 2;
        zoomAnchor.current = {
          pageX: (el.scrollLeft + viewX - box.offsetLeft) / zoomRef.current,
          pageY: (el.scrollTop + viewY - box.offsetTop) / zoomRef.current,
          viewX,
          viewY,
        };
      }
      setZoomMode(mode === "fit" ? "fit" : clampZoom(mode));
    },
    [],
  );

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  // After the page has been laid out at the new zoom, scroll so the anchored point has not moved.
  useLayoutEffect(() => {
    const el = viewportRef.current;
    const box = pageBoxRef.current;
    const anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    if (el && box && anchor) {
      el.scrollLeft = box.offsetLeft + anchor.pageX * zoom - anchor.viewX;
      el.scrollTop = box.offsetTop + anchor.pageY * zoom - anchor.viewY;
    }
    measureViewport();
  }, [zoom, canvasSize, measureViewport]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    measureViewport();
    const observer = new ResizeObserver(measureViewport);
    observer.observe(el);
    el.addEventListener("scroll", measureViewport, { passive: true });
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      changeZoom(zoomRef.current * (e.deltaY < 0 ? 1.1 : 1 / 1.1), { viewX: e.clientX - rect.left, viewY: e.clientY - rect.top });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measureViewport);
      el.removeEventListener("wheel", onWheel);
    };
  }, [measureViewport, changeZoom]);

  const changeCanvasSize = useCallback(
    (requested: CanvasSize) => {
      const size = clampCanvasSize(requested);
      const { widgets: fitted, moved } = fitWidgetsToCanvas(activePage.widgets, size);
      setPages((prev) => prev.map((p) => (p.id === activePageId ? { ...p, canvas: size, widgets: fitted } : p)));
      if (moved > 0) toast.info(`${moved} chart${moved === 1 ? " was" : "s were"} moved to fit the smaller page`);
    },
    [activePage.widgets, activePageId],
  );

  const navigateMinimap = useCallback((pageX: number, pageY: number) => {
    const el = viewportRef.current;
    const box = pageBoxRef.current;
    if (!el || !box) return;
    el.scrollTo({ left: box.offsetLeft + pageX * zoomRef.current - el.clientWidth / 2, top: box.offsetTop + pageY * zoomRef.current - el.clientHeight / 2 });
  }, []);

  const setWidgets = useCallback(
    (updater: DashboardWidget[] | ((prev: DashboardWidget[]) => DashboardWidget[])) => {
      setPages((prev) =>
        prev.map((p) =>
          p.id === activePageId
            ? { ...p, widgets: typeof updater === "function" ? (updater as (w: DashboardWidget[]) => DashboardWidget[])(p.widgets) : updater }
            : p,
        ),
      );
    },
    [activePageId],
  );

  const setFilters = useCallback(
    (updater: DashboardFilters | ((prev: DashboardFilters) => DashboardFilters)) => {
      setPages((prev) =>
        prev.map((p) =>
          p.id === activePageId
            ? { ...p, filters: typeof updater === "function" ? (updater as (f: DashboardFilters) => DashboardFilters)(p.filters) : updater }
            : p,
        ),
      );
    },
    [activePageId],
  );

  // ── Filters (visual/page scope), cross-filtering, drill-through, bookmarks ──
  // All-pages-scoped filter conditions live outside any single page.
  const [globalFilters, setGlobalFilters] = useState<FilterCondition[]>([]);

  const setFilterConditionsForPage = useCallback(
    (pageId: string, updater: (prev: FilterCondition[]) => FilterCondition[]) => {
      setPages((prev) => prev.map((p) => (p.id === pageId ? { ...p, filterConditions: updater(p.filterConditions) } : p)));
    },
    [],
  );

  const addFilterCondition = useCallback(
    (condition: Omit<FilterCondition, "id">) => {
      setFilterConditionsForPage(activePageId, (prev) => [...prev, { ...condition, id: createFilterId() }]);
    },
    [activePageId, setFilterConditionsForPage],
  );

  const updateFilterCondition = useCallback(
    (id: string, updater: (c: FilterCondition) => FilterCondition) => {
      const inPage = activePage.filterConditions.some((c) => c.id === id);
      if (inPage) {
        setFilterConditionsForPage(activePageId, (prev) => prev.map((c) => (c.id === id ? updater(c) : c)));
      } else {
        setGlobalFilters((prev) => prev.map((c) => (c.id === id ? updater(c) : c)));
      }
    },
    [activePage.filterConditions, activePageId, setFilterConditionsForPage],
  );

  // A filter changes where it applies: it moves between the page's list and the dashboard's, and takes what the new scope needs.
  const moveFilterCondition = useCallback(
    (id: string, scope: FilterScope, patch: Partial<FilterCondition> = {}) => {
      const found = activePage.filterConditions.find((c) => c.id === id) ?? globalFilters.find((c) => c.id === id);
      if (!found) return;
      const moved: FilterCondition = {
        ...found,
        ...patch,
        scope,
        widgetId: scope === "visual" ? (found.widgetId ?? selectedId ?? undefined) : undefined,
        widgetIds: scope === "visuals" ? (found.widgetIds?.length ? found.widgetIds : selectedId ? [selectedId] : []) : undefined,
        datasetId: scope === "dataset" ? (found.datasetId ?? widgets.find((w) => w.id === selectedId)?.datasetId ?? undefined) : undefined,
      };
      setFilterConditionsForPage(activePageId, (prev) => prev.filter((c) => c.id !== id));
      setGlobalFilters((prev) => prev.filter((c) => c.id !== id));
      if (scope === "all_pages" || scope === "dataset") setGlobalFilters((prev) => [...prev, moved]);
      else setFilterConditionsForPage(activePageId, (prev) => [...prev, moved]);
    },
    [activePage.filterConditions, globalFilters, selectedId, widgets, activePageId, setFilterConditionsForPage],
  );

  const removeFilterCondition = useCallback(
    (id: string) => {
      setFilterConditionsForPage(activePageId, (prev) => prev.filter((c) => c.id !== id));
      setGlobalFilters((prev) => prev.filter((c) => c.id !== id));
    },
    [activePageId, setFilterConditionsForPage],
  );

  const setCrossFilter = useCallback(
    (pageId: string, crossFilter: CrossFilterState | null) => {
      setPages((prev) => prev.map((p) => (p.id === pageId ? { ...p, crossFilter } : p)));
    },
    [],
  );

  const setDrillthroughFields = useCallback((pageId: string, fields: string[]) => {
    setPages((prev) => prev.map((p) => (p.id === pageId ? { ...p, drillthroughFields: fields } : p)));
  }, []);

  // Ephemeral "you drilled through here" state — powers the Back pill.
  const [drillthroughContext, setDrillthroughContext] = useState<DrillthroughContext | null>(null);

  const [bookmarks, setBookmarks] = useState<DashboardBookmark[]>([]);

  // ── Stories (ordered bookmark sequences with captions — see types.ts) ──────
  const [stories, setStories] = useState<DashboardStory[]>([]);
  const [dashboardVersions, setDashboardVersions] = useState<DashboardVersion[]>([]);
  // what the question box has been taught (words, other names for fields), kept with the dashboard
  const [qaTerms, setQaTerms] = useState<QaTerm[]>([]);
  const [qaSynonyms, setQaSynonyms] = useState<Record<string, string[]>>({});
  const addStory = useCallback((name: string) => {
    setStories((prev) => [...prev, { id: createStoryId(), name, pointBookmarkIds: [] }]);
  }, []);
  const updateStory = useCallback((id: string, updater: (s: DashboardStory) => DashboardStory) => {
    setStories((prev) => prev.map((s) => (s.id === id ? updater(s) : s)));
  }, []);
  const deleteStory = useCallback((id: string) => {
    setStories((prev) => prev.filter((s) => s.id !== id));
  }, []);
  // Which story is currently playing in the StoryPlayer bar, and which step it's on.
  const [activeStory, setActiveStory] = useState<{ storyId: string; stepIndex: number } | null>(null);

  // ── Parameters (minimal: number-range/list values usable in chart titles) ──
  const [parameters, setParameters] = useState<DashboardParameter[]>([]);
  const addParameter = useCallback((p: Omit<DashboardParameter, "id">) => {
    setParameters((prev) => [...prev, { ...p, id: createParameterId() }]);
  }, []);
  const updateParameter = useCallback((id: string, updater: (p: DashboardParameter) => DashboardParameter) => {
    setParameters((prev) => prev.map((p) => (p.id === id ? updater(p) : p)));
  }, []);
  const removeParameter = useCallback((id: string) => {
    setParameters((prev) => prev.filter((p) => p.id !== id));
  }, []);
  // Only list-kind parameters make sense to bind a shelf field to (their values are candidate
  // field ids/names) — a number-range parameter binds to bin size instead, see MarksPanel.
  const listParameters = useMemo(() => parameters.filter((p) => p.kind === "list"), [parameters]);

  // A performance recording: the query time of each visual (measured when it starts) and the render time each frame reports while it is on.
  const [perfOn, setPerfOn] = useState(false);
  const [perfEntries, setPerfEntries] = useState<PerfEntry[]>([]);
  const [perfRenders, setPerfRenders] = useState<Record<string, number>>({});
  // When each frame reported, and the queries and layout of the recording on its clock (dashboard/perfRecorder.ts)
  const perfRenderAt = useRef<Record<string, number>>({});
  const [perfOrigin, setPerfOrigin] = useState(0);
  const [perfEvents, setPerfEvents] = useState<PerfEvent[]>([]);

  // The small window of a visual shown while a mark of another is pointed at (the tooltip page of the source visual), where the pointer is in the source.
  const [tooltipPeek, setTooltipPeek] = useState<{ sourceId: string; field: string; value: string; x: number; y: number } | null>(null);

  // Floating "Drill through to…" menu, positioned next to the widget that was
  // right-clicked (see the message listener below).
  const [drillthroughMenu, setDrillthroughMenu] = useState<{
    field: string;
    value: string | number;
    widgetId: string | null;
    x: number;
    y: number;
  } | null>(null);

  // Bridges postMessage events from chart iframes (cross-filter clicks,
  // drill-through right-clicks — see shared/theme.ts's crossFilterEmitSnippet)
  // into page state.
  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      const msg = event.data;
      if (!msg || msg.source !== "dlway-chart") return;
      if (msg.type === "url-action") {
        // only a web address is opened: a chart's code cannot send the page anywhere else
        if (isWebAddress(msg.url)) window.open(msg.url, "_blank", "noopener,noreferrer");
        return;
      }
      if (msg.type === "rendered") {
        if (msg.widgetId && Number.isFinite(Number(msg.ms))) {
          perfRenderAt.current[String(msg.widgetId)] = performance.now();
          setPerfRenders((prev) => ({ ...prev, [String(msg.widgetId)]: Number(msg.ms) }));
        }
        return;
      }
      if (msg.type === "mark-hover-end") {
        setTooltipPeek(null);
        return;
      }
      if (msg.type === "mark-hover" && msg.widgetId && msg.field) {
        setTooltipPeek({ sourceId: String(msg.widgetId), field: String(msg.field), value: String(msg.value ?? ""), x: Number(msg.x) || 0, y: Number(msg.y) || 0 });
        return;
      }
      if (!msg.field) return;
      if (msg.type === "cross-filter") {
        setParameters((prev) => applyParameterActions(prev, { field: msg.field, value: msg.value, widgetId: msg.widgetId }));
        setCrossFilter(activePageId, nextCrossFilter(activePage.crossFilter, { field: msg.field, value: msg.value, widgetId: msg.widgetId, multi: !!msg.multi }, activePage.clearBehavior));
        setDrillthroughMenu(null);
      } else if (msg.type === "drillthrough") {
        const sourceWidget = widgets.find((w) => w.id === msg.widgetId);
        if (!sourceWidget) return;
        setDrillthroughMenu({
          field: msg.field,
          value: msg.value,
          widgetId: msg.widgetId ?? null,
          x: Math.max(0, sourceWidget.x + sourceWidget.width - 220),
          y: sourceWidget.y + 8,
        });
      } else if (msg.type === "drilldown") {
        if (!msg.widgetId) return;
        // a row opened under another drills with the names of its ancestors, then its own
        const path = Array.isArray(msg.path) && msg.path.length > 0 ? msg.path.map(String) : [String(msg.value)];
        setWidgets((prev) =>
          prev.map((w) => (w.id === msg.widgetId ? { ...w, drillPath: [...(w.drillPath ?? []), ...path], expandedRows: undefined } : w)),
        );
      } else if (msg.type === "expand-row") {
        if (!msg.widgetId) return;
        // the matrix sends the keys of the rows that are open once the arrow is pressed
        let open: unknown;
        try { open = JSON.parse(String(msg.value)); } catch { return; }
        if (!Array.isArray(open)) return;
        const keys = open.map(String);
        setWidgets((prev) => prev.map((w) => (w.id === msg.widgetId ? { ...w, expandedRows: keys.length > 0 ? keys : undefined } : w)));
      }
    }
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [activePage.crossFilter, activePage.clearBehavior, activePageId, setCrossFilter, widgets, setWidgets]);

  const navigateDrillthrough = useCallback(
    (targetPageId: string) => {
      if (!drillthroughMenu) return;
      const { field, value } = drillthroughMenu;
      const target = pages.find((p) => p.id === targetPageId);
      // the clicked value, and — on a page that keeps filters — what was filtered and selected on this one
      const added = drillthroughConditions(activePage, target ?? {}, field, value, createFilterId);
      setDrillthroughContext({ field, value, returnPageId: activePageId, addedConditionIds: added.map((c) => c.id) });
      setFilterConditionsForPage(targetPageId, (prev) => [...prev, ...added]);
      setActivePageId(targetPageId);
      setSelectedId(null);
      setDrillthroughMenu(null);
    },
    [drillthroughMenu, activePageId, activePage, pages, setFilterConditionsForPage],
  );

  const goBackFromDrillthrough = useCallback(() => {
    if (!drillthroughContext) return;
    setFilterConditionsForPage(activePageId, (prev) => withoutDrillthrough(prev, drillthroughContext));
    setActivePageId(drillthroughContext.returnPageId);
    setSelectedId(null);
    setDrillthroughContext(null);
  }, [drillthroughContext, activePageId, setFilterConditionsForPage]);

  // A slicer changed: it takes the change, and every slicer in its sync group (any page) takes it too.
  const handleSlicerPatch = useCallback(
    (widgetId: string, patch: Partial<DashboardWidget>) => {
      setPages((prev) => {
        const next = prev.map((p) => (p.id === activePageId ? { ...p, widgets: p.widgets.map((w) => (w.id === widgetId ? { ...w, ...patch } : w)) } : p));
        const source = next.find((p) => p.id === activePageId)?.widgets.find((w) => w.id === widgetId);
        return source ? syncSlicerSelections(next, source) : next;
      });
    },
    [activePageId],
  );
  const handleSlicerSelectionChange = useCallback(
    (widgetId: string, values: (string | number)[]) => handleSlicerPatch(widgetId, { sliceSelection: values }),
    [handleSlicerPatch],
  );

  // The viewer's own bookmarks, and the chart types they switched visuals to, belong to this browser (see viewerState.ts), not to the dashboard.
  const [personalBookmarks, setPersonalBookmarks] = useState<DashboardBookmark[]>([]);
  // Whether the filters this viewer sets are kept (in this browser) and put back when the dashboard is opened again.
  const [rememberView, setRememberView] = useState(false);
  const allBookmarks = useMemo(() => [...bookmarks, ...personalBookmarks], [bookmarks, personalBookmarks]);

  const captureBookmark = useCallback(
    (name: string, options: { group?: string; personal?: boolean } = {}) => {
      // taken from the page as it is, hidden visuals and all (the derived list leaves out the ones a condition hides, which a bookmark must not forget)
      const bookmark = bookmarkOfPage(createFilterId(), name, { id: activePageId, widgets: activePage.widgets, filterConditions: activePage.filterConditions, crossFilter: activePage.crossFilter }, selectedId, { parameters, ...options });
      if (options.personal) setPersonalBookmarks((prev) => [...prev, bookmark]);
      else setBookmarks((prev) => [...prev, bookmark]);
    },
    [activePage.widgets, activePageId, activePage.filterConditions, activePage.crossFilter, selectedId, parameters],
  );

  const applyBookmark = useCallback((b: DashboardBookmark) => {
    setPages((prev) => applyBookmarkToPages(prev, b));
    setParameters((prev) => applyBookmarkToParameters(prev, b));
    setActivePageId(b.pageId);
    setSelectedId(b.selectedWidgetId);
  }, []);

  const deleteBookmark = useCallback((id: string) => {
    setBookmarks((prev) => prev.filter((b) => b.id !== id));
    setPersonalBookmarks((prev) => prev.filter((b) => b.id !== id));
  }, []);

  const updateBookmarkCaption = useCallback((bookmarkId: string, caption: string) => {
    setBookmarks((prev) => prev.map((b) => (b.id === bookmarkId ? { ...b, caption } : b)));
  }, []);

  // Jumps the StoryPlayer bar to a given step and replays that step's bookmark.
  const goToStoryStep = useCallback(
    (storyId: string, stepIndex: number) => {
      const story = stories.find((s) => s.id === storyId);
      if (!story) return;
      const step = storyStep(story, bookmarks, stepIndex);
      if (step.bookmark) applyBookmark(step.bookmark);
      setActiveStory({ storyId, stepIndex: step.stepIndex });
    },
    [stories, bookmarks, applyBookmark],
  );

  const playStory = useCallback((storyId: string) => goToStoryStep(storyId, 0), [goToStoryStep]);

  // A slide show plays a story's steps one after another and stops at the end (or goes round).
  const [slideshow, setSlideshow] = useState<{ storyId: string; seconds: number; loop: boolean } | null>(null);
  useEffect(() => {
    if (!slideshow) return;
    const story = stories.find((s) => s.id === slideshow.storyId);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the story was taken away: the show ends
    if (!story) { setSlideshow(null); return; }
    const current = activeStory?.storyId === story.id ? activeStory.stepIndex : 0;
    const next = nextSlide(story, current, slideshow.loop);
    const timer = setTimeout(() => { if (next === null) setSlideshow(null); else goToStoryStep(story.id, next); }, slideshow.seconds * 1000);
    return () => clearTimeout(timer);
  }, [slideshow, activeStory, stories, goToStoryStep]);

  const addPage = useCallback(() => {
    const page = createDashboardPage(`Dashboard ${pages.length + 1}`);
    setPages((prev) => [...prev, page]);
    setActivePageId(page.id);
    setSelectedId(null);
  }, [pages.length]);

  const duplicatePage = useCallback((id: string) => {
    setPages((prev) => {
      const src = prev.find((p) => p.id === id);
      if (!src) return prev;
      const clone: DashboardPage = {
        ...src,
        id: crypto.randomUUID(),
        name: `${src.name} copy`,
        widgets: src.widgets.map((w) => ({ ...w, id: crypto.randomUUID(), research: undefined })),
      };
      const idx = prev.findIndex((p) => p.id === id);
      const next = [...prev];
      next.splice(idx + 1, 0, clone);
      setActivePageId(clone.id);
      return next;
    });
    setSelectedId(null);
  }, []);

  const renamePage = useCallback((id: string, name: string) => {
    setPages((prev) => prev.map((p) => (p.id === id ? { ...p, name } : p)));
  }, []);

  const removePage = useCallback(
    (id: string) => {
      setPages((prev) => {
        if (prev.length <= 1) return prev; // always keep at least one page
        const next = prev.filter((p) => p.id !== id);
        if (id === activePageId) {
          setActivePageId(next[0].id);
          setSelectedId(null);
        }
        return next;
      });
    },
    [activePageId],
  );

  const switchPage = useCallback(
    (id: string) => {
      if (id === activePageId) return;
      setActivePageId(id);
      setSelectedId(null);
    },
    [activePageId],
  );

  // Lets users fix numeric-but-categorical columns (e.g. "Year") that the
  // auto-detector below classifies as measures — keyed by dataset so the same
  // column name in different datasets can't collide.
  const [fieldTypeOverrides, setFieldTypeOverrides] = useState<Record<string, "dimension" | "measure">>({});
  // One-time notices already dismissed. A dashboard made after the D4 change starts with it; a saved one without the key is told once (see D4Notice).
  const [acknowledgedNotices, setAcknowledgedNotices] = useState<string[]>(["d4"]);

  // ── Calculated fields (Tableau-style formula fields, scoped per dataset) ───
  const [ownCalculatedFields, setCalculatedFields] = useState<CalculatedField[]>([]);
  // The measures saved on the datasets are calculated fields too, so every chart that reads a dashboard's own calculated fields reads these. They live on
  // the dataset (lib/formula/datasetMeasures.ts), not in the dashboard document, so another dashboard on the same data sees them.
  const datasets = useDatasetStore((s) => s.datasets);
  const setDatasetMeasures = useDatasetStore((s) => s.setMeasures);
  const datasetMeasureFields = useMemo(() => Object.values(datasets).flatMap((d) => measuresAsFields(d.id, d.measures)), [datasets]);
  // The bins and groups saved on the datasets are calculated dimensions too, for the same reason (lib/formula/datasetFields.ts).
  const setDatasetFields = useDatasetStore((s) => s.setFields);
  const datasetFieldCalcs = useMemo(() => Object.values(datasets).flatMap((d) => fieldsAsCalculated(d.id, d.fields)), [datasets]);
  const calculatedFields = useMemo(() => [...ownCalculatedFields, ...datasetMeasureFields, ...datasetFieldCalcs], [ownCalculatedFields, datasetMeasureFields, datasetFieldCalcs]);
  // The number format a chart falls back on when it sets none: the measure's own, else its column's format saved with the dataset's current version.
  const versions = useDatasetStore((s) => s.versions);
  const defaultFormats = useMemo(() => {
    const out: Record<string, ReturnType<typeof defaultFormatFor>> = {};
    for (const w of widgets) {
      const dataset = w.datasetId ? datasets[w.datasetId] : undefined;
      // a list that swaps the measure gives the format of the item picked (Sales as currency, Margin as a percentage); else the swapped-in measure's own
      const swapped = resolveWidgetShelvesForParams(w, parameters);
      out[w.id] = formatOfSwitchedMeasure(w, parameters) ?? defaultFormatFor([...swapped.shelves.rows, ...swapped.shelves.columns], dataset, dataset ? versions[dataset.currentVersionId]?.columnFormats : undefined);
    }
    return out;
  }, [widgets, datasets, versions, parameters]);

  const addCalculatedField = useCallback(
    (datasetId: string, name: string, expression: string, resultType: "measure" | "dimension") => {
      setCalculatedFields((prev) => [...prev, { id: createCalculatedFieldId(), name, expression, resultType, datasetId }]);
    },
    [],
  );

  const updateCalculatedField = useCallback(
    (id: string, updates: Partial<Pick<CalculatedField, "name" | "expression" | "resultType">>) => {
      setCalculatedFields((prev) => prev.map((c) => (c.id === id ? { ...c, ...updates } : c)));
    },
    [],
  );

  const removeCalculatedField = useCallback((id: string) => {
    setCalculatedFields((prev) => prev.filter((c) => c.id !== id));
  }, []);

  // ── Persistence — restore + autosave the whole dashboard with the project ──
  // See lib/dashboard-store.ts for where this actually lives (a project
  // asset, mirrored to .dlway/visualizations/dashboard.json for disk-backed
  // folders). Every piece of state above starts at its SSR-safe default
  // (blank single page, no filters/bookmarks/etc.) — deliberately NOT read
  // from localStorage in a useState lazy initializer, because this component
  // is server-rendered for the initial HTML (it's "use client" but still
  // SSR'd) and localStorage doesn't exist on the server. Reading it in an
  // initializer would make the client's first render produce different
  // output than what the server sent, i.e. a hydration mismatch. Loading it
  // here instead, in an effect that only ever runs client-side after mount,
  // is the correct place for exactly that reason.
  useEffect(() => {
    const doc = loadDashboardDocument();
    if (!doc) return;
    /* eslint-disable react-hooks/set-state-in-effect -- restoring client-only
       persisted state post-mount (see the comment above); not something the
       component could compute during its own render without breaking SSR. */
    // the viewer's own state goes back on top of the dashboard: their filters (when they asked for that), their bookmarks and the chart types they chose
    const viewerProject = getActiveProjectId();
    const remembered = viewerProject ? isViewRemembered(viewerProject) : false;
    const viewer = viewerProject ? loadViewerState(viewerProject) : null;
    const restored = applyViewerState(doc.pages, doc.globalFilters ?? [], doc.parameters ?? [], remembered ? viewer : null);
    setRememberView(remembered);
    setPersonalBookmarks(viewer?.bookmarks ?? []);
    setViewerChartTypes(viewer?.chartTypes ?? {});
    setPages(restored.pages);
    setActivePageId(doc.activePageId && doc.pages.some((p) => p.id === doc.activePageId) ? doc.activePageId : doc.pages[0].id);
    setGlobalFilters(restored.globalFilters);
    setBookmarks(doc.bookmarks ?? []);
    setStories(doc.stories ?? []);
    setDashboardVersions(doc.versions ?? []);
    setQaTerms(doc.qaTerms ?? []);
    setQaSynonyms(doc.qaSynonyms ?? {});
    designSeen.current = null; // what was loaded is where the history starts, not an edit
    setParameters(restored.parameters);
    setFieldTypeOverrides(doc.fieldTypeOverrides ?? {});
    setCalculatedFields(doc.calculatedFields ?? []);
    setAcknowledgedNotices(doc.acknowledgedNotices ?? []);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  useEffect(() => {
    const projectId = getActiveProjectId(); if (!projectId) return;
    const handle = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId: string; document: DashboardDocument }>).detail;
      if (detail.projectId !== projectId) return;
      const doc = detail.document;
      setPages(doc.pages.map(withCanvasSize)); setActivePageId(doc.activePageId);
      setGlobalFilters(doc.globalFilters); setBookmarks(doc.bookmarks); setStories(doc.stories ?? []); setDashboardVersions(doc.versions ?? []);
      designSeen.current = null;
      setParameters(doc.parameters); setCalculatedFields(doc.calculatedFields); setFieldTypeOverrides(doc.fieldTypeOverrides);
      if (doc.acknowledgedNotices) setAcknowledgedNotices(doc.acknowledgedNotices);
    };
    window.addEventListener(DASHBOARD_EXTERNAL, handle);
    return () => { window.removeEventListener(DASHBOARD_EXTERNAL, handle); clearDashboardDraft(projectId); };
  }, []);
  // The viewer's state is written to this browser as it changes (after a pause, so a slider is not written at every step).
  const viewerLoadedRef = useRef(false);
  useEffect(() => {
    const project = getActiveProjectId();
    if (!project) return;
    // the first pass runs before the dashboard has been loaded: it must not overwrite what is kept with a blank page
    if (!viewerLoadedRef.current) { viewerLoadedRef.current = true; return; }
    const timer = setTimeout(() => {
      setViewRemembered(project, rememberView);
      const state = rememberView
        ? captureViewerState(pages, globalFilters, parameters, { chartTypes: viewerChartTypes, bookmarks: personalBookmarks })
        : { ...captureViewerState([], [], [], { chartTypes: viewerChartTypes, bookmarks: personalBookmarks }) };
      saveViewerState(project, state);
    }, 300);
    return () => clearTimeout(timer);
  }, [pages, globalFilters, parameters, rememberView, viewerChartTypes, personalBookmarks]);

  const copyViewLink = useCallback(() => {
    const query = queryFromView([...globalFilters, ...activePage.filterConditions.filter((c) => c.scope === "page")], parameters);
    const link = `${window.location.origin}${window.location.pathname}${query ? `?${query}` : ""}`;
    void navigator.clipboard?.writeText(link).then(() => toast.success("Link copied"), () => toast.error("The link could not be copied"));
  }, [globalFilters, activePage.filterConditions, parameters]);

  // Undo and redo of what is built on the canvas (dashboard/history.ts): the design of the pages is watched, and each edit leaves the pages as they were as a step to go back to.
  const [history, setHistory] = useState<DesignHistory>(emptyHistory);
  const designSeen = useRef<{ key: string; pages: DashboardPage[]; at: number | null } | null>(null);
  useEffect(() => {
    const key = designOf(pages);
    const seen = designSeen.current;
    if (!seen) {
      // eslint-disable-next-line react-hooks/immutability -- a note kept between renders
      designSeen.current = { key, pages, at: null };
      return;
    }
    if (key === seen.key) {
      designSeen.current = { ...seen, pages }; // only what a viewer sets by looking changed: not an edit
      return;
    }
    const now = Date.now();
    setHistory((h) => recordEdit(h, seen.pages, seen.at, now));
    designSeen.current = { key, pages, at: now };
  }, [pages]);
  const undo = useCallback(() => {
    const step = undoEdit(history, pages);
    if (!step) return;
    // eslint-disable-next-line react-hooks/immutability -- a note kept between renders
    designSeen.current = null;
    setHistory(step.history);
    setPages(step.pages);
    setActivePageId((id) => (step.pages.some((p) => p.id === id) ? id : step.pages[0].id));
  }, [history, pages]);
  const redo = useCallback(() => {
    const step = redoEdit(history, pages);
    if (!step) return;
    // eslint-disable-next-line react-hooks/immutability -- a note kept between renders
    designSeen.current = null;
    setHistory(step.history);
    setPages(step.pages);
    setActivePageId((id) => (step.pages.some((p) => p.id === id) ? id : step.pages[0].id));
  }, [history, pages]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (key === "y" || (key === "z" && e.shiftKey)) { e.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);
  // named versions: the dashboard as it is now, kept under a name; going back to one keeps the dashboard as it was just before
  const snapshotNow = useCallback((): VersionSnapshot => ({ pages, activePageId, globalFilters, bookmarks, stories, parameters }), [pages, activePageId, globalFilters, bookmarks, stories, parameters]);
  const saveVersion = useCallback((name: string) => setDashboardVersions((prev) => addVersion(prev, { id: createFilterId(), name, at: Date.now(), snapshot: snapshotNow() })), [snapshotNow]);
  const restoreVersion = useCallback(
    (id: string) => {
      const version = dashboardVersions.find((v) => v.id === id);
      if (!version) return;
      const s = version.snapshot;
      setDashboardVersions((prev) => addVersion(prev, { id: createFilterId(), name: `Before restoring “${version.name}”`, at: Date.now(), auto: true, snapshot: snapshotNow() }));
      // eslint-disable-next-line react-hooks/immutability -- a note kept between renders
      designSeen.current = null;
      setHistory((h) => ({ past: [...h.past, pages].slice(-100), future: [] }));
      setPages(s.pages);
      setActivePageId(s.pages.some((p) => p.id === s.activePageId) ? s.activePageId : s.pages[0].id);
      setGlobalFilters(s.globalFilters);
      setBookmarks(s.bookmarks);
      setStories(s.stories);
      setParameters(s.parameters);
    },
    [dashboardVersions, snapshotNow, pages],
  );

  // branches: a version that remembers where it started, so it can be merged back: the changes made on either side are kept, and the ones both made differently are asked about
  const startBranch = useCallback((name: string) => { const snap = snapshotNow(); setDashboardVersions((prev) => addVersion(prev, { id: createFilterId(), name: `Branch: ${name}`, at: Date.now(), snapshot: snap, base: snap, branch: name })); }, [snapshotNow]);
  const updateBranch = useCallback((id: string) => setDashboardVersions((prev) => prev.map((v) => (v.id === id ? { ...v, snapshot: snapshotNow(), at: Date.now() } : v))), [snapshotNow]);
  const mergeBranch = useCallback(
    (id: string, resolutions: Record<string, Resolution>) => {
      const version = dashboardVersions.find((v) => v.id === id);
      if (!version?.base) return null;
      const [base, ours, theirs] = snapshotsToMerge(version.base, snapshotNow(), version.snapshot);
      const result = mergeDashboards(base, ours, theirs, resolutions);
      if (result.conflicts.length > 0) return result;
      const s = result.merged;
      setDashboardVersions((prev) => addVersion(prev, { id: createFilterId(), name: `Before merging “${version.branch}”`, at: Date.now(), auto: true, snapshot: snapshotNow() }));
      // eslint-disable-next-line react-hooks/immutability -- a note kept between renders
      designSeen.current = null;
      setHistory((h) => ({ past: [...h.past, pages].slice(-100), future: [] }));
      setPages(s.pages);
      setGlobalFilters(s.globalFilters);
      setBookmarks(s.bookmarks);
      setStories(s.stories);
      setParameters(s.parameters);
      setActivePageId((current) => (s.pages.some((p) => p.id === current) ? current : s.pages[0].id));
      return result;
    },
    [dashboardVersions, snapshotNow, pages],
  );

  const skipNextAutosaveRef = useRef(true);
  const saverRef = useRef(createDashboardSaver());
  useEffect(() => {
    if (skipNextAutosaveRef.current) {
      // Skip the save that would otherwise fire immediately on mount, before
      // the hydration effect above has had a chance to load anything (its
      // setState calls land on the NEXT render, re-firing this effect with
      // the real data — this only skips the very first, pre-hydration pass).
      skipNextAutosaveRef.current = false;
      return;
    }
    const projectId = getActiveProjectId(); if (!projectId) return;
    const document = {
        pages,
        activePageId,
        globalFilters,
        bookmarks,
        stories,
        versions: dashboardVersions,
        qaTerms,
        qaSynonyms,
        parameters,
        calculatedFields: ownCalculatedFields,
        fieldTypeOverrides,
        acknowledgedNotices,
      };
    publishDashboardDraft(projectId, document);
    saverRef.current.schedule(document, projectId);
  }, [pages, activePageId, globalFilters, bookmarks, stories, dashboardVersions, qaTerms, qaSynonyms, parameters, ownCalculatedFields, fieldTypeOverrides, acknowledgedNotices]);
  // Switching project (or leaving the Studio) removes the dashboard before an edit made just now has been
  // saved. Write it then, to the project it was made in, instead of dropping it.
  useEffect(() => {
    const saver = saverRef.current;
    return () => saver.flush();
  }, []);

  // ── Multi-dataset cache ──────────────────────────────────────────────────────
  const [rawDatasetCache, setDatasetCache] = useState<
    Record<string, SharedDataset>
  >({});
  // Looking as a role: the columns a masking rule hides from it are masked in every number and list the dashboard draws, while the data itself is whole.
  const viewAs = useViewAs(Object.keys(rawDatasetCache));
  const datasetCache = useMemo(() => {
    const liveIds = new Set(sources.map((source) => source.id));
    const out: Record<string, SharedDataset> = Object.fromEntries(Object.entries(rawDatasetCache).filter(([id]) => liveIds.has(id)));
    if (!viewAs.hasMasks) return out;
    for (const [id, rules] of Object.entries(viewAs.rules)) {
      const table = out[id];
      if (table) out[id] = { ...table, records: maskRecords(table.records as Record<string, unknown>[], rules, viewAs.role) } as SharedDataset;
    }
    return out;
  }, [rawDatasetCache, sources, viewAs.hasMasks, viewAs.rules, viewAs.role]);
  const [loadingIds, setLoadingIds] = useState<Set<string>>(new Set());
  const [errorIds, setErrorIds] = useState<Record<string, string>>({});
  // The order a dataset keeps for the values of a column or field (Low, Medium, High), for the first field on each chart's category axis.
  const valueOrders = useMemo(() => {
    const out: Record<string, string[] | undefined> = {};
    for (const w of widgets) {
      const orders = w.datasetId ? datasets[w.datasetId]?.valueOrders : undefined;
      const category = w.shelves.columns[0];
      let order = orders && category ? orders[category.name] : undefined;
      // A true/false category is two entries in a fixed order, No then Yes, so it reads the same on every chart (and its two colours stay put).
      if (!order && category?.booleanWords && w.datasetId) {
        const records = datasetCache[w.datasetId]?.records;
        if (records) order = booleanCategoryOrder(records.map((r) => r[category.id]));
      }
      out[w.id] = order;
    }
    return out;
  }, [widgets, datasets, datasetCache]);

  // ── Aggregation cache (cursor + database inline) ──────────────────────────
  // Declared before the dataset effect below, which clears entries when a dataset gets a new version.
  const [aggregateCache, setAggregateCache] = useState<
    Record<string, AggregateResult>
  >({});
  const [aggregating, setAggregating] = useState<Set<string>>(new Set());

  // ── The data engine ─────────────────────────────────────────────────────────
  // A dataset too big to hold here is read into the data engine (dashboard/engine/engineTable.ts) and every chart on it is worked out there, filters and all;
  // engineTick counts the answers that came back, so a chart waiting for one is drawn again.
  const [engineTick, setEngineTick] = useState(0);
  const [dashboardEngine] = useState(() => new DashboardEngine(getActiveProjectId, () => setEngineTick((tick) => tick + 1)));
  useEffect(() => () => void dashboardEngine.close(), [dashboardEngine]);

  // The dataset version each cached dataset was loaded from. A dataset that gets a new version (an
  // upload, a transform, or a pipeline's dashboard refresh) is dropped from the caches below and
  // loaded again — otherwise an open dashboard would keep drawing the rows it first read.
  const loadedVersionRef = useRef<Record<string, string>>({});
  const latestSources = useRef(sources);
  useEffect(() => { latestSources.current = sources; }, [sources]);

  // Resolve any dataset needed by any widget (samples for inline/cursor)
  useEffect(() => {
    const neededIds = new Set(
      widgets.map((w) => w.datasetId).filter(Boolean) as string[],
    );
    const staleIds = [...neededIds].filter((id) => {
      const loaded = loadedVersionRef.current[id];
      const source = sources.find((s) => s.id === id);
      const current = source?.versionId;
      return (!source && (!!rawDatasetCache[id] || !!errorIds[id] || !!loadedVersionRef.current[id])) || (!!loaded && !!current && loaded !== current && !loadingIds.has(id));
    });
    if (staleIds.length > 0) {
      for (const id of staleIds) {
        delete loadedVersionRef.current[id];
        sharedChartResults.invalidate(id); // the data was refreshed: what was worked out from it goes
      }
      const staleWidgets = new Set(widgets.filter((w) => w.datasetId && staleIds.includes(w.datasetId)).map((w) => w.id));
      setDatasetCache((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => !staleIds.includes(id))));
      setErrorIds((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => !staleIds.includes(id))));
      setAggregateCache((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !staleWidgets.has(key.split(":")[0]))));
      return; // the state changes above re-run this effect, which then loads the new version
    }
    neededIds.forEach((id) => {
      const held = sources.find((s) => s.id === id);
      // the engine let its tables go (the dashboard was closed and opened again): read the table into it again
      if (held && (held.access === "cursor" || dashboardEngine.takesInline(held)) && datasetCache[id] && !dashboardEngine.knows(held)) void dashboardEngine.load(held);
      if (datasetCache[id] || loadingIds.has(id) || errorIds[id]) return;
      const source = sources.find((s) => s.id === id);
      if (!source) return;
      if (source.versionId) loadedVersionRef.current[id] = source.versionId;
      setLoadingIds((prev) => new Set(prev).add(id));
      // A table too big for the page is read into the data engine, and the page keeps its first rows as the engine reads them, so a slicer's values and a filter's
      // matches are the engine's own. The engine is told now, not once the file is found, so the streamed aggregation below (in this same render) leaves the table to it.
      // A large inline table (the page holds every row) is read into the engine too where the engine is the quicker (takesInline), and the page keeps all its rows.
      const inEngine = source.access === "cursor" || dashboardEngine.takesInline(source) ? dashboardEngine.load(source) : null;
      const resolve = assertDataSourceAvailable(source).then(async () => {
        if (source.access === "inline") return inlineToShared(source);
        await inEngine;
        return dashboardEngine.sampleFor(id) ?? cursorToShared(source);
      });
      const isCurrent = () => latestSources.current.some((item) => item.id === id && item.versionId === source.versionId && item.blobKey === source.blobKey);
      resolve
        .then((ds) => { if (isCurrent()) setDatasetCache((prev) => ({ ...prev, [id]: ds })); })
        .catch((err) =>
          isCurrent() && setErrorIds((prev) => ({
            ...prev,
            [id]: err instanceof Error ? err.message : String(err),
          })),
        )
        .finally(() =>
          setLoadingIds((prev) => {
            const n = new Set(prev);
            n.delete(id);
            return n;
          }),
        );
    });
  }, [widgets, sources, datasetCache, rawDatasetCache, loadingIds, errorIds, dashboardEngine]);

  // Recheck files on arrival and tab focus as well as on first load. A browser-storage file
  // can disappear while this mounted panel is hidden; cached rows must not keep drawing it.
  useEffect(() => {
    if (!active) return;
    let generation = 0;
    let disposed = false;
    const check = async () => {
      if (document.visibilityState === "hidden") return;
      const request = ++generation;
      const ids = [...new Set(widgets.map((widget) => widget.datasetId).filter((id): id is string => !!id))];
      const results = await Promise.all(ids.map(async (id) => {
        const source = sources.find((item) => item.id === id);
        if (!source) return { id, error: "Dataset unavailable. Restore it in Data Hub." };
        try { await assertDataSourceAvailable(source); return { id, error: null }; }
        catch (error) { return { id, error: error instanceof Error ? error.message : "Dataset unavailable." }; }
      }));
      if (disposed || request !== generation) return;
      const failed = new Set(results.filter((item) => item.error).map((item) => item.id));
      setErrorIds((previous) => {
        const next = { ...previous };
        for (const result of results) {
          if (result.error) next[result.id] = result.error;
          else delete next[result.id];
        }
        return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
      });
      if (failed.size) {
        for (const id of failed) sharedChartResults.invalidate(id);
        setDatasetCache((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => !failed.has(id))));
        const affected = new Set(widgets.filter((widget) => widget.datasetId && failed.has(widget.datasetId)).map((widget) => widget.id));
        setAggregateCache((previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => !affected.has(key.split(":")[0]))));
      }
    };
    const onFocus = () => { void check(); };
    void check();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => { disposed = true; window.removeEventListener("focus", onFocus); document.removeEventListener("visibilitychange", onFocus); };
  }, [active, widgets, sources]);

  // ── Automatic refresh ─────────────────────────────────────────────────────
  // Datasets read through a cursor (a database, a large file) can change without this browser being told; a check reads them again and compares a fingerprint of the rows. Datasets that live in the library
  // already follow their newest version (above), so they have nothing to check.
  const latestForRefresh = useRef({ widgets, sources });
  useEffect(() => {
    latestForRefresh.current = { widgets, sources };
  });
  const autoRefresh = useAutoRefresh<SharedDataset>({
    projectId: getActiveProjectId() ?? null,
    probe: async () => {
      const { widgets: ws, sources: ss } = latestForRefresh.current;
      const ids = [...new Set(ws.map((w) => w.datasetId).filter((id): id is string => !!id))];
      const out: { id: string; signature: string; data: SharedDataset }[] = [];
      for (const id of ids) {
        const source = ss.find((s) => s.id === id);
        // A dataset the data engine holds is read again when its version changes (the engine keys its table by version), not probed here.
        if (!source || source.access !== "cursor" || dashboardEngine.holds(id)) continue;
        const data = await cursorToShared(source);
        out.push({ id, signature: signatureOfRows(data.headers, data.rows), data });
      }
      return out;
    },
    apply: (changed) => {
      const ids = new Set(changed.map((c) => c.id));
      for (const { id } of changed) sharedChartResults.invalidate(id);
      setDatasetCache((prev) => ({ ...prev, ...Object.fromEntries(changed.map((c) => [c.id, c.data])) }));
      const touched = new Set(latestForRefresh.current.widgets.filter((w) => w.datasetId && ids.has(w.datasetId)).map((w) => w.id));
      setAggregateCache((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !touched.has(key.split(":")[0]))));
    },
  });
  const seedRefresh = autoRefresh.seed;
  useEffect(() => {
    const known: Record<string, string> = {};
    for (const [id, ds] of Object.entries(datasetCache)) if (sources.find((s) => s.id === id)?.access === "cursor") known[id] = signatureOfRows(ds.headers, ds.rows);
    seedRefresh(known);
  }, [datasetCache, sources, seedRefresh]);

  // A list parameter taken from a field follows the data: its values are refreshed when the dataset is loaded or changes.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the values follow the data once it is loaded
    setParameters((prev) => refreshListParameters(prev, (id) => datasetCache[id]?.records as Record<string, unknown>[] | undefined));
  }, [datasetCache]);

  // A link can carry filters and parameter values (?Region=East&param.Discount=0.1): they are applied once, when the data is loaded and the fields are known.
  const linkAppliedRef = useRef(false);
  useEffect(() => {
    if (linkAppliedRef.current || typeof window === "undefined" || !window.location.search) return;
    const headers = [...new Set(Object.values(datasetCache).flatMap((d) => d.headers))];
    if (headers.length === 0) return;
    linkAppliedRef.current = true;
    const { conditions, parameters: named } = filtersFromQuery(window.location.search, headers, createFilterId);
    /* eslint-disable react-hooks/set-state-in-effect -- the link is applied once, when the data is there */
    if (conditions.length > 0) setGlobalFilters((prev) => [...prev, ...conditions]);
    if (Object.keys(named).length > 0) setParameters((prev) => applyQueryParameters(prev, named));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [datasetCache]);

  // Database API wrapper (same as DataHub)
  const getValidToken = useAccountStore((state) => state.getValidToken);
  const databaseApi = useCallback(
    async <T,>(url: string, init?: RequestInit): Promise<T> => {
      const token = await getValidToken();
      if (!token) throw new Error("Sign in is required.");
      const res = await fetch(url, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...(init?.headers || {}),
        },
      });
      const body = await res.json().catch(() => null);
      if (!res.ok)
        throw new Error(body?.error || `Request failed with ${res.status}`);
      return body as T;
    },
    [getValidToken],
  );

  // Aggregate cursor or database sources when shelves are configured
  useEffect(() => {
    // Visuals that group the same table by the same field are asked for together (dashboard/queryBatching.ts): one question with every measure, each visual cut its own columns from the answer.
    const wanted: (AggregationRequest & { isDb: boolean })[] = [];
    widgets.forEach((widget) => {
      const widgetSource = sources.find((s) => s.id === widget.datasetId);
      // a table the data engine holds is worked out there, with every filter (chartData.ts)
      if (widgetSource?.access === "cursor" && dashboardEngine.holds(widgetSource.id)) return;
      // The question a chart puts to a database or streamed source is worked out in one place (dashboard/streamedRequests.ts), so a pipeline's dashboard refresh asks the same ones.
      const request = streamedRequestFor(widget, widgetSource, calculatedFields);
      if (!request || aggregateCache[request.key] || aggregating.has(request.key)) return;
      wanted.push(request);
    });
    for (const batch of batchAggregations(wanted)) {
      const source = sources.find((s) => s.id === batch.sourceId);
      if (!source) continue;
      const isDb = wanted.find((w) => w.sourceId === batch.sourceId)?.isDb ?? false;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- noted as the batch is sent
      setAggregating((prev) => new Set([...prev, ...batch.keys]));
      const runAggregation = isDb
        ? aggregateDatabaseDataset(source.connectionId!, source.tableRef!, batch.groupBy, batch.measures, databaseApi)
        : aggregateCursorDataset(source as CursorDataSource, batch.groupBy, batch.measures, undefined, undefined);
      runAggregation
        .then((result) =>
          setAggregateCache((prev) => ({
            ...prev,
            ...Object.fromEntries(batch.keys.map((key) => [key, sliceBatchResult(result, wanted.find((w) => w.key === key)!.measures)])),
          })),
        )
        .catch((err) => {
          console.error("[Dashboard] aggregation failed:", batch.keys, err);
          setErrorIds((prev) => ({ ...prev, ...Object.fromEntries(batch.keys.map((key) => [key, err instanceof Error ? err.message : String(err)])) }));
        })
        .finally(() =>
          setAggregating((prev) => {
            const n = new Set(prev);
            for (const key of batch.keys) n.delete(key);
            return n;
          }),
        );
    }
  }, [widgets, sources, aggregateCache, aggregating, databaseApi, calculatedFields, dashboardEngine, engineTick]);

  // ── Selected widget & its dataset ───────────────────────────────────────────
  const selectedWidget = widgets.find((w) => w.id === selectedId);
  const selectedDataset = selectedWidget?.datasetId
    ? datasetCache[selectedWidget.datasetId]
    : null;

  // Build dimensions/measures from the selected widget's dataset (for the FieldList).
  // Year-like numeric columns auto-detect as dimensions (looksLikeYearColumn);
  // any other numeric-but-categorical column still lands as a measure by
  // default — users can flip either way via fieldTypeOverrides (FieldList's
  // convert button).
  // The dimensions and measures a dataset offers: each column is a measure when it holds numbers (unless told otherwise) and a dimension when not, with the calculated fields of the dataset.
  const fieldsFor = useCallback(
    (datasetId: string | null): { activeDimensions: Field[]; activeMeasures: Field[] } => {
      const dataset = datasetId ? datasetCache[datasetId] : null;
      if (!dataset || !datasetId) return { activeDimensions: [] as Field[], activeMeasures: [] as Field[] };
      const selectedDataset = dataset;
      const dims: Field[] = [];
    const meas: Field[] = [];
    selectedDataset.headers.forEach((h) => {
      const override = fieldTypeOverrides[`${datasetId}:${h}`];
      const autoIsMeasure = detectColType(selectedDataset, h) === "float64" && !looksLikeYearColumn(selectedDataset, h);
      const t = override ?? (autoIsMeasure ? "measure" : "dimension");
      if (t === "measure") meas.push({ name: h, type: "measure", id: h });
      else {
        // A true/false column (Yes/No, true/false) can be counted as Yes, as a share of Yes or as No, and keeps the words the data uses.
        const words = booleanWordsOf(selectedDataset.records.map((r) => r[h]));
        dims.push({ name: h, type: "dimension", id: h, ...(words ? { booleanWords: words } : {}) });
      }
    });
    const forDataset = calculatedFields.filter((cf) => cf.datasetId === datasetId);
    const formulaMeasures = compileMeasures(forDataset).byId;
    forDataset.forEach((cf) => {
        const id = calculatedFieldColumnId(cf.id);
        const f: Field = { name: cf.name, type: cf.resultType, id, calc: true, ...(formulaMeasures.has(id) ? { formulaMeasure: true } : {}) };
        if (cf.resultType === "measure") meas.push(f);
        else dims.push(f);
    });
    // "Number of rows" is always offered as a value, first, as in Power BI's "Count of <table>".
    return { activeDimensions: dims, activeMeasures: [ROWS_FIELD, ...meas] };
    },
    [datasetCache, fieldTypeOverrides, calculatedFields],
  );
  const { activeDimensions, activeMeasures } = useMemo(() => fieldsFor(selectedWidget?.datasetId ?? null), [fieldsFor, selectedWidget?.datasetId]);

  // ── Asking the data in words (dashboard/qa): the schema of a dataset's fields, the box that reads a question against it, and what it does with an answer.
  const qaCache = useMemo(() => new Map<string, { schema: QaSchema; records: Record<string, unknown>[] }>(), [datasetCache, fieldsFor, qaTerms, qaSynonyms, sources]); // eslint-disable-line react-hooks/exhaustive-deps -- a new cache whenever what the schema is made of changes
  const qaSchemaFor = useCallback(
    (datasetId: string | null) => {
      if (!datasetId) return null;
      const hit = qaCache.get(datasetId);
      if (hit) return hit;
      const dataset = datasetCache[datasetId];
      if (!dataset) return null;
      const { activeDimensions: dims, activeMeasures: meas } = fieldsFor(datasetId);
      const fields = [...dims, ...meas].filter((f) => !f.calc && f.id !== ROWS_FIELD_ID).map((f) => ({ id: f.id, name: f.name, type: f.type, agg: f.agg }));
      const name = sources.find((s) => s.id === datasetId)?.name ?? "data";
      const schema = schemaFromRecords(dataset.records as Record<string, unknown>[], fields, { datasetId, tableName: name.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase() || "data", synonyms: qaSynonyms, terms: qaTerms });
      const entry = { schema, records: dataset.records as Record<string, unknown>[] };
      // eslint-disable-next-line react-hooks/immutability -- the cache is a map that is filled as schemas are made
      qaCache.set(datasetId, entry);
      return entry;
    },
    [qaCache, datasetCache, fieldsFor, sources, qaSynonyms, qaTerms],
  );
  const addQaVisual = useCallback(
    (outcome: QaOutcome, schema: QaSchema, datasetId: string) => {
      if (!outcome.query) return;
      const bottom = Math.max(0, ...activePage.widgets.map((w) => w.y + w.height));
      const visual = queryToVisual(outcome.query, schema, { datasetId, makeId: () => crypto.randomUUID(), at: { x: 20, y: bottom + 16 } });
      setPages((prev) => prev.map((p) => (p.id === activePageId ? { ...p, widgets: [...p.widgets, ...visual.widgets], filterConditions: [...p.filterConditions, ...visual.conditions] } : p)));
      toast.success("Added to the page");
    },
    [activePage.widgets, activePageId],
  );
  const buildQaPage = useCallback((description: string, schema: QaSchema, datasetId: string) => {
    const built = pageFromDescription(description, schema, { datasetId, makeId: () => crypto.randomUUID(), now: new Date() });
    if (!built) {
      toast.error("There is no number in this data to build a page on");
      return;
    }
    setPages((prev) => [...prev, built.page]);
    setActivePageId(built.page.id);
    toast.success(`Built the page “${built.page.name}”`);
  }, []);
  const qaHostFor = useCallback(
    (datasetId: string | null): QaHost => {
      const off = aiOffReason("assist", getActiveProjectId());
      const entry = qaSchemaFor(datasetId);
      if (!entry || !datasetId) return { ask: () => null, suggestions: [], disabledReason: off ?? "Load a dataset to ask it questions." };
      const { schema, records } = entry;
      return {
        ask: (q) => askRecords(q, schema, records, { now: new Date() }),
        suggestions: suggestQuestions(schema),
        disabledReason: off,
        onAddVisual: (outcome) => addQaVisual(outcome, schema, datasetId),
        onBuildPage: (description) => buildQaPage(description, schema, datasetId),
        onTeach: (phrase, meaning) => {
          const result = parseTermDefinition(phrase, meaning, schema);
          if (!result.ok) return result.reason;
          setQaTerms((prev) => withTerm(prev, result.term));
          return null;
        },
        synonymOffers: suggestFieldSynonyms(schema),
        onAddSynonym: (id, synonym) => setQaSynonyms((prev) => ({ ...prev, [id]: [...new Set([...(prev[id] ?? []), synonym])] })),
        fieldNames: Object.fromEntries(schema.fields.map((f) => [f.id, f.name])),
      };
    },
    [qaSchemaFor, addQaVisual, buildQaPage],
  );
  // A write-back table: the rows of its dataset with the editable columns as boxes; Save writes a new version of the dataset.
  const writebackHostFor = useCallback(
    (widget: DashboardWidget): WritebackHost | null => {
      const datasetId = widget.datasetId;
      const projectId = getActiveProjectId();
      const table = datasetId ? datasetCache[datasetId] : undefined;
      const source = sources.find((s) => s.id === datasetId);
      if (!datasetId || !table || !projectId || !source?.versionId) return null;
      const m = widget.marks;
      const keys = m.writebackKeys ?? [];
      const config = { keyColumns: keys, editableColumns: m.writebackColumns ?? [], allowNewRows: m.writebackNewRows, editors: m.writebackEditors };
      const person = personName();
      const roles = viewAs.role ? [viewAs.role] : [];
      const hidden = new Set((viewAs.rules[datasetId] ?? []).filter((r) => !seesFull(r, viewAs.role)).map((r) => r.column));
      let disabledReason: string | undefined;
      if (!mayWriteBack(config, person, roles)) disabledReason = "You are not on the list of people who can save changes here.";
      else if (keys.some((k) => hidden.has(k))) disabledReason = "A key column is hidden from this role, so the rows can't be told apart.";
      return {
        columns: table.headers.map((name) => ({ name, key: keys.includes(name), editable: config.editableColumns.includes(name) && !keys.includes(name) && !hidden.has(name) })),
        rows: table.records as WritebackHost["rows"],
        allowNewRows: !!m.writebackNewRows,
        disabledReason,
        save: async (edits, newRows) => {
          const result = await saveWriteback({ projectId, datasetId, baseVersionId: source.versionId!, config, edits, newRows, person, roles, datasetName: source.name });
          if (result.ok) toast.success(result.message);
          else toast.error(result.message);
          return { ok: result.ok, message: result.message };
        },
      };
    },
    [datasetCache, sources, viewAs.role, viewAs.rules],
  );
  // The fields of the selected visual's dataset that nothing in the dashboard uses
  const unusedFieldIds = useMemo(() => {
    const datasetId = selectedWidget?.datasetId;
    if (!datasetId) return undefined;
    const used = fieldsInUse(pages, globalFilters, calculatedFields, parameters).get(datasetId) ?? new Set<string>();
    return new Set([...activeDimensions, ...activeMeasures].filter((f) => !f.calc && f.id !== ROWS_FIELD_ID && !used.has(f.id)).map((f) => f.id));
  }, [pages, globalFilters, calculatedFields, parameters, selectedWidget?.datasetId, activeDimensions, activeMeasures]);
  // A scorecard: the goals of the project with their values, from check-ins or from the data
  const [goals, setGoals] = useState<Goal[]>([]);
  useEffect(() => {
    const projectId = getActiveProjectId();
    if (projectId) void loadGoals(projectId).then(setGoals);
  }, []);
  const scorecardHostFor = useCallback(
    (widget: DashboardWidget): ScorecardHost | null => {
      const projectId = getActiveProjectId();
      if (!projectId) return null;
      const table = widget.datasetId ? datasetCache[widget.datasetId] : undefined;
      const reload = async () => setGoals(await loadGoals(projectId));
      return {
        rows: scorecardOf(goals, { now: Date.now(), records: (id) => datasetCache[id]?.records as Record<string, unknown>[] | undefined }),
        fields: table?.headers ?? [],
        datasetId: widget.datasetId ?? undefined,
        checkIn: async (goalId, input) => {
          const result = await checkInOnGoal(projectId, goalId, input);
          if (result.ok) await reload();
          return { ok: result.ok, message: result.ok ? "Checked in." : result.message };
        },
        addGoal: async (draft) => {
          const result = await saveGoal(projectId, draft);
          if (result.ok) await reload();
          return { ok: result.ok, message: result.ok ? `Added “${result.goal.name}”.` : result.message };
        },
      };
    },
    [goals, datasetCache],
  );
  // "Why is this high?": the drivers of the value of a mark, for the visual's first number (a menu command on a mark)
  const [explanation, setExplanation] = useState<string | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the explanation belongs to the menu it was asked in
    if (!drillthroughMenu) setExplanation(null);
  }, [drillthroughMenu]);
  const explainMark = useCallback(
    (widgetId: string | null, field: string, value: string | number) => {
      const off = aiOffReason("assist", getActiveProjectId());
      if (off) return setExplanation(off);
      const widget = widgets.find((w) => w.id === widgetId);
      const measure = widget?.shelves.rows.find((f) => f.type === "measure" && f.id !== ROWS_FIELD_ID);
      const entry = qaSchemaFor(widget?.datasetId ?? null);
      if (!widget || !measure || !entry) return setExplanation("There is no number in this visual to explain.");
      const fields = entry.schema.fields.map((f) => ({ id: f.id, name: f.name, kind: f.kind, grain: f.grain }));
      const out = explainValue(entry.records, fields, { measure: measure.id, field, value: String(value) });
      setExplanation(out ? out.text : "Nothing in the data to explain that with.");
    },
    [widgets, qaSchemaFor],
  );

  // A new page built from a template, with the dimensions and numbers of the dataset in use.
  const addPageFromTemplate = useCallback(
    (templateId: string) => {
      const datasetId = dataRegistry.activeId;
      const { activeDimensions: dims, activeMeasures: meas } = fieldsFor(datasetId);
      const template = DASHBOARD_TEMPLATES.find((t) => t.id === templateId);
      if (!template) return;
      const page = createDashboardPage(template.label);
      const size = page.canvas ?? fixedCanvas;
      page.widgets = buildFromTemplate(templateId, dims, meas, size, { id: datasetId, name: sources.find((s) => s.id === datasetId)?.name ?? "Dashboard" }, () => crypto.randomUUID());
      setPages((prev) => [...prev, page]);
      setActivePageId(page.id);
      setSelectedId(null);
    },
    [dataRegistry.activeId, fieldsFor, fixedCanvas, sources],
  );


  // Selected dataset's records with calculated-field columns injected — used
  // by the Filters well's value pickers and the calc-field editor's live
  // validation sample, so both see calc fields exactly like real columns.
  const selectedDatasetAugmented = useMemo(() => {
    const datasetId = selectedWidget?.datasetId;
    if (!selectedDataset || !datasetId) return selectedDataset;
    const cfs = calculatedFields.filter((cf) => cf.datasetId === datasetId);
    if (cfs.length === 0) return selectedDataset;
    return { ...selectedDataset, records: augmentRecordsWithCalculatedFields(selectedDataset.records, cfs) };
  }, [selectedDataset, selectedWidget?.datasetId, calculatedFields]);

  // Full-dataset scans for the Marks panel's sort-by-value dropdowns —
  // memoized so they only re-run when the relevant dimension/color field or
  // the dataset itself changes, not on every unrelated Dashboard re-render
  // while the Format tab happens to be open.
  const sortFieldValues = useMemo(() => {
    const dimField = selectedWidget?.shelves.columns.find((f) => f.type === "dimension")?.id;
    if (!dimField || !selectedDatasetAugmented) return [];
    return getDistinctValues(selectedDatasetAugmented.records, dimField, 500);
  }, [selectedWidget, selectedDatasetAugmented]);
  const columnSortFieldValues = useMemo(() => {
    const colorField = selectedWidget?.shelves.color[0]?.id;
    if (!colorField || !selectedDatasetAugmented) return [];
    return getDistinctValues(selectedDatasetAugmented.records, colorField, 500);
  }, [selectedWidget, selectedDatasetAugmented]);

  const handleToggleFieldType = useCallback(
    (field: Field) => {
      if (!selectedWidget?.datasetId) return;
      const key = `${selectedWidget.datasetId}:${field.name}`;
      const nextType = field.type === "dimension" ? "measure" : "dimension";
      setFieldTypeOverrides((prev) => ({ ...prev, [key]: nextType }));
    },
    [selectedWidget],
  );

  // ── Widget manipulation ──────────────────────────────────────────────────────
  const addWidget = useCallback(
    (chartType: string, x: number, y: number) => {
      const width = Math.min(320, canvasSize.width);
      const height = Math.min(280, canvasSize.height);
      const newWidget: DashboardWidget = {
        id: crypto.randomUUID(),
        chartType: chartType as DashboardWidget["chartType"],
        shelves: createShelfState(),
        marks: { ...DEFAULT_MARKS },
        customPalette: undefined,
        datasetId: dataRegistry.activeId, // default to currently active dataset
        x: Math.min(Math.max(0, x), canvasSize.width - width),
        y: Math.min(Math.max(0, y), canvasSize.height - height),
        width,
        height,
      };
      setWidgets((prev) => [...prev, newWidget]);
      setSelectedId(newWidget.id);
    },
    [dataRegistry.activeId, setWidgets, canvasSize.width, canvasSize.height],
  );

  // A chart made from a pivot table: the same fields, placed beside it, following it as its fields change.
  // A button that flips a true/false parameter: what depends on it (a container's condition) shows or hides.
  const toggleParameter = useCallback((parameterId: string) => {
    setParameters((prev) => prev.map((p) => (p.id === parameterId ? flipBooleanParameter(p) : p)));
  }, []);

  // The automatic refresh bar counts "checked 3 minutes ago" from a clock that ticks, not from the moment of each draw.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  // A button that runs a workflow: the controls of the dashboard give the pipeline's parameters, a file the viewer picked goes in as a dataset, and the dashboard's data is brought in again once the run has finished
  // (lib/pipelines/dataApp.ts). A button set to run when a control changes runs again after a short pause, so dragging a slider does not start a run for every value it passes.
  const [workflowStatus, setWorkflowStatus] = useState<Record<string, WorkflowStatus>>({});
  const workflowFiles = useRef<Record<string, Record<string, File | undefined>>>({});
  const controlsNow = useRef(parameters);
  const refreshNowRef = useRef(autoRefresh.refreshNow);
  useEffect(() => {
    controlsNow.current = parameters;
    refreshNowRef.current = autoRefresh.refreshNow;
  });
  const runWorkflowButton = useCallback(async (widget: DashboardWidget, files: Record<string, File | undefined> = {}, because?: string) => {
    const binding = widget.marks.buttonWorkflow;
    const projectId = getActiveProjectId();
    if (!binding || !projectId) return;
    workflowFiles.current[widget.id] = files;
    const say = (state: WorkflowStatus["state"], text: string) => setWorkflowStatus((s) => ({ ...s, [widget.id]: { state, text } }));
    say("running", "Starting…");
    const outcome = await runWorkflow({ projectId, binding, controls: controlsNow.current, files, because, onStatus: (text) => say("running", text) });
    if (outcome.ok) {
      say("done", outcome.message);
      if (binding.refreshAfter !== false) refreshNowRef.current();
    } else say("failed", outcome.problems[0]);
  }, []);
  const lastControls = useRef(parameters);
  useEffect(() => {
    const before = lastControls.current;
    lastControls.current = parameters;
    if (before === parameters) return;
    const timers = widgets.flatMap((w) => {
      const binding = w.marks.buttonWorkflow;
      if (w.chartType !== "button" || w.marks.buttonAction !== "workflow" || !binding?.runWhenChanged || changedControls(binding, before, parameters).length === 0) return [];
      const files = workflowFiles.current[w.id] ?? {};
      if ((binding.uploads ?? []).some((u) => !files[u.parameter])) return [];
      return [setTimeout(() => void runWorkflowButton(w, files, "a control changed"), 600)];
    });
    return () => timers.forEach(clearTimeout);
  }, [parameters, widgets, runWorkflowButton]);

  const createPivotChart = useCallback(
    (matrixId: string) => {
      setWidgets((prev) => {
        const matrix = prev.find((w) => w.id === matrixId && w.chartType === "matrix");
        return matrix ? [...prev, chartFromPivot(matrix, crypto.randomUUID())] : prev;
      });
    },
    [setWidgets],
  );
  const unlinkPivot = useCallback((chartId: string) => setWidgets((prev) => unlinkPivotChart(prev, chartId)), [setWidgets]);
  // The shared dashboard: tiles pinned from the other pages, which follow their sources
  const pinToShared = useCallback(
    (widgetId: string) => {
      const result = pinTile(pages, { pageId: activePageId, widgetId }, { tile: crypto.randomUUID(), page: crypto.randomUUID() });
      if (!result.ok) { toast.error(result.message); return; }
      setPages(result.pages);
      toast.success(result.message);
    },
    [pages, activePageId],
  );
  const unpinSharedTile = useCallback(
    (tileId: string) => setPages((prev) => prev.map((p) => (p.id === activePageId ? unpinTile(p, pivoted, tileId, () => crypto.randomUUID()) : p))),
    [activePageId, pivoted],
  );

  const removeWidget = useCallback(
    (id: string) => {
      setWidgets((prev) => prev.filter((w) => w.id !== id));
      // Clear aggregate cache entries for this widget
      setAggregateCache((prev) => {
        const next = { ...prev };
        Object.keys(next).forEach((k) => {
          if (k.startsWith(`${id}:`)) delete next[k];
        });
        return next;
      });
      if (selectedId === id) setSelectedId(null);
    },
    [selectedId, setWidgets],
  );

  const updateWidget = useCallback(
    (id: string, updater: (w: DashboardWidget) => DashboardWidget) => {
      setWidgets((prev) => prev.map((w) => (w.id === id ? updater(w) : w)));
    },
    [setWidgets],
  );

  // Breadcrumb "back" — truncates a widget's drill-down path to its first `toLevel` entries
  // (0 = fully reset to the top hierarchy level).
  const handleDrillUp = useCallback(
    (widgetId: string, toLevel: number) => {
      updateWidget(widgetId, (w) => ({ ...w, drillPath: (w.drillPath ?? []).slice(0, toLevel) }));
    },
    [updateWidget],
  );

  const handleCanvasDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const chartKey = e.dataTransfer.getData("application/chart-type");
    if (!chartKey) return;
    const canvas = document.getElementById(CANVAS_ID);
    if (!canvas) return;
    // The page is drawn scaled by the zoom, so convert the pointer from screen pixels to page pixels.
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) / zoom - 160;
    const y = (e.clientY - rect.top) / zoom - 30;
    addWidget(chartKey, Math.max(0, x), Math.max(0, y));
  };

  // ── Shelf & Marks handlers ──────────────────────────────────────────────────
  const handleShelfDrop = useCallback(
    (shelf: ShelfRole, field: Field, originShelf?: ShelfRole) => {
      if (!selectedId) return;
      updateWidget(selectedId, (w) => {
        // Dragged from another shelf (not FieldList) — move instead of copy,
        // so a field can be dragged straight from e.g. Columns to Tooltip.
        const shelves =
          originShelf && originShelf !== shelf
            ? { ...w.shelves, [originShelf]: w.shelves[originShelf].filter((f) => shelfItemId(f) !== shelfItemId(field)) }
            : w.shelves;
        const onShelf = shelves[shelf];
        const alreadyThere = onShelf.some((f) => shelfItemId(f) === shelfItemId(field));
        let next: Field[];
        if (SINGLE_FIELD_SHELVES.has(shelf)) {
          // Legend/Size/Shape are single-field shelves — a new drop replaces the old one.
          next = [field];
        } else if (!alreadyThere) {
          next = [...onShelf, field];
        } else if (originShelf !== shelf && canRepeatValue(field) && (shelf === "rows" || shelf === "columns")) {
          // The same column dropped on a value well again is another value, as in Power BI: an average and a median of MonthlyCharges side by side. It starts as a
          // calculation the well does not have yet for that column, and the pill is changed from there.
          const sameColumn = onShelf.filter((f) => f.id === field.id);
          const copy: Field = { ...field, uid: `${field.id}#${crypto.randomUUID().slice(0, 8)}`, agg: originShelf ? field.agg : nextAggFor(sameColumn.map((f) => f.agg)) };
          next = [...onShelf, copy];
        } else {
          next = onShelf;
        }
        return { ...w, shelves: { ...shelves, [shelf]: next } };
      });
    },
    [selectedId, updateWidget],
  );

  // A calculation typed on a shelf becomes a calculated field of the visual's dataset and goes into the well at once (dashboard/adHocCalc.ts).
  const handleShelfCalculation = (shelf: ShelfRole, text: string): string | null => {
    const datasetId = selectedWidget?.datasetId;
    if (!datasetId) return "Pick a dataset for this visual first.";
    const { activeDimensions: dims, activeMeasures: meas } = fieldsFor(datasetId);
    const slot = getShelfSlots(selectedWidget?.chartType).find((s) => s.role === shelf);
    const plan = planAdHocCalculation(text, { datasetId, sampleRows: (datasetCache[datasetId]?.records ?? []).slice(0, 50) as Record<string, unknown>[], existing: ownCalculatedFields, fieldNames: [...dims, ...meas].map((f) => f.name), acceptType: slot?.acceptType });
    if (!plan.ok) return plan.error;
    if (plan.created) setCalculatedFields((prev) => [...prev, plan.created!]);
    // a category on a value shelf is counted, as for any field dropped there
    const field = slot?.acceptType === "measure" && plan.field.type === "dimension" ? { ...plan.field, type: "measure" as const, agg: defaultAggFor(plan.field) } : plan.field;
    handleShelfDrop(shelf, field);
    return null;
  };

  const handleShelfRemove = useCallback(
    (shelf: ShelfRole, fieldId: string) => {
      if (!selectedId) return;
      updateWidget(selectedId, (w) => ({
        ...w,
        shelves: {
          ...w.shelves,
          [shelf]: w.shelves[shelf].filter((f) => shelfItemId(f) !== fieldId),
        },
      }));
    },
    [selectedId, updateWidget],
  );

  // Changes a measure field's aggregation function (Sum/Average/Count/…) —
  // scans every shelf since the same field could in principle live on more
  // than one (e.g. Rows and Columns for a scatter's x/y measures).
  const handleShelfAggChange = useCallback(
    (fieldId: string, agg: AggFn) => {
      if (!selectedId) return;
      updateWidget(selectedId, (w) => {
        const applyAgg = (fields: Field[]) => fields.map((f) => (shelfItemId(f) === fieldId ? { ...f, agg } : f));
        return {
          ...w,
          shelves: {
            ...w.shelves,
            columns: applyAgg(w.shelves.columns),
            rows: applyAgg(w.shelves.rows),
            size: applyAgg(w.shelves.size),
          },
        };
      });
    },
    [selectedId, updateWidget],
  );

  // Show report filter pages: a copy of the page for each value of a field, each filtered to its value.
  const splitPageByValue = useCallback((id: string, field: string) => {
    const src = pages.find((p) => p.id === id);
    if (!src) return;
    const datasetIds = [...new Set(src.widgets.map((w) => w.datasetId).filter(Boolean))] as string[];
    const records = datasetIds.flatMap((d) => (datasetCache[d]?.records ?? []) as Record<string, unknown>[]);
    const { values, total } = valuesToSplitBy(records, field);
    if (values.length === 0) {
      toast.error(`No values of ${field} to split the dashboard by`);
      return;
    }
    const added = pagesPerValue(src, field, values);
    setPages((prev) => insertAfter(prev, id, added));
    setActivePageId(added[0].id);
    setSelectedId(null);
    toast.success(`Made ${added.length} dashboards, one for each ${field}${total > values.length ? ` (the first ${values.length} of ${total})` : ""}`);
  }, [pages, datasetCache]);

  // Recommended pivots: a few over the data in use, each added to the page as a matrix with its fields in place.
  const suggestPivots = useCallback((): PivotSuggestion[] => {
    const datasetId = dataRegistry.activeId;
    const dataset = datasetId ? datasetCache[datasetId] : null;
    if (!datasetId || !dataset) return [];
    const { activeDimensions: dims, activeMeasures: meas } = fieldsFor(datasetId);
    const fields = [...dims, ...meas].filter((f) => !f.calc && f.id !== ROWS_FIELD_ID).map((f) => ({ id: f.id, name: f.name, type: f.type, agg: f.agg }));
    return recommendPivots(dataset.records as Record<string, unknown>[], fields);
  }, [dataRegistry.activeId, datasetCache, fieldsFor]);
  const addRecommendedPivot = useCallback(
    (s: PivotSuggestion) => {
      const datasetId = dataRegistry.activeId;
      if (!datasetId) return;
      const { activeDimensions: dims, activeMeasures: meas } = fieldsFor(datasetId);
      const fields = [...dims, ...meas].map((f) => ({ id: f.id, name: f.name, type: f.type, agg: f.agg }));
      const bottom = Math.max(0, ...activePage.widgets.map((w) => w.y + w.height));
      const widget = pivotWidget(s, fields, { id: crypto.randomUUID(), datasetId, x: 20, y: bottom + 16 });
      setPages((prev) => prev.map((p) => (p.id === activePageId ? { ...p, widgets: [...p.widgets, widget] } : p)));
      setSelectedId(widget.id);
      toast.success("Added the pivot to the page");
    },
    [dataRegistry.activeId, fieldsFor, activePage.widgets, activePageId],
  );

  // Inspect document: what the dashboard holds that its author may not see, and what makes it hard to use without sight.
  const inspectThisDashboard = useCallback(
    () =>
      inspectDashboard({
        pages,
        globalFilters,
        bookmarks,
        parameters,
        calculatedFields,
        datasets: sources.filter((s) => s.access === "inline" || s.access === "cursor").map((s) => ({ id: s.id, name: s.name, headers: datasetCache[s.id]?.headers ?? s.headers })),
      }),
    [pages, globalFilters, bookmarks, parameters, calculatedFields, sources, datasetCache],
  );
  const goToIssue = useCallback((issue: InspectionIssue) => {
    if (issue.pageId) setActivePageId(issue.pageId);
    setSelectedId(issue.widgetId ?? null);
  }, []);

  // Groups a dimension's values (dates by a part, numbers into bins, items by hand); undefined puts the field's own values back.
  const handleShelfGroupingChange = useCallback(
    (fieldId: string, grouping: FieldGrouping | undefined) => {
      if (!selectedId) return;
      updateWidget(selectedId, (w) => {
        const apply = (fields: Field[]) => fields.map((f) => (f.id === fieldId ? { ...f, grouping } : f));
        return { ...w, shelves: { ...w.shelves, columns: apply(w.shelves.columns), color: apply(w.shelves.color) } };
      });
    },
    [selectedId, updateWidget],
  );
  const handleShelfItemsChange = useCallback(
    (fieldId: string, calculatedItems: CalculatedItem[] | undefined) => {
      if (!selectedId) return;
      updateWidget(selectedId, (w) => {
        const apply = (fields: Field[]) => fields.map((f) => (f.id === fieldId ? { ...f, calculatedItems } : f));
        return { ...w, shelves: { ...w.shelves, columns: apply(w.shelves.columns), color: apply(w.shelves.color) } };
      });
    },
    [selectedId, updateWidget],
  );
  // The values a field holds in the selected visual's table, commonest first: the items a group is picked from.
  const shelfValuesOf = useCallback(
    (fieldId: string): (string | number)[] => {
      const records = selectedWidget?.datasetId ? datasetCache[selectedWidget.datasetId]?.records : undefined;
      return records ? getDistinctValues(records as Record<string, unknown>[], fieldId, 200) : [];
    },
    [selectedWidget, datasetCache],
  );

  // Sets how a value field's numbers are written. Scans every shelf, as the two handlers around it do.
  const handleShelfFormatChange = useCallback(
    (fieldId: string, format: ColumnFormatSpec | undefined) => {
      if (!selectedId) return;
      updateWidget(selectedId, (w) => {
        const apply = (fields: Field[]) => fields.map((f) => (shelfItemId(f) === fieldId ? { ...f, format } : f));
        return {
          ...w,
          shelves: {
            columns: apply(w.shelves.columns),
            rows: apply(w.shelves.rows),
            color: apply(w.shelves.color),
            size: apply(w.shelves.size),
            shape: apply(w.shelves.shape),
            detail: apply(w.shelves.detail),
            tooltip: apply(w.shelves.tooltip),
            playAxis: apply(w.shelves.playAxis),
          },
        };
      });
    },
    [selectedId, updateWidget],
  );

  // Binds/unbinds a shelf field to a list-kind parameter — scans every shelf for the same
  // reason handleShelfAggChange does (a field can live on more than one shelf role).
  const handleShelfParamChange = useCallback(
    (fieldId: string, paramId: string | undefined) => {
      if (!selectedId) return;
      updateWidget(selectedId, (w) => {
        const applyParam = (fields: Field[]) => fields.map((f) => (shelfItemId(f) === fieldId ? { ...f, paramId } : f));
        return {
          ...w,
          shelves: {
            columns: applyParam(w.shelves.columns),
            rows: applyParam(w.shelves.rows),
            color: applyParam(w.shelves.color),
            size: applyParam(w.shelves.size),
            shape: applyParam(w.shelves.shape),
            detail: applyParam(w.shelves.detail),
            tooltip: applyParam(w.shelves.tooltip),
            playAxis: applyParam(w.shelves.playAxis),
          },
        };
      });
    },
    [selectedId, updateWidget],
  );

  const updateMarks = useCallback(
    (marks: DashboardWidget["marks"]) => {
      if (!selectedId) return;
      updateWidget(selectedId, (w) => ({ ...w, marks }));
    },
    [selectedId, updateWidget],
  );

  const updatePalette = useCallback(
    (palette: string[] | undefined) => {
      if (!selectedId) return;
      updateWidget(selectedId, (w) => ({ ...w, customPalette: palette }));
    },
    [selectedId, updateWidget],
  );

  const updateCustomBackground = useCallback(
    (bg: { url: string; opacity: number } | undefined) => {
      if (!selectedId) return;
      updateWidget(selectedId, (w) => ({ ...w, customBackground: bg }));
    },
    [selectedId, updateWidget],
  );

  // Dropped on the page: the place is the page's own (a page that follows the window is scaled, so it is scaled back), on the grid when there is one; a group and the visuals of a
  // container go with it, and a visual dropped on a container joins it (or leaves the one it was in).
  const updateWidgetPosition = useCallback(
    (id: string, pos: { x: number; y: number }) => {
      if (phoneView) return;
      setWidgets((prev) => {
        const w = prev.find((x) => x.id === id);
        if (!w) return prev;
        const own = { x: Math.round(pos.x / pageScale.sx), y: Math.round(pos.y / pageScale.sy) };
        const snapped = activePage.snapGrid ? snapToGrid({ ...own, width: w.width, height: w.height }, activePage.snapGrid) : own;
        return settleInContainers(moveWidget(prev, id, { x: snapped.x, y: snapped.y }), id);
      });
    },
    [setWidgets, phoneView, pageScale, activePage.snapGrid],
  );

  const updateWidgetSize = useCallback(
    (id: string, size: { width: number; height: number }) => {
      if (phoneView) return;
      setWidgets((prev) => {
        const w = prev.find((x) => x.id === id);
        if (!w) return prev;
        const own = { x: w.x, y: w.y, width: Math.round(size.width / pageScale.sx), height: Math.round(size.height / pageScale.sy) };
        const snapped = activePage.snapGrid ? snapToGrid(own, activePage.snapGrid) : own;
        return reflowContainers(prev.map((x) => (x.id === id ? { ...x, width: snapped.width, height: snapped.height } : x)));
      });
    },
    [setWidgets, phoneView, pageScale, activePage.snapGrid],
  );

  // Query reduction: a page set to hold changes draws from the state at the last Apply, while the filter pane, the slicers and the parameters show what is picked now (dashboard/holdChanges.ts).
  const holdChanges = activePage.applyMode === "manual";
  const [basis, setBasis] = useState<{ pageId: string; state: ViewerState } | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the state to hold changes against is taken when holding starts or the page changes
    if (holdChanges && (!basis || basis.pageId !== activePageId)) setBasis({ pageId: activePageId, state: basisOf(activePage, globalFilters, parameters) });
    else if (!holdChanges && basis) setBasis(null);
  }, [holdChanges, basis, activePageId, activePage, globalFilters, parameters]);
  const held = useMemo(
    () => (holdChanges && basis && basis.pageId === activePageId ? heldView(widgets, activePage, globalFilters, parameters, basis.state) : null),
    [holdChanges, basis, activePageId, widgets, activePage, globalFilters, parameters],
  );
  const pending = useMemo(() => (held && basis ? pendingChanges(activePage, globalFilters, parameters, basis.state) : null), [held, basis, activePage, globalFilters, parameters]);
  const dataWidgets = held?.widgets ?? widgets;
  const dataPageFilters = held?.filterConditions ?? activePage.filterConditions;
  const dataGlobalFilters = held?.globalFilters ?? globalFilters;
  const dataParameters = held?.parameters ?? parameters;
  const applyHeld = useCallback(() => setBasis({ pageId: activePageId, state: basisOf(activePage, globalFilters, parameters) }), [activePageId, activePage, globalFilters, parameters]);
  const discardHeld = useCallback(() => {
    if (!basis) return;
    const back = applyViewerState([activePage], globalFilters, parameters, basis.state);
    setPages((prev) => prev.map((p) => (p.id === activePageId ? { ...back.pages[0], crossFilter: p.crossFilter } : p)));
    setGlobalFilters(back.globalFilters);
    setParameters(back.parameters);
  }, [basis, activePage, activePageId, globalFilters, parameters]);

  // Every condition that should apply to a widget's data lives in dashboard/chartData.ts (effectiveConditionsFor); this binds it to the page on screen.
  const effectiveConditionsFor = useCallback(
    (widget: DashboardWidget): FilterCondition[] =>
      effectiveConditionsForWidget(widget, { page: { filterConditions: dataPageFilters, crossFilter: activePage.crossFilter, interactionMode: activePage.interactionMode }, globalFilters: dataGlobalFilters, widgets: dataWidgets, datasetCache }),
    [dataPageFilters, activePage.crossFilter, activePage.interactionMode, dataGlobalFilters, dataWidgets, datasetCache],
  );

  // A number worked out from the data, for a visual that shows only while it passes a comparison (visibleWhen): over the rows the page's filters leave.
  const measureValue = useCallback(
    (formula: string, datasetId: string | null): number | null => {
      const table = datasetId ? datasetCache[datasetId] : null;
      if (!table || !datasetId) return null;
      const probe = { id: "__visibility__", datasetId, chartType: "card", shelves: createShelfState(), marks: DEFAULT_MARKS, x: 0, y: 0, width: 1, height: 1 } as DashboardWidget;
      const constants = parameterConstants(dataParameters);
      const calcs = calculatedFields.filter((cf) => cf.datasetId === datasetId);
      const all = augmentRecordsWithCalculatedFields(table.records as Record<string, unknown>[], calcs, constants);
      try {
        return evaluateMeasure(parseExpression(formula), applyRowFilters(all, effectiveConditionsFor(probe)), compileMeasures(calcs, constants).byName, () => all);
      } catch {
        return null;
      }
    },
    [datasetCache, dataParameters, calculatedFields, effectiveConditionsFor],
  );
  // what is drawn: the visuals that are not hidden and whose condition holds (a container that is not drawn takes its visuals with it)
  // (a decomposition tree set to split by itself has its fields put in the order that explains most — dashboard/aiSplit.ts)
  const visibleWidgets = useMemo(
    () =>
      shownWidgets(widgets, dataParameters, measureValue).map((w) =>
        w.chartType === "decomposition-tree" && w.marks.aiSplit && w.datasetId && datasetCache[w.datasetId]
          ? withAiSplit(w, applyRowFilters(datasetCache[w.datasetId].records as Record<string, unknown>[], effectiveConditionsFor(w)))
          : w,
      ),
    [widgets, dataParameters, measureValue, datasetCache, effectiveConditionsFor],
  );
  // several visuals can be picked at once (shift-click); picking one in a group picks the group
  const [extraSelected, setExtraSelected] = useState<string[]>([]);
  const selectWidget = useCallback(
    (id: string, additive = false) => {
      const together = groupMembers(widgets, id);
      if (additive && selectedId) {
        setExtraSelected((prev) => (prev.includes(id) ? prev.filter((x) => !together.includes(x)) : [...new Set([...prev, ...together])]));
        return;
      }
      setSelectedId(id);
      setExtraSelected(together.filter((x) => x !== id));
    },
    [widgets, selectedId],
  );
  const pickedIds = useMemo(() => (selectedId ? [selectedId, ...extraSelected.filter((x) => x !== selectedId)] : []), [selectedId, extraSelected]);
  const [showPane, setShowPane] = useState(false);

  // ── The D4 notice: which visuals may show other numbers since empty cells, text in arithmetic and a division by 0 changed meaning. Worked out once the data of every dataset the
  // dashboard draws is loaded; a dashboard with nothing affected is marked as told without saying anything.
  const d4Pending = !acknowledgedNotices.includes("d4");
  const d4Findings = useMemo(() => {
    if (!d4Pending) return null;
    const ids = [...new Set(pages.flatMap((p) => p.widgets.map((w) => w.datasetId)).filter((id): id is string => !!id))];
    if (ids.some((id) => !datasetCache[id])) return null; // not loaded yet
    return findD4Impact({ pages, calculatedFields, records: (id) => (datasetCache[id]?.records as Record<string, unknown>[] | undefined) ?? null });
  }, [d4Pending, pages, calculatedFields, datasetCache]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- nothing to tell about: remember that, so a later change is not mistaken for this one
    if (d4Findings && d4Findings.length === 0) setAcknowledgedNotices((cur) => (cur.includes("d4") ? cur : [...cur, "d4"]));
  }, [d4Findings]);

  // ── Chart data per widget ────────────────────────────────────────────────────
  // The computation itself is in dashboard/chartData.ts; this binds it to the data and settings on screen.
  const computeWidgetChartData = useCallback(
    (rawWidget: DashboardWidget) => computeChartData(rawWidget, { parameters: dataParameters, sources, datasetCache, aggregateCache, calculatedFields, conditionsFor: effectiveConditionsFor, engine: dashboardEngine }),
    [datasetCache, aggregateCache, sources, effectiveConditionsFor, calculatedFields, dataParameters, dashboardEngine],
  );

  // The tables behind every chart that reads one dataset, as the dashboard computes them now — what the refresh banner sets a pipeline's stored results against.
  const liveChartResults = useCallback(
    (datasetId: string) => {
      const dataset = datasetCache[datasetId];
      return dataset ? computeResultsForDataset({ pages, globalFilters, parameters, calculatedFields }, datasetId, dataset, sources) : null;
    },
    [datasetCache, pages, globalFilters, parameters, calculatedFields, sources],
  );

  // computeWidgetChartData re-groups/re-aggregates a widget's full dataset —
  // it used to run fresh for every widget on every render (hover, selection,
  // an unrelated widget being dragged, ...), which for an inline dataset
  // means re-scanning every row each time. Widgets render in a widgets.map()
  // loop, so a real per-item useMemo isn't available (hooks can't run a
  // variable number of times) — this is a manual memo cache keyed by widget
  // id instead. The cache key covers everything the computation actually
  // reads: the widget's chart-relevant config (chart type, dataset id,
  // shelves — deliberately excluding x/y/w/h, so dragging or resizing a
  // widget doesn't invalidate its own cached data), the effective filter
  // conditions, and the identity of the three large shared structures the
  // computation closes over. A miss just falls through to the exact
  // original computation, so a wrong/stale cache key can only cost a
  // redundant recompute — never wrong chart data.
  const [chartDataMemo] = useState<
    Map<
      string,
      {
        fp: string;
        datasetCache: typeof datasetCache;
        aggregateCache: typeof aggregateCache;
        calculatedFields: typeof calculatedFields;
        engineTick: number;
        result: ReturnType<typeof computeWidgetChartData>;
      }
    >
  >(() => new Map());

  const getWidgetChartData = useCallback(
    (widget: DashboardWidget) => {
      const fp = JSON.stringify({
        chartType: widget.chartType,
        datasetId: widget.datasetId,
        shelves: widget.shelves,
        conditions: effectiveConditionsFor(widget),
        // Included so a parameter-bound shelf field (Field.paramId) actually invalidates the
        // cache when the parameter's current value changes, not just when shelves themselves do.
        paramValues: dataParameters.map((p) => [p.currentValue, p.members]),
        // settings that change what the numbers are (empty categories, gaps) or the titles that quote them
        marksKey: [widget.marks.showEmptyCategories, widget.marks.missingValues, widget.marks.title, widget.marks.xAxisTitle, widget.marks.yAxisTitle],
        expandedRows: widget.expandedRows,
        drillPath: widget.drillPath,
      });
      const cached = chartDataMemo.get(widget.id);
      if (
        cached &&
        cached.fp === fp &&
        cached.datasetCache === datasetCache &&
        cached.aggregateCache === aggregateCache &&
        cached.calculatedFields === calculatedFields &&
        // a chart still waiting for the data engine is worked out again when an answer comes back
        (!cached.result.pending || cached.engineTick === engineTick)
      ) {
        return cached.result;
      }
      // not worked out again when the same visual over the same version of the data with the same filters was worked out before (even before this page was opened again)
      const key = resultKey(widget, { conditions: effectiveConditionsFor(widget), parameters: dataParameters.map((p) => [p.currentValue, p.members]), calculatedFields, version: widget.datasetId ? sources.find((s) => s.id === widget.datasetId)?.versionId : null });
      const result = cachedResult(sharedChartResults, key, widget.datasetId, () => computeWidgetChartData(widget), (value) => value.chartData.length > 0 && !value.pending);
      chartDataMemo.set(widget.id, { fp, datasetCache, aggregateCache, calculatedFields, engineTick, result });
      return result;
    },
    [chartDataMemo, computeWidgetChartData, effectiveConditionsFor, datasetCache, aggregateCache, calculatedFields, dataParameters, sources, engineTick],
  );

  // A slicer on a table the data engine holds offers the values of the whole table, not only those of the first rows the page keeps (a timeline's bars still count
  // each value once). Undefined while the engine works it out, or when it cannot: the page's rows are used.
  const engineSlicerRows = (widget: DashboardWidget, conditions: FilterCondition[]): Record<string, unknown>[] | undefined => {
    const source = sources.find((s) => s.id === widget.datasetId);
    if (!source || (source.access !== "cursor" && !dashboardEngine.takesInline(source))) return undefined;
    const table = dashboardEngine.tableFor(source.id);
    if (!table || "refused" in table) return undefined;
    const hierarchy = widget.marks.slicerStyle === "hierarchy";
    const field = hierarchy ? widget.shelves.columns[widget.shelves.columns.length - 1]?.id : widget.shelves.columns[0]?.id;
    if (!field) return undefined;
    return engineSlicerRecords(table, field, hierarchy ? widget.shelves.columns[0]?.id : undefined, conditions, new Date(), dashboardEngine.rows) ?? undefined;
  };

  const startPerf = useCallback(() => {
    setPerfRenders({});
    perfRenderAt.current = {};
    const origin = performance.now();
    const measured = visibleWidgets.filter((w) => w.chartType !== "slicer" && w.chartType !== "button" && !isObjectType(w.chartType));
    const layout = measureLayout(() => reflowContainers(visibleWidgets), origin);
    const timed = measureTimed(measured, computeWidgetChartData, origin, (w) => widgetSql(w, sources.find((s) => s.id === w.datasetId)?.name ?? "data", effectiveConditionsFor(w)));
    setPerfOrigin(origin);
    setPerfEvents([layout, ...timed.events]);
    setPerfEntries(timed.entries);
    setPerfOn(true);
  }, [visibleWidgets, computeWidgetChartData, sources, effectiveConditionsFor]);
  const perfShown = useMemo(() => withRenderTimes(perfEntries, perfRenders), [perfEntries, perfRenders]);
  const perfTimeline = useMemo(
    // eslint-disable-next-line react-hooks/refs -- the moments the visuals were drawn at were noted as they drew
    () => timelineOf(perfEvents, Object.fromEntries(Object.entries(perfRenders).map(([id, ms]) => [id, { ms, at: perfRenderAt.current[id] ?? perfOrigin + ms }])), perfOrigin, Object.fromEntries(perfEntries.map((e) => [e.widgetId, e.label]))),
    [perfEvents, perfRenders, perfOrigin, perfEntries],
  );

  // A download button: the data of the visual it names, as a CSV file.
  const downloadWidgetData = useCallback(
    async (button: DashboardWidget) => {
      const target = widgets.find((w) => w.id === button.marks.downloadTarget);
      if (!target) return;
      try {
        if (target.datasetId) {
          const source = sources.find((item) => item.id === target.datasetId);
          if (!source) throw new Error("Restore the visualization's dataset in Data Hub before exporting its data.");
          await assertDataSourceAvailable(source);
        }
      } catch (error) { toast.error(error instanceof Error ? error.message : "The dataset is unavailable."); return; }
      const { chartData, measureKeys } = getWidgetChartData(target);
      const title = target.marks.title || target.chartType;
      const filters = effectiveConditionsFor(target).map((c) => `${c.field} ${conditionSummary(c)}`);
      const labels = Object.fromEntries([...target.shelves.rows, ...target.shelves.columns].filter((f) => f.type === "measure").map((f) => [f.id, f.name]));
      const kind = button.marks.downloadKind ?? "summarized";
      const format = button.marks.downloadFormat ?? "csv";
      let blob: Blob;
      let extension = format === "csv" ? "csv" : "xlsx";
      if (format === "crosstab") {
        blob = new Blob([crosstabWorkbook(chartData as never, measureKeys, { title, labels, filters, totals: target.marks.showTotals !== false, rowHeader: target.shelves.columns.find((f) => f.type === "dimension")?.name })] as BlobPart[], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      } else {
        const data = kind === "underlying"
          ? underlyingExport(applyRowFilters((target.datasetId ? datasetCache[target.datasetId]?.records : undefined) as Record<string, unknown>[] ?? [], effectiveConditionsFor(target)), [...target.shelves.columns, ...target.shelves.rows, ...target.shelves.color].filter((f) => !f.calc && f.id !== ROWS_FIELD_ID).map((f) => f.id), { filters })
          : summarizedExport(chartData as never, measureKeys, { labels, filters, categoryName: target.shelves.columns.find((f) => f.type === "dimension")?.name });
        if (format === "csv") {
          // a CSV has no place for a note, so a cut is said in a window and the file holds only rows
          blob = new Blob([visualCsv(data)], { type: "text/csv;charset=utf-8" });
          if (data.truncated) toast.warning(data.notes[0]);
        } else {
          blob = new Blob([visualWorkbook(data, { title, author: getProfile().name || undefined, exportedAt: new Date() })] as BlobPart[], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
          extension = "xlsx";
        }
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${title.replace(/[^\w.-]+/g, "_")}.${extension}`;
      link.click();
      URL.revokeObjectURL(url);
      void recordActivity(getActiveProjectId(), { kind: "export", action: `Saved the ${kind === "underlying" ? "underlying" : "summarized"} data of ${title} as ${extension}`, target: target.id });
    },
    [widgets, sources, getWidgetChartData, effectiveConditionsFor, datasetCache],
  );

  // `widget.shelves.tooltip.map(f => f.id)` below would otherwise allocate a
  // new array every render even when the tooltip shelf hasn't changed, which
  // defeats both CanvasWidget's memo and ChartArea's own d3Code useMemo
  // (tooltipFields sits in its dependency array) — same cache-by-id idiom as
  // chartDataMemo above, keyed on the joined field ids instead of a
  // computed fingerprint since that's cheap and exact here.
  const [tooltipFieldsCache] = useState<Map<string, { key: string; ids: string[] }>>(() => new Map());
  const getTooltipFields = useCallback((widget: DashboardWidget): string[] => {
    const ids = widget.shelves.tooltip.map((f) => f.id);
    const key = ids.join(",");
    const cached = tooltipFieldsCache.get(widget.id);
    if (cached && cached.key === key) return cached.ids;
    tooltipFieldsCache.set(widget.id, { key, ids });
    return ids;
  }, [tooltipFieldsCache]);

  // ── Export ──────────────────────────────────────────────────────────────────
  // The page on the screen as a picture (a PNG data address): the page itself at its real size, whatever the zoom on screen is.
  const capturePagePng = async (): Promise<string> => {
    const node = document.getElementById(CANVAS_ID);
    if (!node) throw new Error('The page is not on the screen.');
    {
      // skipFonts avoids html-to-image scanning every stylesheet in the
      // document to embed web fonts — including cross-origin ones it has no
      // CORS access to (Google Fonts, the Monaco editor CDN CSS, VSCode's
      // codicon font), which throws a SecurityError reading `cssRules` and
      // was breaking the export entirely. The dashboard canvas itself only
      // ever uses system/UI fonts, so there's nothing worth embedding anyway.
      // backgroundColor reads the canvas's own computed background instead
      // of a hardcoded color, so the export matches the app's actual
      // light/dark theme rather than always exporting on a dark fill.
      const backgroundColor = getComputedStyle(node).backgroundColor || undefined;
      const canvasRect = node.getBoundingClientRect();

      // Capture frames before html-to-image's expensive DOM cloning, which can
      // delay their message delivery beyond the capture deadline.
      const iframes = Array.from(node.querySelectorAll("iframe"));
      const captureResults = await Promise.all(iframes.map((iframe) => requestChartCapture(iframe, canvasRect, zoom)));
      const captures = captureResults.filter((c): c is ChartCapture => c !== null);
      if (captures.length !== iframes.length) throw new Error('A chart did not respond. Wait for the charts to render and try exporting again.');
      // The export is the page itself at its real size, whatever the zoom on screen is.
      const width = Math.round(canvasRect.width / zoom), height = Math.round(canvasRect.height / zoom);
      const baseDataUrl = await toPng(node, { backgroundColor, skipFonts: true, width, height, style: { overflow: 'visible', width: width + 'px', height: height + 'px', transform: 'none' } });

      const base = await loadImageElement(baseDataUrl);
      // toPng renders at devicePixelRatio by default, so its output pixel
      // size doesn't match the CSS-pixel rects captures were measured in.
      const scale = base.width / (width || base.width);
      return captures.length ? await compositeChartCaptures(base, captures, scale) : baseDataUrl;
    }
  };

  const exportCanvas = async () => {
    if (exporting) return;
    setExporting(true); setExportError('');
    try {
      const link = document.createElement("a");
      link.download = "dashboard.png";
      link.href = await capturePagePng();
      link.click();
      void recordActivity(getActiveProjectId(), { kind: "export", action: "Exported dashboard.png", target: activePage.name });
    } catch (error) {
      console.error("Export failed:", error);
      setExportError(error instanceof Error ? error.message : 'PNG export failed.');
    } finally { setExporting(false); }
  };

  // The open page, or every page that is not hidden, as pictures: each one is opened, drawn and photographed in turn, and the page that was open is put back by the caller.
  const photographPages = async (scope: "current" | "all", opened: string): Promise<{ page: DashboardPage; png: string | null }[]> => {
    const out: { page: DashboardPage; png: string | null }[] = [];
    for (const page of pages) {
      const wanted = !page.hidden && (scope === "all" || page.id === opened);
      if (!wanted) { out.push({ page, png: null }); continue; }
      if (page.id !== activePageId) {
        setActivePageId(page.id);
        setSelectedId(null);
        await new Promise((resolve) => setTimeout(resolve, 900)); // the page is drawn and its charts have rendered
      }
      out.push({ page, png: await capturePagePng() });
    }
    return out;
  };

  // Package the dashboard as an app: for each audience a folder with just its pages, photographed as the role it is shown as. The role looking at the dashboard is put back afterwards.
  const exportApp = async (audiences: AppAudience[]) => {
    if (exporting) return;
    // The privacy firewall: an app is pictures of the dashboard that anyone given the file can open, a place of Organizational level, so what is Private does not go into it.
    const firewallProject = getActiveProjectId();
    if (firewallProject) {
      const privateOnes = [...new Set(pages.flatMap((p) => p.widgets.map((w) => w.datasetId)).filter((id): id is string => !!id))].filter((id) => effectivePrivacyOf(firewallProject, id) === "private");
      if (privateOnes.length > 0) {
        setExportError(`${privateOnes.map((id) => datasets[id]?.name ?? id).join(", ")} ${privateOnes.length === 1 ? "is" : "are"} Private data, and an app can be opened by anyone it is given to. Lower the privacy level of the dataset to Organizational (in its Governance settings) if the app may be shared.`);
        return;
      }
    }
    setExporting(true); setExportError('');
    const opened = activePageId;
    const projectId = getActiveProjectId();
    const looking = viewAs.role;
    try {
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const roles = [...new Set(audiences.map((a) => a.role ?? null))];
      const shots = new Map<string | null, Map<string, Uint8Array>>();
      let current = activePageId;
      for (const role of roles) {
        const ids = new Set(audiences.filter((a) => (a.role ?? null) === role).flatMap((a) => a.pageIds));
        viewAs.choose(role);
        await wait(900); // the page is drawn again as that role
        const mine = new Map<string, Uint8Array>();
        for (const page of pages) {
          if (page.hidden || !ids.has(page.id)) continue;
          if (page.id !== current) {
            setActivePageId(page.id);
            setSelectedId(null);
            current = page.id;
            await wait(900);
          }
          mine.set(page.id, Uint8Array.from(atob((await capturePagePng()).split(",")[1]), (c) => c.charCodeAt(0)));
        }
        shots.set(role, mine);
      }
      const bundle = buildApp(
        { name: "Dashboard", audiences },
        (audience) => pages.map((page) => ({
          id: page.id, name: page.name, hidden: page.hidden, png: shots.get(audience.role ?? null)?.get(page.id),
          alt: `The dashboard page ${page.name}${page.widgets.length > 0 ? `: ${page.widgets.map((w) => w.altText || w.marks.title).filter(Boolean).join(", ")}` : ""}`,
        })),
      );
      const url = URL.createObjectURL(new Blob([appZip(bundle) as BlobPart], { type: "application/zip" }));
      const link = document.createElement("a");
      link.download = "dashboard-app.zip";
      link.href = url;
      link.click();
      URL.revokeObjectURL(url);
      if (bundle.problems.length > 0) toast.message(`Left out of the app: ${bundle.problems.join(" ")}`);
      void recordActivity(projectId, { kind: "export", action: `Packaged the dashboard as an app (${Object.keys(bundle.folders).length} audience${Object.keys(bundle.folders).length === 1 ? "" : "s"})`, target: "Dashboard" });
    } catch (error) {
      console.error("App export failed:", error);
      setExportError(error instanceof Error ? error.message : 'The app could not be packaged.');
    } finally {
      viewAs.choose(looking);
      setActivePageId(opened);
      setExporting(false);
    }
  };

  // Export to PowerPoint: a slide for each page, as a picture, with the page's name as its title and description.
  const exportPptx = async (scope: "current" | "all") => {
    if (exporting) return;
    setExporting(true); setExportError('');
    const opened = activePageId;
    try {
      const shots = await photographPages(scope, opened);
      const slides = shots.filter((s) => s.png).map((s) => ({ title: s.page.name, image: { png: Uint8Array.from(atob(s.png!.split(",")[1]), (c) => c.charCodeAt(0)), alt: `The dashboard page ${s.page.name}` } }));
      const bytes = writePptx(slides, { title: "Dashboard", creator: getProfile().name || undefined });
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" }));
      const link = document.createElement("a");
      link.download = "dashboard.pptx";
      link.href = url;
      link.click();
      URL.revokeObjectURL(url);
      void recordActivity(getActiveProjectId(), { kind: "export", action: `Exported dashboard.pptx (${slides.length} slide${slides.length === 1 ? "" : "s"})`, target: "Dashboard" });
    } catch (error) {
      console.error("PowerPoint export failed:", error);
      setExportError(error instanceof Error ? error.message : 'PowerPoint export failed.');
    } finally {
      setActivePageId(opened);
      setExporting(false);
    }
  };

  // Export to PDF: the open page, or every page that is not hidden.
  const exportPdf = async (scope: "current" | "all") => {
    if (exporting) return;
    setExporting(true); setExportError('');
    const opened = activePageId;
    try {
      const shots: DashboardPageImage[] = [];
      for (const { page, png } of await photographPages(scope, opened)) {
        if (!png) { shots.push({ id: page.id, name: page.name, hidden: page.hidden, image: { width: 1, height: 1, rgb: new Uint8Array(3) } }); continue; }
        const img = await loadImageElement(png);
        const canvas = document.createElement("canvas");
        canvas.width = img.width; canvas.height = img.height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error('This browser cannot draw the page to a picture.');
        context.drawImage(img, 0, 0);
        shots.push({ id: page.id, name: page.name, hidden: page.hidden, image: rgbFromRgba(context.getImageData(0, 0, img.width, img.height).data, img.width, img.height) });
      }
      const profile = getProfile();
      const projectComments = loadComments();
      const result = dashboardPdf(shots, {
        title: "Dashboard", author: profile.name || undefined, scope, currentPageId: opened,
        appendix: projectComments.threads.length > 0 ? { heading: "Comments", lines: commentsAsText(projectComments, (t) => (t.kind === "page" ? `page ${pages.find((p) => p.id === t.page)?.name ?? t.page}` : t.kind === "visual" ? `visual on ${pages.find((p) => p.id === t.page)?.name ?? t.page}` : t.kind === "dataset" ? `dataset ${t.dataset}` : `${t.dataset} / ${t.column}`)).split("\n") } : undefined,
      });
      const url = URL.createObjectURL(new Blob([result.bytes as BlobPart], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.download = "dashboard.pdf";
      link.href = url;
      link.click();
      URL.revokeObjectURL(url);
      void recordActivity(getActiveProjectId(), { kind: "export", action: `Exported dashboard.pdf (${result.pages} page${result.pages === 1 ? "" : "s"})`, target: "Dashboard" });
      if (result.left.some((l) => l.why === "hidden")) toast.message(`Left out of the PDF: ${result.left.filter((l) => l.why === "hidden").map((l) => l.name).join(", ")} (hidden)`);
    } catch (error) {
      console.error("PDF export failed:", error);
      setExportError(error instanceof Error ? error.message : 'PDF export failed.');
    } finally {
      setActivePageId(opened);
      setExporting(false);
    }
  };

  const isSelected = !!selectedWidget;
  // ── Side panels: beside the canvas while it keeps its room, over it from a button otherwise (dashboard/editorDock.ts) ──
  const [editorRef, editorWidth] = useElementWidth<HTMLDivElement>();
  // In rem, as the panels' widths are: the desktop app's root font size is not the browser's 16 px.
  const editorRem = useMemo(() => {
    if (editorWidth <= 0 || typeof document === "undefined") return 0;
    return editorWidth / (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
  }, [editorWidth]);
  const dock = editorDock(editorRem, isSelected);
  const [leftOpen, setLeftOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [leftTab, setLeftTab] = useState<"charts" | "fields">("charts");
  // A visual that has just been picked (or dropped from the palette) is built from its fields next, so the rail turns to them.
  const [railSawSelection, setRailSawSelection] = useState(isSelected);
  if (railSawSelection !== isSelected) {
    setRailSawSelection(isSelected);
    if (isSelected) setLeftTab("fields");
  }

  // How many series the selected chart draws, for the Marks panel: two as soon as a Color field splits it, else its values.
  const selectedSeriesCount = selectedWidget
    ? selectedWidget.shelves.color[0]
      ? 2
      : [...selectedWidget.shelves.rows, ...selectedWidget.shelves.columns].filter((f) => f.type === "measure").length
    : 1;
  // The names a colour can be picked for on it: the values of its category field (each bar), or its series (as the legend names them).
  const colorNames = useMemo(() => {
    if (!selectedWidget) return [];
    const target = getColorTarget(selectedWidget.chartType, selectedSeriesCount);
    if (target === "categories") return sortFieldValues.map((v) => ({ key: String(v), label: String(v) }));
    if (target === "series") {
      const labels = valueLabelsFor(selectedWidget);
      return getWidgetChartData(selectedWidget).measureKeys.map((key) => ({ key, label: labels[key] ?? key }));
    }
    return [];
  }, [selectedWidget, selectedSeriesCount, sortFieldValues, getWidgetChartData]);

  // The fields of the selected visual's dataset: in their own column beside the palette, or in the rail's Fields tab.
  const fieldList = (
    <FieldList
      dimensions={activeDimensions}
      measures={activeMeasures}
      onDragStart={() => {}}
      unusedIds={unusedFieldIds}
      onToggleType={handleToggleFieldType}
      calculatedFields={calculatedFields.filter((cf) => cf.datasetId === selectedWidget?.datasetId)}
      sampleRows={selectedDatasetAugmented?.records.slice(0, 50) ?? []}
      canSaveOnDataset={!!selectedWidget?.datasetId && !!datasets[selectedWidget.datasetId]}
      onSaveBinField={(field, name, definition) => {
        const datasetId = selectedWidget?.datasetId;
        const dataset = datasetId ? datasets[datasetId] : undefined;
        if (!datasetId || !dataset) return false;
        const bin: DatasetField = { id: createFieldId(), kind: "bin", name, source: field.name, ...definition };
        const columns = (selectedDataset?.headers ?? []);
        const taken = [...(dataset.fields ?? []).map((f) => f.name), ...(dataset.measures ?? []).map((m) => m.name)];
        if (!checkField(bin, columns, taken).ok) return false;
        void setDatasetFields(datasetId, [...(dataset.fields ?? []), bin]);
        return true;
      }}
      onSaveCalculatedField={(existing, name, expression, resultType, scope) => {
        const datasetId = selectedWidget?.datasetId;
        if (!datasetId) return;
        const kept = datasets[datasetId]?.measures ?? [];
        if (existing && isDatasetMeasureFieldId(existing.id)) {
          // A measure that lives on the dataset is changed there.
          const id = measureIdOf(existing.id);
          void setDatasetMeasures(datasetId, kept.map((m) => (m.id === id ? { ...m, name, expression } : m)));
        } else if (scope === "dataset") {
          if (existing) removeCalculatedField(existing.id);
          void setDatasetMeasures(datasetId, [...kept, { id: createMeasureId(), name, expression }]);
        } else if (existing) updateCalculatedField(existing.id, { name, expression, resultType });
        else addCalculatedField(datasetId, name, expression, resultType);
      }}
      onDeleteCalculatedField={(id) => {
        const datasetId = selectedWidget?.datasetId;
        if (isDatasetFieldId(id) && datasetId) void setDatasetFields(datasetId, (datasets[datasetId]?.fields ?? []).filter((f) => f.id !== fieldIdOf(id)));
        else if (isDatasetMeasureFieldId(id) && datasetId) void setDatasetMeasures(datasetId, (datasets[datasetId]?.measures ?? []).filter((m) => m.id !== measureIdOf(id)));
        else removeCalculatedField(id);
      }}
    />
  );

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div ref={editorRef} className="relative flex-1 flex overflow-hidden h-full">
      {dock.left === "split" ? (
        <>
          {/* Left: the chart palette, and the fields of the selected visual (their width animates in/out) */}
          <ChartTypePalette />
          <div
            className="flex-shrink-0 overflow-hidden transition-all duration-200 ease-in-out h-full"
            style={{
              width: isSelected ? "13rem" : "0px",
              opacity: isSelected ? 1 : 0,
            }}
          >
            <div className="w-52 h-full">{fieldList}</div>
          </div>
        </>
      ) : (
        (dock.leftDocked || leftOpen) && (
          // Left: one rail with a tab for the palette and one for the fields; over the canvas, from the toolbar's first button, when the
          // editor is too narrow for it to sit beside the canvas (editorDock.ts)
          <div
            role="region"
            aria-label={isSelected ? "Charts and fields" : "Charts"}
            onKeyDown={dock.leftDocked ? undefined : (e) => { if (e.key === "Escape" && e.currentTarget.contains(e.target as Node)) setLeftOpen(false); }}
            className={cn(
              "flex h-full w-52 shrink-0 flex-col border-r border-studio-border bg-studio-sidebar",
              !dock.leftDocked && "absolute inset-y-0 left-0 z-30 w-[min(13rem,calc(100%-2.5rem))] shadow-[12px_0_32px_-12px_rgb(0_0_0/0.6)]",
            )}
          >
            <div className="flex shrink-0 items-stretch border-b border-studio-border">
              {isSelected ? (
                (["charts", "fields"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    aria-pressed={leftTab === tab}
                    onClick={() => setLeftTab(tab)}
                    className={`flex-1 py-2 text-[11px] font-semibold uppercase tracking-wider transition-colors ${
                      leftTab === tab ? "text-primary border-b-2 border-primary -mb-px" : "text-muted-foreground hover:text-foreground/80"
                    }`}
                  >
                    {tab === "charts" ? "Charts" : "Fields"}
                  </button>
                ))
              ) : (
                <div className="flex-1 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Charts</div>
              )}
              {!dock.leftDocked && (
                <button
                  type="button"
                  aria-label={isSelected ? "Close charts and fields" : "Close charts"}
                  title="Close"
                  onClick={() => setLeftOpen(false)}
                  className="grid w-8 shrink-0 place-items-center text-muted-foreground transition-colors hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <div className="min-h-0 flex-1">{isSelected && leftTab === "fields" ? fieldList : <ChartTypePalette variant="rail" />}</div>
          </div>
        )
      )}

      {/* Center: Shelves + Canvas */}
      <div className="flex-1 flex flex-col overflow-hidden min-w-0 h-full">
        <DashboardToolbar
          notice={exportError ? <p role="alert" className="px-1 pt-1 text-xs text-destructive">{exportError}</p> : undefined}
          lead={
            dock.leftDocked ? undefined : (
              <ToolButton
                icon={PanelLeftOpen}
                label={isSelected ? "Charts and fields" : "Charts"}
                hint="The chart types to drag onto the page, and the fields of the selected visual"
                pressed={leftOpen}
                onClick={() => setLeftOpen((open) => !open)}
              />
            )
          }
        >
          <ToolGroup label="History" priority={90}>
            <VersionsPanel versions={dashboardVersions} canUndo={canUndo(history)} canRedo={canRedo(history)} onUndo={undo} onRedo={redo} onSave={saveVersion} onRestore={restoreVersion} onDelete={(id) => setDashboardVersions((prev) => removeVersion(prev, id))} onStartBranch={startBranch} onUpdateBranch={updateBranch} onMerge={mergeBranch} />
          </ToolGroup>
          <ToolDivider />
          <ToolGroup label="Build" priority={70}>
            <TemplatesPanel ready={!!dataRegistry.activeId && !!datasetCache[dataRegistry.activeId]} datasetName={sources.find((s) => s.id === dataRegistry.activeId)?.name} onUse={addPageFromTemplate} />
            <ArrangePanel
              page={activePage}
              picked={pickedIds.length}
              grouped={!!selectedWidget?.groupId}
              onPhone={!!selectedWidget?.onPhone}
              phoneView={phoneView}
              onAlign={(how) => setWidgets((prev) => reflowContainers(alignWidgets(prev, pickedIds, how, fixedCanvas)))}
              onDistribute={(axis) => setWidgets((prev) => reflowContainers(distributeWidgets(prev, pickedIds, axis)))}
              onTile={() => setWidgets((prev) => tileLayout(prev, fixedCanvas))}
              onZOrder={(how) => setWidgets((prev) => pickedIds.reduce((acc, id) => zOrder(acc, id, how), prev))}
              onGroup={() => setWidgets((prev) => groupWidgets(prev, pickedIds, crypto.randomUUID()))}
              onUngroup={() => setWidgets((prev) => ungroupWidgets(prev, selectedWidget?.groupId ?? ""))}
              onContainer={(direction) => setWidgets((prev) => wrapInContainer(prev, pickedIds, crypto.randomUUID(), direction, { marks: DEFAULT_MARKS, datasetId: selectedWidget?.datasetId ?? null }))}
              onSnapGrid={(grid) => setPages((prev) => prev.map((p) => (p.id === activePageId ? { ...p, snapGrid: grid } : p)))}
              onPageSize={(pageSize) => setPages((prev) => prev.map((p) => (p.id === activePageId ? { ...p, pageSize } : p)))}
              onPhoneView={setPhoneView}
              onTogglePhone={() => setWidgets((prev) => prev.map((w) => (pickedIds.includes(w.id) ? { ...w, onPhone: !selectedWidget?.onPhone } : w)))}
            />
            <Popover open={showPane} onOpenChange={setShowPane}>
              <PopoverTrigger asChild>
                <ToolButton icon={Layers} label="Layers" hint="The visuals of the page in their stacking order: show, hide, reorder" pressed={showPane} />
              </PopoverTrigger>
              <PopoverContent className="w-auto p-3" align="end">
                <SelectionPane
                  widgets={activePage.widgets}
                  selectedId={selectedId}
                  onSelect={selectWidget}
                  onToggleHidden={(id) => setWidgets((prev) => prev.map((w) => (w.id === id ? { ...w, hidden: !w.hidden } : w)))}
                  onReorder={(id, how) => setWidgets((prev) => zOrder(prev, id, how))}
                />
              </PopoverContent>
            </Popover>
            <ParametersPanel
              parameters={parameters}
              fieldSources={sources.filter((s) => s.access === "inline").map((s) => ({ datasetId: s.id, name: s.name, fields: s.headers }))}
              recordsOf={(id) => datasetCache[id]?.records as Record<string, unknown>[] | undefined}
              visuals={widgets.filter((w) => w.chartType !== "slicer" && w.chartType !== "button").map((w, i) => ({ id: w.id, label: `${w.marks.title?.trim() || w.chartType} (${i + 1})` }))}
              onCreate={addParameter}
              onUpdate={updateParameter}
              onDelete={removeParameter}
            />
            <InteractionsPanel
              page={activePage}
              selected={selectedWidget ?? null}
              others={widgets.filter((w) => w.chartType !== "slicer" && w.chartType !== "button").map((w, i) => ({ id: w.id, label: `${w.marks.title?.trim() || w.chartType} (${i + 1})` }))}
              onPageChange={(patch) => setPages((prev) => prev.map((p) => (p.id === activePageId ? { ...p, ...patch } : p)))}
              onInteractionsChange={(id, interactions) => setWidgets((prev) => prev.map((w) => (w.id === id ? { ...w, interactions: Object.keys(interactions).length ? interactions : undefined } : w)))}
            />
          </ToolGroup>
          <ToolDivider />
          <ToolGroup label="Explore" priority={50}>
            <AskPanel host={qaHostFor(dataRegistry.activeId)} />
            <RecommendedPivotsPanel suggest={suggestPivots} onAdd={addRecommendedPivot} />
            <InspectPanel inspect={inspectThisDashboard} onGo={goToIssue} />
            <PerformancePanel recording={perfOn} entries={perfShown} timeline={perfTimeline} onStart={startPerf} onStop={() => setPerfOn(false)} />
          </ToolGroup>
          <ToolDivider />
          <ToolGroup label="Present and share" priority={40}>
            <BookmarksPanel
              bookmarks={allBookmarks}
              onApply={applyBookmark}
              onCapture={captureBookmark}
              onDelete={deleteBookmark}
            />
            <StoryPanel
              stories={stories}
              bookmarks={bookmarks}
              onAdd={addStory}
              onUpdate={updateStory}
              onDelete={(id) => {
                deleteStory(id);
                if (activeStory?.storyId === id) setActiveStory(null);
              }}
              onUpdateBookmarkCaption={updateBookmarkCaption}
              onPlay={playStory}
              onSlideshow={(storyId, seconds, loop) => { goToStoryStep(storyId, 0); setSlideshow({ storyId, seconds, loop }); }}
              onStopSlideshow={() => setSlideshow(null)}
              slideshowing={!!slideshow}
            />
            <ToolButton icon={Eye} label="Reading view" hint="What a viewer sees: a locked filter cannot be changed and a hidden one is not listed" pressed={readingView} onClick={() => setReadingView((v) => !v)} />
            <ToolButton icon={Link2} label="Remember my view" hint="Keep the filters, picks and parameters you set in this browser and put them back when you open the dashboard again" pressed={rememberView} onClick={() => setRememberView((v) => !v)} />
            <ToolButton icon={Copy} label="Copy link" hint="Copy a link that carries the filters and parameters now" onClick={copyViewLink} />
            {pending && (
              <>
                <ToolButton icon={Check} label={applyLabel(pending)} hint="This page holds filter, slicer and parameter changes: the visuals change when you apply them" primary disabled={pending.total === 0} onClick={applyHeld} />
                <ToolButton icon={Undo2} label="Discard" hint="Put the filters, slicers and parameters back as they were at the last Apply" showLabel disabled={pending.total === 0} onClick={discardHeld} />
              </>
            )}
          </ToolGroup>
          <ToolDivider />
          <ToolGroup label="Governance" priority={30}>
            <StagesPanel current={() => ({ pages, globalFilters, bookmarks, stories, parameters })} />
            <ViewAsSelect assetIds={Object.keys(rawDatasetCache)} />
            <GovernancePopover assetId={DASHBOARD_ASSET_ID} name="Dashboard" toolbar />
            <CommentsPanel pageId={activePage.id} pageName={activePage.name} widget={selectedWidget ? { id: selectedWidget.id, label: selectedWidget.marks.title?.trim() || selectedWidget.chartType } : null} />
          </ToolGroup>
          <ToolGroup label="Export" end>
            {widgets.length > 0 && (
              <AppPackager pages={pages.map((p) => ({ id: p.id, name: p.name, hidden: p.hidden }))} roles={[...new Set([...Object.values(viewAs.rules).flatMap(rolesOf), OTHERS_ROLE])]} busy={exporting} onBuild={(audiences) => void exportApp(audiences)} />
            )}
            <ExportMenu disabled={widgets.length === 0} busy={exporting} pageCount={pages.length} onPng={() => void exportCanvas()} onPdf={(scope) => void exportPdf(scope)} onPptx={() => void exportPptx(pages.length > 1 ? "all" : "current")} />
          </ToolGroup>
        </DashboardToolbar>
        <AutoRefreshBar settings={autoRefresh.settings} state={autoRefresh.state} onChange={autoRefresh.setSettings} onRefreshNow={autoRefresh.refreshNow} now={clock} />
        <PipelineRefreshBanner liveResults={liveChartResults} />
        <AssetWarningsBanner assetIds={[...new Set(widgets.map((w) => w.datasetId).filter((d): d is string => !!d))]} />
        {d4Pending && d4Findings && d4Findings.length > 0 && (
          <D4Notice
            findings={d4Findings}
            onDismiss={() => setAcknowledgedNotices((cur) => (cur.includes("d4") ? cur : [...cur, "d4"]))}
            onShow={(finding) => {
              setActivePageId(finding.pageId);
              setSelectedId(finding.widgetId);
            }}
          />
        )}
        <DashboardDataVersions
          datasetIds={[...new Set(widgets.map((w) => w.datasetId).filter((id): id is string => !!id))]}
          pins={datasetPins}
          setPin={setDatasetPin}
        />
        {/* Dataset picker bar — affects the selected widget */}
        <div className="flex-shrink-0 flex items-center gap-2 border-b border-studio-border bg-studio-panel px-3 py-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Dataset
          </span>
          <Select
            value={selectedWidget?.datasetId ?? NO_DATASET}
            disabled={!selectedId}
            onValueChange={(value) => {
              const newId = value === NO_DATASET ? null : value;
              if (!selectedId) return;
              updateWidget(selectedId, (w) => ({
                ...w,
                datasetId: newId,
                shelves: createShelfState(),
              }));
            }}
          >
            <SelectTrigger className="h-7 text-xs min-w-[160px]">
              <SelectValue placeholder="No dataset" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_DATASET}>No dataset</SelectItem>
              {sources.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                  {s.access === "cursor"
                    ? ` (${s.totalRows.toLocaleString()} rows)`
                    : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {selectedId &&
            selectedWidget?.datasetId &&
            loadingIds.has(selectedWidget.datasetId) && (
              <span className="text-[11px] text-muted-foreground">
                Loading…
              </span>
            )}
          {selectedId &&
            selectedWidget?.datasetId &&
            errorIds[selectedWidget.datasetId] && (
              <span className="text-[11px] text-destructive">
                {errorIds[selectedWidget.datasetId]}
              </span>
            )}
          {/* Aggregation status for cursor or database sources */}
          {selectedWidget?.datasetId &&
            !loadingIds.has(selectedWidget.datasetId) &&
            !errorIds[selectedWidget.datasetId] &&
            (() => {
              const source = sources.find(
                (s) => s.id === selectedWidget.datasetId,
              );
              const isDbSource =
                source?.access === "inline" &&
                source.queryBacked &&
                source.connectionId &&
                source.tableRef;
              const isCursorSource = source?.access === "cursor";
              if (!isDbSource && !isCursorSource) return null;

              const groupByField = selectedWidget?.shelves.columns.find(
                (f) => f.type === "dimension",
              )?.id;
              const measureFields = selectedWidget ? streamedMeasureIds(selectedWidget.shelves) : [];
              const cacheKey =
                groupByField && measureFields.length
                  ? `${selectedWidget.id}:${groupByField}:${measureFields.join(",")}`
                  : null;
              const isAggregating = cacheKey && aggregating.has(cacheKey);
              const aggResult = cacheKey ? aggregateCache[cacheKey] : null;
              if (isAggregating) {
                return (
                  <span className="text-[11px] text-primary">Aggregating…</span>
                );
              }
              if (aggResult) {
                return (
                  <span className="text-[11px] text-muted-foreground/70">
                    Aggregated {aggResult.rowsProcessed.toLocaleString()} rows.
                  </span>
                );
              }
              return null;
            })()}
          {isSelected && !dock.inspectorDocked && (
            <ToolButton
              icon={PanelRightOpen}
              label="Format"
              hint="Format and filter the selected visual"
              showLabel
              pressed={inspectorOpen}
              onClick={() => setInspectorOpen((open) => !open)}
              className="ml-auto h-7"
            />
          )}
        </div>

        {/* Shelves — always in DOM, max-height animates in/out */}
        <div
          className="flex-shrink-0 transition-all duration-200 ease-in-out overflow-y-auto"
          style={{
            maxHeight: isSelected ? "20rem" : "0px",
            opacity: isSelected ? 1 : 0,
          }}
        >
          <div className="border-b border-studio-border bg-studio-panel">
            {getShelfSlots(selectedWidget?.chartType).map((slot) => (
              <div key={slot.role} className="border-b border-studio-border" title={slot.hint}>
                <Shelf
                  label={slot.label}
                  shelfRole={slot.role}
                  fields={selectedWidget?.shelves[slot.role] ?? []}
                  onDrop={(f, origin) => handleShelfDrop(slot.role, f, origin)}
                  onRemove={(id) => handleShelfRemove(slot.role, id)}
                  onChangeAgg={handleShelfAggChange}
                  onChangeFormat={handleShelfFormatChange}
                  onChangeGrouping={handleShelfGroupingChange}
                  onChangeItems={handleShelfItemsChange}
                  valuesOf={shelfValuesOf}
                  acceptType={slot.acceptType}
                  allowRaw={allowsRawValues(selectedWidget?.chartType)}
                  parameters={listParameters}
                  onChangeParam={handleShelfParamChange}
                  onAddCalculation={(expression) => handleShelfCalculation(slot.role, expression)}
                />
              </div>
            ))}
          </div>
        </div>

        <SelectionsBar
          items={selectionSummary(activePage, (c) => `${c.field}: ${conditionSummary(c)}`)}
          onClear={(item) => setPages((prev) => prev.map((p) => (p.id === activePageId ? clearSelection(p, item) : p)))}
        />

        {/* Canvas: a fixed-size page inside a scrolling, zoomable viewport */}
        <div className="relative flex-1 min-h-0" style={{ minHeight: 400 }}>
          <div
            ref={viewportRef}
            className="absolute inset-0 flex overflow-auto bg-foreground/[0.05]"
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleCanvasDrop}
            onClick={() => {
              setSelectedId(null);
              setDrillthroughMenu(null);
            }}
          >
            <div
              className="m-auto shrink-0"
              style={{ padding: CANVAS_PADDING, width: canvasSize.width * zoom + CANVAS_PADDING * 2, height: canvasSize.height * zoom + CANVAS_PADDING * 2 }}
            >
              <div ref={pageBoxRef} className="relative" style={{ width: canvasSize.width * zoom, height: canvasSize.height * zoom }}>
                <div
                  id={CANVAS_ID}
                  className="absolute left-0 top-0 bg-studio-bg shadow-lg ring-1 ring-foreground/15"
                  style={{ width: canvasSize.width, height: canvasSize.height, transform: `scale(${zoom})`, transformOrigin: "0 0" }}
                >
          {widgets.length === 0 && (
            <div className="absolute inset-0 flex items-center justify-center text-muted-foreground pointer-events-none">
              <div className="text-center">
                <p className="text-sm">Drag a chart type here</p>
                <p className="text-xs text-muted-foreground/60 mt-1">
                  from the left panel
                </p>
              </div>
            </div>
          )}
          {visibleWidgets.map((widget) => {
            const { chartData, measureKeys, hasConfig, notice, matrix, quotedText, totals, pending } =
              getWidgetChartData(widget);
            const widgetDataset = widget.datasetId
              ? datasetCache[widget.datasetId]
              : null;
            // Pass aggregation status per widget
            const source = sources.find(
              (s) => s.id === widget.datasetId,
            );
            const isDbSource =
              source?.access === "inline" &&
              source.queryBacked &&
              source.connectionId &&
              source.tableRef;
            const isCursor = source?.access === "cursor";
            // Hierarchy-aware: with 2+ dimension fields on Columns, the active level is
            // whichever one drillPath hasn't already selected a value for (see the identical
            // derivation in computeWidgetChartData, which this must stay consistent with).
            const hierarchyDims = widget.shelves.columns.filter((f) => f.type === "dimension");
            const activeLevel = Math.min((widget.drillPath ?? []).length, Math.max(hierarchyDims.length - 1, 0));
            const groupByField = hierarchyDims[activeLevel]?.id;
            const measureFields = streamedMeasureIds(widget.shelves);
            const cacheKey =
              (isCursor || isDbSource) && groupByField && measureFields.length
                ? `${widget.id}:${groupByField}:${measureFields.join(",")}`
                : null;
            const isAggregating = (cacheKey ? aggregating.has(cacheKey) : false) || !!pending;

            return (
              <CanvasWidget
                key={widget.id}
                widget={widget}
                selected={widget.id === selectedId || extraSelected.includes(widget.id)}
                onSelect={selectWidget}
                onToggleParameter={toggleParameter}
                onRunWorkflow={runWorkflowButton}
                workflowStatus={workflowStatus[widget.id]}
                readingView={readingView}
                onPersonalize={(id, type) => setViewerChartTypes((prev) => { const original = widgets.find((x) => x.id === id)?.personalizedFrom ?? widgets.find((x) => x.id === id)?.chartType; const next = { ...prev }; if (type === original) delete next[id]; else next[id] = type; return next; })}
                onDownload={downloadWidgetData}
                reportRender={perfOn}
                qaHost={qaHostFor}
                writebackHost={writebackHostFor}
                scorecardHost={scorecardHostFor}
                objectText={widget.chartType === "textbox" ? applyParameterTemplate(fillMeasureTokens(widget.marks.text, (f) => { const v = measureValue(f, widget.datasetId); return v; }), parameters) : undefined}
                onRemove={removeWidget}
                onChartFromPivot={createPivotChart}
                onUnlinkPivot={unlinkPivot}
                onPinTile={activePage.shared ? undefined : pinToShared}
                onUnpinTile={unpinSharedTile}
                onOpenSource={(pageId) => { setActivePageId(pageId); setSelectedId(null); }}
                onResizeStop={updateWidgetSize}
                onDragStop={updateWidgetPosition}
                chartData={widget.datasetId && (!source || errorIds[widget.datasetId]) ? [] : chartData}
                measureKeys={measureKeys}
                hasConfig={hasConfig}
                notice={widget.datasetId && !source ? "Dataset unavailable. Restore it in Data Hub or choose another dataset. Your visualization is preserved." : (widget.datasetId && errorIds[widget.datasetId]) || notice}
                matrix={widget.datasetId && (!source || errorIds[widget.datasetId]) ? undefined : matrix}
                totals={widget.datasetId && (!source || errorIds[widget.datasetId]) ? undefined : totals}
                rawRecords={widget.chartType === "slicer" && widgetDataset ? (engineSlicerRows(widget, widget.marks.slicerRelevantOnly && !widget.marks.slicerStates ? effectiveConditionsFor(widget) : []) ?? slicerRecords(widget, widgetDataset.records, effectiveConditionsFor(widget))) : widgetDataset?.records}
                researchFiltersActive={!!widget.research && effectiveConditionsFor(widget).length > 0}
                researchDataSampled={!!widget.research && source?.access === 'cursor' && (source.totalRows ?? 0) > (widgetDataset?.records.length ?? 0)}
                isAggregating={isAggregating}
                groupByField={groupByField}
                onSlicerSelectionChange={handleSlicerSelectionChange}
                onSlicerPatch={handleSlicerPatch}
                quotedText={quotedText}
                actionTrigger={activePage.actionTrigger}
                highlight={(() => {
                  const cf = activePage.crossFilter;
                  return cf && !cf.empty && groupByField === cf.field && crossFilterEffect(widget, cf, activePage.interactionMode) === "highlight" ? { field: cf.field, values: crossFilterValues(cf) } : undefined;
                })()}
                slicerAvailable={widget.chartType === "slicer" && widget.marks.slicerStates && widgetDataset ? (engineSlicerRows(widget, effectiveConditionsFor(widget)) ?? applyRowFilters(widgetDataset.records, effectiveConditionsFor(widget))) : undefined}
                colorField={widget.shelves.color[0]?.id}
                sizeField={widget.shelves.size[0]?.id}
                shapeField={widget.shelves.shape[0]?.id}
                detailField={widget.shelves.detail[0]?.id}
                tooltipFields={getTooltipFields(widget)}
                playAxisField={widget.shelves.playAxis[0]?.id}
                bookmarks={allBookmarks}
                onApplyBookmark={applyBookmark}
                parameters={dataParameters}
                onDrillUp={handleDrillUp}
                zoom={zoom}
                defaultValueFormat={defaultFormats[widget.id]}
                valueOrder={valueOrders[widget.id]}
              />
            );
          })}

          {/* Tooltip page — another visual, narrowed to the mark pointed at, in a small window beside the pointer */}
          {tooltipPeek && (() => {
            const source = widgets.find((w) => w.id === tooltipPeek.sourceId);
            const target = source?.tooltipWidgetId ? pivoted.find((w) => w.id === source.tooltipWidgetId) : undefined;
            if (!source || !target || (target.datasetId && !sources.some((item) => item.id === target.datasetId))) return null;
            const narrowed = tooltipChartData(target, { field: tooltipPeek.field, value: tooltipPeek.value }, { parameters: dataParameters, sources, datasetCache, aggregateCache, calculatedFields, conditionsFor: effectiveConditionsFor, engine: dashboardEngine });
            const records = target.datasetId ? (datasetCache[target.datasetId]?.records as Record<string, unknown>[] | undefined) : undefined;
            const tipWidth = 280, tipHeight = 190;
            const left = Math.max(0, Math.min(canvasSize.width - tipWidth, source.x + tooltipPeek.x + 14));
            const top = Math.max(0, Math.min(canvasSize.height - tipHeight, source.y + tooltipPeek.y + 14));
            return (
              <div className="absolute z-40 pointer-events-none overflow-hidden rounded border border-studio-border bg-studio-panel shadow-xl" style={{ left, top, width: tipWidth, height: tipHeight }} data-testid="tooltip-page">
                <div className="px-2 py-1 text-[10px] font-semibold border-b border-studio-border truncate">{tooltipPeek.value}</div>
                <ChartArea
                  data={narrowed.chartData}
                  measureKeys={narrowed.measureKeys}
                  chartType={target.chartType}
                  marks={target.marks}
                  hasConfig={narrowed.hasConfig}
                  notice={narrowed.notice}
                  rawRecords={records ? applyRowFilters(records, [{ id: "__tooltip__", field: tooltipPeek.field, fieldType: "dimension", op: "in", values: [tooltipPeek.value], scope: "visual" }]) : undefined}
                  customPalette={target.customPalette}
                  width={tipWidth}
                  height={tipHeight - 24}
                  parameters={dataParameters}
                />
              </div>
            );
          })()}

          {/* Drill-through menu — appears after right-clicking a mark */}
          {drillthroughMenu && (() => {
            const targets = drillthroughTargets(pages, drillthroughMenu.field, activePageId);
            return (
              <div
                className="absolute z-30 w-56 rounded border border-studio-border bg-studio-panel shadow-xl text-xs py-1"
                style={{ left: drillthroughMenu.x, top: drillthroughMenu.y }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-muted-foreground border-b border-studio-border">
                  Drill through on &quot;{String(drillthroughMenu.value)}&quot;
                </div>
                {drillthroughMenu.widgetId && (
                  <button
                    className="w-full text-left px-2.5 py-1.5 hover:bg-primary/10 hover:text-primary transition-colors border-b border-studio-border"
                    onClick={() => {
                      setCrossFilter(activePageId, nextCrossFilter(activePage.crossFilter, { field: drillthroughMenu.field, value: drillthroughMenu.value, widgetId: drillthroughMenu.widgetId as string }, activePage.clearBehavior));
                      setDrillthroughMenu(null);
                    }}
                  >
                    Use as filter for the other visuals
                  </button>
                )}
                {drillthroughMenu.widgetId && (
                  <button
                    className="w-full text-left px-2.5 py-1.5 hover:bg-primary/10 hover:text-primary transition-colors border-b border-studio-border"
                    onClick={() => explainMark(drillthroughMenu.widgetId, drillthroughMenu.field, drillthroughMenu.value)}
                  >
                    Why is this high or low?
                  </button>
                )}
                {explanation && (
                  <div className="px-2.5 py-2 text-[11px] border-b border-studio-border" role="status" data-explain="mark">
                    {explanation}
                  </div>
                )}
                {targets.length === 0 ? (
                  <div className="px-2.5 py-2 text-[11px] text-muted-foreground">
                    No drill-through page for <b>{drillthroughMenu.field}</b>. Right-click a dashboard tab below to set one as a target.
                  </div>
                ) : (
                  targets.map((p) => (
                    <button
                      key={p.id}
                      className="w-full text-left px-2.5 py-1.5 hover:bg-primary/10 hover:text-primary transition-colors"
                      onClick={() => navigateDrillthrough(p.id)}
                    >
                      Drill through to {p.name}
                    </button>
                  ))
                )}
              </div>
            );
          })()}
                </div>
              </div>
            </div>
          </div>
          {showMinimap && (
            <CanvasMinimap
              size={canvasSize}
              widgets={widgets}
              zoom={zoom}
              metrics={viewport}
              selectedId={selectedId}
              onNavigate={navigateMinimap}
            />
          )}
        </div>

        {/* Dashboard page tabs — Tableau/Excel-style strip for multiple dashboards */}
        <div className="min-w-0 flex-shrink-0 flex items-center gap-1 border-t border-studio-border bg-studio-panel px-2 py-1">
          <div className="min-w-0 flex-1 flex items-center gap-1 overflow-x-auto overflow-y-hidden">
            {drillthroughContext && (
              <button
                className="flex items-center gap-1 rounded px-2 py-1 text-[11px] bg-accent/15 text-accent hover:bg-accent/25 transition-colors shrink-0"
                onClick={goBackFromDrillthrough}
                title={`Back to the page you drilled through from`}
              >
                ← Back
              </button>
            )}
            {pages.map((page) => (
              <div
                key={page.id}
                role="button"
                tabIndex={0}
                className={`group flex items-center gap-1 rounded px-2 py-1 text-[11px] cursor-pointer shrink-0 ${
                  page.id === activePageId
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-muted/50"
                }`}
                onClick={() => switchPage(page.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    switchPage(page.id);
                  }
                }}
                onDoubleClick={() => {
                  setRenameValue(page.name);
                  setRenameTarget(page);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setDrillthroughValue((page.drillthroughFields ?? []).join(", "));
                  setDrillthroughTarget(page);
                }}
                title="Double-click to rename · right-click to set as a drill-through target"
              >
                {!!page.drillthroughFields?.length && (
                  <span className="text-[9px] px-1 rounded bg-accent/20 text-accent" title={`Drill-through target: ${page.drillthroughFields.join(", ")}`}>
                    ⤵
                  </span>
                )}
                <span className="max-w-[10rem] truncate">{page.name}</span>
                <button
                  className="opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity"
                  onClick={(e) => {
                    e.stopPropagation();
                    setRenameValue(page.name);
                    setRenameTarget(page);
                  }}
                  title="Rename dashboard"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  className="opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity"
                  onClick={(e) => {
                    e.stopPropagation();
                    setDrillthroughValue((page.drillthroughFields ?? []).join(", "));
                    setDrillthroughTarget(page);
                  }}
                  title="Configure drill-through target"
                >
                  <Link2 className="h-3 w-3" />
                </button>
                <button
                  className="opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity"
                  onClick={(e) => {
                    e.stopPropagation();
                    duplicatePage(page.id);
                  }}
                  title="Duplicate dashboard"
                >
                  <Copy className="h-3 w-3" />
                </button>
                <button
                  className={`transition-opacity ${page.hidden ? "opacity-80" : "opacity-0 group-hover:opacity-60 hover:!opacity-100"}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setPages((prev) => prev.map((p) => (p.id === page.id ? { ...p, hidden: p.hidden ? undefined : true } : p)));
                  }}
                  title={page.hidden ? "Hidden from PDF exports; click to include it" : "Leave this dashboard out of PDF exports"}
                  aria-pressed={!!page.hidden}
                >
                  <Eye className={`h-3 w-3 ${page.hidden ? "line-through" : ""}`} />
                </button>
                <button
                  className="opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSplitValue("");
                    setSplitTarget(page);
                  }}
                  title="Make a dashboard for each value of a field"
                >
                  <Layers className="h-3 w-3" />
                </button>
                {pages.length > 1 && (
                  <button
                    className="opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeletePageTarget(page);
                    }}
                    title="Delete dashboard"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
          <button
            className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted/50 shrink-0"
            onClick={addPage}
            title="Add dashboard"
          >
            <Plus className="h-3 w-3" /> New dashboard
          </button>
          <CanvasControls
            size={canvasSize}
            onSizeChange={changeCanvasSize}
            zoom={zoom}
            zoomMode={zoomMode}
            onZoomModeChange={(mode) => changeZoom(mode)}
            minimap={showMinimap}
            onMinimapChange={changeMinimap}
          />
        </div>
      </div>

      {/* Rename dashboard */}
      <Dialog
        open={!!renameTarget}
        onOpenChange={(open) => !open && setRenameTarget(null)}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Rename dashboard</DialogTitle>
          </DialogHeader>
          <Input
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && renameTarget && renameValue.trim()) {
                renamePage(renameTarget.id, renameValue.trim());
                setRenameTarget(null);
              }
            }}
            autoFocus
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRenameTarget(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (renameTarget && renameValue.trim()) {
                  renamePage(renameTarget.id, renameValue.trim());
                }
                setRenameTarget(null);
              }}
            >
              Rename
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Configure drill-through target field(s) */}
      <Dialog
        open={!!drillthroughTarget}
        onOpenChange={(open) => !open && setDrillthroughTarget(null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              Drill-through target, &quot;{drillthroughTarget?.name}&quot;
            </DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            Comma-separated field name(s), matching Columns dimensions used elsewhere. Leave blank to clear.
          </p>
          <Input
            value={drillthroughValue}
            onChange={(e) => setDrillthroughValue(e.target.value)}
            placeholder="e.g. region, product"
            autoFocus
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDrillthroughTarget(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (drillthroughTarget) {
                  setDrillthroughFields(
                    drillthroughTarget.id,
                    drillthroughValue.split(",").map((f) => f.trim()).filter(Boolean),
                  );
                }
                setDrillthroughTarget(null);
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* A dashboard for each value of a field (Excel's Show Report Filter Pages) */}
      <Dialog open={!!splitTarget} onOpenChange={(open) => !open && setSplitTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>A dashboard for each value, from &quot;{splitTarget?.name}&quot;</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            Pick a field. Each value gets its own copy of the dashboard, filtered to that value and with the filter locked, to hand each region, customer or product its own page.
          </p>
          <Input value={splitValue} onChange={(e) => setSplitValue(e.target.value)} list="split-fields" placeholder="e.g. region" aria-label="Field to split by" autoFocus />
          <datalist id="split-fields">
            {[...new Set(Object.values(datasetCache).flatMap((d) => d.headers))].map((h) => (
              <option key={h} value={h} />
            ))}
          </datalist>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setSplitTarget(null)}>
              Cancel
            </Button>
            <Button
              disabled={splitValue.trim() === ""}
              onClick={() => {
                if (splitTarget) splitPageByValue(splitTarget.id, splitValue.trim());
                setSplitTarget(null);
              }}
            >
              Make dashboards
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete dashboard confirmation */}
      <AlertDialog
        open={!!deletePageTarget}
        onOpenChange={(open) => !open && setDeletePageTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete &quot;{deletePageTarget?.name}&quot;?</AlertDialogTitle>
            <AlertDialogDescription>
              This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deletePageTarget) removePage(deletePageTarget.id);
                setDeletePageTarget(null);
              }}
              className={buttonVariants({ variant: "destructive" })}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Right rail — Format (MarksPanel) / Filters (FiltersShelf) tabs: beside the canvas, its width animating in/out, or over the canvas
          from the dataset bar's Format button when the editor is too narrow for it (editorDock.ts) */}
      <div
        role={dock.inspectorDocked ? undefined : "region"}
        aria-label={dock.inspectorDocked ? undefined : "Format and filters"}
        onKeyDown={dock.inspectorDocked ? undefined : (e) => { if (e.key === "Escape" && e.currentTarget.contains(e.target as Node)) setInspectorOpen(false); }}
        className={
          dock.inspectorDocked
            ? "flex-shrink-0 overflow-hidden transition-all duration-200 ease-in-out h-full"
            : cn("absolute inset-y-0 right-0 z-30 w-[min(16rem,calc(100%-2.5rem))] overflow-hidden shadow-[-12px_0_32px_-12px_rgb(0_0_0/0.6)]", !(isSelected && inspectorOpen) && "hidden")
        }
        style={
          dock.inspectorDocked
            ? {
                width: isSelected ? "16rem" : "0px",
                opacity: isSelected ? 1 : 0,
              }
            : undefined
        }
      >
        <div className={cn("h-full flex flex-col bg-studio-sidebar border-l border-studio-border", dock.inspectorDocked ? "w-64" : "w-full")}>
          <div className="shrink-0 flex border-b border-studio-border">
            {(["format", "filters"] as const).map((tab) => {
              const filterCount =
                activePage.filterConditions.filter((c) => (c.scope === "visual" && c.widgetId === selectedId) || (c.scope === "visuals" && !!selectedId && (c.widgetIds ?? []).includes(selectedId))).length +
                activePage.filterConditions.filter((c) => c.scope === "page").length +
                globalFilters.length;
              return (
                <button
                  key={tab}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-[11px] font-semibold uppercase tracking-wider transition-colors ${
                    rightPanelTab === tab
                      ? "text-primary border-b-2 border-primary -mb-px"
                      : "text-muted-foreground hover:text-foreground/80"
                  }`}
                  onClick={() => setRightPanelTab(tab)}
                >
                  {tab === "format" ? "Format" : "Filters"}
                  {tab === "filters" && filterCount > 0 && (
                    <span className="flex items-center justify-center h-3.5 min-w-[0.875rem] px-1 rounded-full bg-primary/20 text-primary text-[9px] leading-none">
                      {filterCount}
                    </span>
                  )}
                </button>
              );
            })}
            {!dock.inspectorDocked && (
              <button
                type="button"
                aria-label="Close format and filters"
                title="Close"
                onClick={() => setInspectorOpen(false)}
                className="grid w-8 shrink-0 place-items-center text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="flex-1 min-h-0">
            {rightPanelTab === "format" ? (
              <MarksPanel
                marks={selectedWidget?.marks ?? DEFAULT_MARKS}
                customPalette={selectedWidget?.customPalette}
                chartType={selectedWidget?.chartType ?? "line"}
                onMarksChange={updateMarks}
                onPaletteChange={updatePalette}
                filters={filters}
                onFiltersChange={setFilters}
                seriesCount={selectedSeriesCount}
                sortFieldValues={sortFieldValues}
                colorNames={colorNames}
                columnSortFieldValues={columnSortFieldValues}
                bookmarks={bookmarks}
                customBackground={selectedWidget?.customBackground}
                onCustomBackgroundChange={updateCustomBackground}
                parameters={parameters}
                extra={
                  selectedWidget ? (
                    <WidgetSettings
                      widget={selectedWidget}
                      parameters={parameters}
                      others={visibleWidgets.filter((w) => w.id !== selectedWidget.id && w.chartType !== "slicer" && w.chartType !== "button" && !isObjectType(w.chartType)).map((w, i) => ({ id: w.id, label: `${w.marks.title?.trim() || w.chartType} (${i + 1})` }))}
                      onChange={(patch) => updateWidget(selectedWidget.id, (w) => ({ ...w, ...patch }))}
                    />
                  ) : null
                }
              />
            ) : (
              <FiltersShelf
                visualConditions={activePage.filterConditions.filter((c) => (c.scope === "visual" && c.widgetId === selectedId) || (c.scope === "visuals" && !!selectedId && (c.widgetIds ?? []).includes(selectedId)))}
                pageConditions={activePage.filterConditions.filter((c) => c.scope === "page")}
                allPagesConditions={globalFilters.filter((c) => c.scope !== "dataset")}
                datasetConditions={globalFilters.filter((c) => c.scope === "dataset" && !!selectedWidget && c.datasetId === selectedWidget.datasetId)}
                selectedDatasetId={selectedWidget?.datasetId ?? null}
                visuals={widgets.filter((w) => w.chartType !== "slicer" && w.chartType !== "button").map((w, i) => ({ id: w.id, label: `${w.marks.title?.trim() || w.chartType} (${i + 1})` }))}
                readingView={readingView}
                onMove={moveFilterCondition}
                selectedWidgetId={selectedId}
                records={selectedDatasetAugmented?.records ?? []}
                measureFields={activeMeasures}
                parameters={parameters}
                onAdd={(scope, condition) =>
                  scope === "all_pages" || scope === "dataset"
                    ? setGlobalFilters((prev) => [...prev, { ...condition, id: createFilterId(), scope }])
                    : addFilterCondition({ ...condition, scope })
                }
                onUpdate={updateFilterCondition}
                onRemove={removeFilterCondition}
              />
            )}
          </div>
        </div>
      </div>


      {/* Story Player — appears while a story is playing; each Prev/Next replays
          that step's bookmark (filters/cross-filter/slicer state) via applyBookmark. */}
      {activeStory && (() => {
        const story = stories.find((s) => s.id === activeStory.storyId);
        if (!story) return null;
        const bookmarkId = story.pointBookmarkIds[activeStory.stepIndex];
        const bookmark = bookmarks.find((b) => b.id === bookmarkId);
        return (
          <div className="fixed top-14 left-1/2 -translate-x-1/2 z-50 w-[min(90vw,32rem)] rounded-lg border border-studio-border bg-studio-panel shadow-xl px-4 py-2.5">
            <div className="flex items-center gap-2 mb-1">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-primary">{story.name}</span>
              <span className="text-[10px] text-muted-foreground ml-auto">
                {activeStory.stepIndex + 1} / {story.pointBookmarkIds.length}
              </span>
              <button className="text-muted-foreground hover:text-foreground" onClick={() => setActiveStory(null)}>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="text-xs text-foreground/90 mb-2 min-h-[1.5em]">
              {bookmark?.caption || <span className="italic text-muted-foreground">No caption for this step.</span>}
            </p>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                className="h-6 text-[10px] px-2"
                disabled={activeStory.stepIndex === 0}
                onClick={() => goToStoryStep(activeStory.storyId, activeStory.stepIndex - 1)}
              >
                ← Prev
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-6 text-[10px] px-2"
                disabled={activeStory.stepIndex >= story.pointBookmarkIds.length - 1}
                onClick={() => goToStoryStep(activeStory.storyId, activeStory.stepIndex + 1)}
              >
                Next →
              </Button>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
