// dashboard/CanvasWidget.tsx
import { memo, useMemo } from "react";
import { Rnd } from "react-rnd";
import { X, GripVertical, Pencil, Bookmark as BookmarkIcon, BarChart3, Link2Off, Pin, PinOff, CornerUpLeft } from "lucide-react";
import { ChartArea } from "./ChartArea";
import { drillsOnClick } from "./matrixRows";
import { SlicerWidget } from "./SlicerWidget";
import { ObjectWidget, isObjectType } from "./ObjectWidgets";
import { QaBox, type QaHost } from "./qa/QaBox";
import { WritebackTable, type WritebackHost } from "./WritebackTable";
import { ScorecardTable, type ScorecardHost } from "./ScorecardTable";
import { WorkflowButton, type WorkflowStatus } from "./WorkflowButton";
import { Button } from "@/components/ui/button";
import { applyParameterTemplate, type DashboardBookmark, type DashboardParameter, type DashboardWidget } from "./types";
import type { ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";
import { CHART_REGISTRY } from "@/components/studio/chart-registry";
import { emptyStateHint } from "./shelfConfig";
import { valueLabelsFor, type WidgetChartResult } from "./chartData";

interface CanvasWidgetProps {
  widget: DashboardWidget;
  selected: boolean;
  onSelect: (id: string, additive?: boolean) => void;
  /** A button set to flip a true/false parameter. */
  onToggleParameter?: (parameterId: string) => void;
  /** A button set to run a workflow was pressed, with the files the viewer picked; and how its last run went. */
  onRunWorkflow?: (widget: DashboardWidget, files: Record<string, File | undefined>) => void;
  workflowStatus?: WorkflowStatus;
  /** The text of a text box with the parameters and numbers it quotes filled in. */
  objectText?: string;
  /** A download button was pressed. */
  onDownload?: (widget: DashboardWidget) => void;
  /** Reading view: a visual that lets the viewer switch its chart type offers the choice. */
  readingView?: boolean;
  onPersonalize?: (widgetId: string, chartType: string) => void;
  onRemove: (id: string) => void;
  /** On a pivot table (matrix): make a chart of its fields beside it. */
  onChartFromPivot?: (id: string) => void;
  /** On a chart made from a pivot: stop following the pivot's fields. */
  onUnlinkPivot?: (id: string) => void;
  /** Pin this visual to the shared dashboard; on a pinned tile, cut it loose or go to its source page. */
  onPinTile?: (id: string) => void;
  onUnpinTile?: (id: string) => void;
  onOpenSource?: (pageId: string) => void;
  onResizeStop: (id: string, size: { width: number; height: number }) => void;
  onDragStop: (id: string, pos: { x: number; y: number }) => void;
  chartData: Record<string, unknown>[];
  measureKeys: string[];
  hasConfig: boolean;
  /** Why nothing is drawn, when the reason is more specific than "drop fields here". */
  notice?: string;
  /** Set when the chart shows a correlation matrix; `note` says which fields were left out. */
  matrix?: { kind: "correlation"; note?: string };
  /** A matrix's Total row, worked out over all the rows of each column. */
  totals?: WidgetChartResult["totals"];
  rawRecords?: Record<string, unknown>[];
  isAggregating?: boolean;   // new prop
  groupByField?: string | null;
  onSlicerSelectionChange?: (id: string, values: (string | number)[]) => void;
  /** A slicer's changes other than its picked values: a date range, a relative window. */
  onSlicerPatch?: (id: string, patch: Partial<DashboardWidget>) => void;
  /** A slicer showing the states of its values: the rows the other filters leave. */
  slicerAvailable?: Record<string, unknown>[];
  colorField?: string | null;
  sizeField?: string | null;
  shapeField?: string | null;
  detailField?: string | null;
  tooltipFields?: string[];
  playAxisField?: string | null;
  researchFiltersActive?: boolean;
  researchDataSampled?: boolean;
  bookmarks?: DashboardBookmark[];
  onApplyBookmark?: (bookmark: DashboardBookmark) => void;
  parameters?: DashboardParameter[];
  /** Pops the widget's drillPath back to `toLevel` entries (0 = fully reset to the top level). */
  onDrillUp?: (widgetId: string, toLevel: number) => void;
  /** Zoom of the canvas the widget sits in, so dragging and resizing follow the pointer. */
  zoom?: number;
  /** How the chart's numbers are written when the chart sets no format: the measure's own, else the column's. */
  defaultValueFormat?: ColumnFormatSpec | null;
  /** The order the dataset keeps for the values of the category field (Low, Medium, High), used when the chart sets no sort of its own. */
  valueOrder?: string[];
  /** What triggers a pick on this page, and the marks of another visual this one only highlights. */
  actionTrigger?: "click" | "hover" | "menu";
  /** Each frame reports when its chart is drawn (a performance recording is on). */
  reportRender?: boolean;
  highlight?: { field: string; values: (string | number)[] };
  /** What a question box on the page asks the data with. */
  qaHost?: (datasetId: string | null) => QaHost;
  /** What a write-back table shows and how it saves. */
  writebackHost?: (widget: DashboardWidget) => WritebackHost | null;
  /** The goals a scorecard lists. */
  scorecardHost?: (widget: DashboardWidget) => ScorecardHost | null;
  /** The titles with the numbers they quote filled in. */
  quotedText?: { title?: string; xAxisTitle?: string; yAxisTitle?: string };
}

// Memoized: the canvas can hold many widgets, and editing/dragging/resizing
// ONE of them shouldn't re-render every other widget's chart. Callers must
// keep this component's props reference-stable (see Dashboard.tsx's
// getTooltipFields / stable onSelect) or memo silently does nothing.
export const CanvasWidget = memo(function CanvasWidget({
  widget,
  selected,
  onSelect,
  onToggleParameter,
  onRunWorkflow,
  workflowStatus,
  objectText,
  onDownload,
  readingView,
  onPersonalize,
  onRemove,
  onChartFromPivot,
  onUnlinkPivot,
  onPinTile,
  onUnpinTile,
  onOpenSource,
  onResizeStop,
  onDragStop,
  chartData,
  measureKeys,
  hasConfig,
  notice,
  matrix,
  totals,
  rawRecords,
  isAggregating = false,    // default false
  groupByField,
  onSlicerSelectionChange,
  onSlicerPatch,
  slicerAvailable,
  colorField,
  sizeField,
  shapeField,
  detailField,
  tooltipFields,
  playAxisField,
  researchFiltersActive,
  researchDataSampled,
  bookmarks,
  onApplyBookmark,
  parameters,
  onDrillUp,
  zoom = 1,
  defaultValueFormat,
  valueOrder,
  actionTrigger,
  reportRender,
  highlight,
  qaHost,
  writebackHost,
  scorecardHost,
  quotedText,
}: CanvasWidgetProps) {
  const handleClass = "widget-drag-handle";
  // What this chart type still needs, for the empty chart.
  const emptyHint = useMemo(() => emptyStateHint(widget.chartType, widget.shelves), [widget.chartType, widget.shelves]);
  // What each measure is called, for captions: a calculated field's key in the data is an internal id.
  const measureLabels = useMemo(() => valueLabelsFor({ chartType: widget.chartType, shelves: widget.shelves }), [widget.chartType, widget.shelves]);
  // Columns holding 2+ dimension fields forms a drill-down hierarchy (treemap/matrix) —
  // outer->inner, e.g. [Country, Age]. drillPath tracks which values are already selected at
  // the shallower levels; there's a deeper level to drill into while it's shorter than that.
  const hierarchyDimCount = widget.shelves.columns.filter((f) => f.type === "dimension").length;
  const drillPath = widget.drillPath ?? [];
  const hasDeeperLevel = hierarchyDimCount > 1 && drillPath.length < hierarchyDimCount - 1;

  return (
    <Rnd
      bounds="parent"
      scale={zoom}
      size={{ width: widget.width, height: widget.height }}
      position={{ x: widget.x, y: widget.y }}
      onDragStop={(e, d) => onDragStop(widget.id, { x: d.x, y: d.y })}
      onResizeStop={(e, dir, ref, delta, position) => {
        onResizeStop(widget.id, {
          width: ref.offsetWidth,
          height: ref.offsetHeight,
        });
        onDragStop(widget.id, { x: position.x, y: position.y });
      }}
      dragHandleClassName={handleClass}
      className={`group ${selected ? "ring-2 ring-primary" : ""}`}
      style={{ zIndex: selected ? 10 : 1 }}
    >
      {/* Keep controls within the canvas so its clipped top row remains clickable. */}
      <div
        className="absolute top-1 right-1 z-20 flex items-center gap-1
                opacity-0 group-hover:opacity-100 transition-opacity duration-150"
      >
        {/* Drag pill */}
        <div
          className={`${handleClass} flex items-center gap-1 px-2 py-0.5
                bg-studio-panel border border-studio-border rounded-full
                shadow-lg cursor-grab active:cursor-grabbing select-none`}
        >
          <GripVertical className="h-3 w-3 text-muted-foreground" />
          <span className="text-[9px] text-muted-foreground leading-none">
            {CHART_REGISTRY.find((c) => c.key === widget.chartType)?.label ??
              widget.chartType}
          </span>
        </div>

        {/* Edit/select button */}
        <button
          aria-label="Edit chart"
          className="flex items-center justify-center w-5 h-5 rounded-full
               bg-studio-panel border border-studio-border shadow-lg
               text-muted-foreground hover:text-primary
               hover:bg-primary/10 transition-colors"
          onClick={(e) => {
            e.stopPropagation();
            onSelect(widget.id);
          }}
        >
          <Pencil className="h-3 w-3" />
        </button>

        {widget.chartType === "matrix" && onChartFromPivot && (
          <button
            aria-label="Chart this pivot table"
            title="Make a chart of this pivot's fields"
            className="flex items-center justify-center w-5 h-5 rounded-full
               bg-studio-panel border border-studio-border shadow-lg
               text-muted-foreground hover:text-primary
               hover:bg-primary/10 transition-colors"
            onClick={(e) => {
              e.stopPropagation();
              onChartFromPivot(widget.id);
            }}
          >
            <BarChart3 className="h-3 w-3" />
          </button>
        )}
        {onPinTile && !widget.pinnedFrom && !["container", "textbox", "image", "shape", "webpage", "spacer", "button", "navigator", "qa", "writeback", "download"].includes(widget.chartType) && (
          <button
            aria-label="Pin to the shared dashboard"
            title="Pin this visual to the shared dashboard"
            className="flex items-center justify-center w-5 h-5 rounded-full bg-studio-panel border border-studio-border shadow-lg text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
            onClick={(e) => { e.stopPropagation(); onPinTile(widget.id); }}
          >
            <Pin className="h-3 w-3" />
          </button>
        )}
        {widget.pinnedFrom && onOpenSource && (
          <button
            aria-label="Go to the source page"
            title="Open the page this tile comes from"
            className="flex items-center justify-center w-5 h-5 rounded-full bg-studio-panel border border-studio-border shadow-lg text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
            onClick={(e) => { e.stopPropagation(); onOpenSource(widget.pinnedFrom!.pageId); }}
          >
            <CornerUpLeft className="h-3 w-3" />
          </button>
        )}
        {widget.pinnedFrom && onUnpinTile && (
          <button
            aria-label="Stop following the source"
            title="Keep this tile as it is now and stop following its source"
            className="flex items-center justify-center w-5 h-5 rounded-full bg-studio-panel border border-studio-border shadow-lg text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
            onClick={(e) => { e.stopPropagation(); onUnpinTile(widget.id); }}
          >
            <PinOff className="h-3 w-3" />
          </button>
        )}
        {widget.pivotSource && onUnlinkPivot && (
          <button
            aria-label="Stop following the pivot table"
            title="This chart follows its pivot table's fields; click to keep the fields it has now"
            className="flex items-center justify-center w-5 h-5 rounded-full
               bg-studio-panel border border-studio-border shadow-lg
               text-muted-foreground hover:text-primary
               hover:bg-primary/10 transition-colors"
            onClick={(e) => {
              e.stopPropagation();
              onUnlinkPivot(widget.id);
            }}
          >
            <Link2Off className="h-3 w-3" />
          </button>
        )}

        {/* Delete button */}
        <button
          aria-label="Delete chart"
          className="flex items-center justify-center w-5 h-5 rounded-full
               bg-studio-panel border border-studio-border shadow-lg
               text-muted-foreground hover:text-destructive
               hover:bg-destructive/10 transition-colors"
          onClick={(e) => {
            e.stopPropagation();
            onRemove(widget.id);
          }}
        >
          <X className="h-3 w-3" />
        </button>
      </div>
      {/* Chart — title bar (only when set) + chart area */}
      <div
        className="relative w-full h-full bg-studio-panel rounded-lg border border-studio-border overflow-hidden flex flex-col"
        role={widget.altText ? "group" : undefined}
        aria-label={widget.altText || undefined}
        data-reading-order={widget.readingOrder}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(widget.id, e.shiftKey);
        }}
      >
        {widget.customBackground?.url && (
          <div
            className="absolute inset-0 bg-cover bg-center pointer-events-none"
            style={{
              backgroundImage: `url(${widget.customBackground.url})`,
              opacity: widget.customBackground.opacity / 100,
            }}
          />
        )}
        {readingView && (widget.personalizeTypes?.length ?? 0) > 0 && (
          <select
            aria-label="Chart type"
            className="absolute right-1 top-1 z-10 h-6 rounded border border-studio-border bg-studio-bg px-1 text-[10px]"
            value={widget.chartType}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => onPersonalize?.(widget.id, e.target.value)}
          >
            {[widget.personalizedFrom ?? widget.chartType, ...(widget.personalizeTypes ?? [])].filter((t, i, all) => all.indexOf(t) === i).map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        )}
        {widget.marks.title && (
          <div className="shrink-0 px-2.5 py-1 text-[11px] font-semibold text-foreground/90 border-b border-studio-border truncate">
            {applyParameterTemplate(quotedText?.title ?? widget.marks.title, parameters ?? [])}
          </div>
        )}
        {drillPath.length > 0 && (
          <div className="shrink-0 flex items-center gap-1 px-2.5 py-1 text-[10px] border-b border-studio-border bg-primary/5 overflow-x-auto">
            <button
              className="text-primary hover:underline shrink-0"
              onClick={(e) => {
                e.stopPropagation();
                onDrillUp?.(widget.id, 0);
              }}
            >
              All
            </button>
            {drillPath.map((value, i) => (
              <span key={i} className="flex items-center gap-1 shrink-0">
                <span className="text-muted-foreground">/</span>
                <button
                  className={`hover:underline ${i === drillPath.length - 1 ? "text-foreground font-semibold" : "text-primary"}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDrillUp?.(widget.id, i + 1);
                  }}
                >
                  {value}
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="flex-1 min-h-0">
          {widget.chartType === "qa" ? (
            qaHost ? <QaBox host={qaHost(widget.datasetId ?? null)} /> : <div className="p-2 text-[11px] text-muted-foreground/60">Ask the data a question in words.</div>
          ) : widget.chartType === "writeback" ? (
            (() => {
              const host = writebackHost?.(widget);
              return host ? <WritebackTable host={host} keyColumns={widget.marks.writebackKeys ?? []} /> : <div className="p-2 text-[11px] text-muted-foreground/60">Load a dataset and choose its key and editable columns in the Marks panel.</div>;
            })()
          ) : widget.chartType === "scorecard" ? (
            (() => {
              const host = scorecardHost?.(widget);
              return host ? <ScorecardTable host={host} /> : <div className="p-2 text-[11px] text-muted-foreground/60">Open a project to keep goals.</div>;
            })()
          ) : widget.chartType === "navigator" ? (
            <div className="flex h-full flex-wrap content-center items-center gap-1.5 overflow-auto p-2" data-object="navigator">
              {(bookmarks ?? []).filter((b) => !widget.marks.navigatorGroup || b.group === widget.marks.navigatorGroup).map((b) => (
                <Button key={b.id} size="sm" variant="outline" className="gap-1" onClick={(e) => { e.stopPropagation(); onApplyBookmark?.(b); }}>
                  <BookmarkIcon className="h-3 w-3" /> {b.name}
                </Button>
              ))}
              {(bookmarks ?? []).length === 0 && <span className="text-[11px] text-muted-foreground/60">Capture bookmarks to list them here.</span>}
            </div>
          ) : isObjectType(widget.chartType) ? (
            <ObjectWidget widget={widget} text={objectText} onDownload={onDownload} />
          ) : widget.chartType === "slicer" ? (
            <SlicerWidget
              widget={widget}
              records={rawRecords}
              availableRecords={slicerAvailable}
              onSelectionChange={(values) => onSlicerSelectionChange?.(widget.id, values)}
              onPatch={(patch) => onSlicerPatch?.(widget.id, patch)}
            />
          ) : widget.chartType === "button" && widget.marks.buttonAction === "workflow" ? (
            <WorkflowButton widget={widget} status={workflowStatus} onRun={onRunWorkflow} />
          ) : widget.chartType === "button" ? (
            <div className="h-full flex items-center justify-center p-2">
              {(() => {
                const bookmark = bookmarks?.find((b) => b.id === widget.marks.buttonBookmarkId);
                const toggle = widget.marks.buttonAction === "toggle";
                const flips = widget.marks.buttonToggleParameterId;
                return (
                  <Button
                    size="sm"
                    className="gap-1.5"
                    disabled={toggle ? !flips : !bookmark}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (toggle) {
                        if (flips) onToggleParameter?.(flips);
                      } else if (bookmark) onApplyBookmark?.(bookmark);
                    }}
                  >
                    <BookmarkIcon className="h-3.5 w-3.5" />
                    {widget.marks.title || (toggle ? "Show / hide" : bookmark?.name) || "Pick a bookmark →"}
                  </Button>
                );
              })()}
            </div>
          ) : (
            <ChartArea
              data={chartData}
              measureKeys={measureKeys}
              chartType={widget.chartType}
              marks={widget.marks}
              hasConfig={hasConfig}
              notice={notice}
              matrix={matrix}
              totals={totals}
              emptyHint={emptyHint}
              measureLabels={measureLabels}
              rawRecords={rawRecords}
              customPalette={widget.customPalette}
              width={widget.width}
              height={widget.height}
              isAggregating={isAggregating}   // pass new prop
              groupByField={groupByField}
              widgetId={widget.id}
              colorField={colorField}
              sizeField={sizeField}
              shapeField={shapeField}
              detailField={detailField}
              tooltipFields={tooltipFields}
              parameters={parameters}
              drillDownEnabled={drillsOnClick(widget)}
              levelFields={widget.shelves.columns.filter((f) => f.type === "dimension").slice(Math.min(drillPath.length, Math.max(hierarchyDimCount - 1, 0))).map((f) => f.id)}
              playAxisField={playAxisField}
              defaultValueFormat={defaultValueFormat}
              valueOrder={valueOrder}
              actionTrigger={actionTrigger}
              tooltipWidgetId={widget.tooltipWidgetId}
              reportRender={reportRender}
              highlight={highlight}
              quotedText={quotedText}
            />
          )}
        </div>
        {widget.research && <details className="shrink-0 border-t border-studio-border px-2 py-1 text-[10px]"><summary className="cursor-pointer">Run {widget.research.runId.slice(-8)} · {researchDataSampled ? 'sampled display' : 'complete source'}{researchFiltersActive ? ' · filtered display' : ''}{widget.research.overrides?.some(key => key === 'datasetId' || key === 'shelves') ? ' · edited binding' : ''}</summary><p className="break-all">Source spec: {widget.research.specHash} · data: {widget.research.dataHash}. Filters and formatting affect this display; stored run measurements retain their original values.</p><button className="text-primary underline" onClick={event => { event.stopPropagation(); const blob = new Blob([JSON.stringify({ schemaVersion: 1, provenance: widget.research, widget, displayed: chartData, source: rawRecords, filtersActive: !!researchFiltersActive, sampled: !!researchDataSampled }, null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob), anchor = document.createElement('a'); anchor.href = url; anchor.download = widget.id + '-source.json'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }}>Export data and chart settings</button></details>}
      </div>
    </Rnd>
  );
});
