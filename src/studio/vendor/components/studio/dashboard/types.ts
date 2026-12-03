// dashboard/types.ts
import type { ChartTypeMeta } from "@/components/studio/chart-registry"; // adjust path
import type { ReferenceLineSpec } from "./chartGenerators/shared/referenceLines";
import type { ErrorBarSpec } from "./chartGenerators/shared/errorBars";
import type { SparklineKind } from "./chartGenerators/shared/sparkline";
import type { AnnotationSpec } from "./chartGenerators/shared/annotations";
import type { TrendLineModel, ForecastModel } from "./chartGenerators/shared/trend";
import type { GeoScope } from "./chartGenerators/shared/geo";
import type { DisplayUnit, NumberFormatKind } from "./chartGenerators/shared/format";
import type { ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";
import type { ConditionalFormatConfig } from "./chartGenerators/shared/conditionalFormat";
import type { WorkflowBinding } from "@/lib/pipelines/dataApp";
import { DEFAULT_CANVAS } from "./canvasView";
import { describeParameterValue } from "./parameters";

export type ChartType = ChartTypeMeta["key"]; // union of all registry keys

export type DateGrain = "year" | "quarter" | "month" | "week" | "day" | "hour" | "weekday" | "month-of-year" | "quarter-of-year";

export interface ItemGroup {
  name: string;
  members: (string | number)[];
}

/** How a field's values are grouped in a visual (components/studio/dashboard/fieldGrouping.ts): by a date part, into number bins, and/or by hand. By hand comes last, so a few months can be grouped into a season. */
export interface FieldGrouping {
  grain?: DateGrain;
  /** Numbers: the width of a bin, counted from binStart (0 when not given). */
  binSize?: number;
  binStart?: number;
  groups?: ItemGroup[];
  /** What the items that are in no group are called together; they keep their own names when it is not set. */
  rest?: string;
}

/** "none" is Power BI's "Don't summarize": the field's own values are drawn, one per row of the data, instead of one number per bar. */
export type AggFn = "sum" | "avg" | "count" | "distinct" | "min" | "max" | "median" | "product" | "countNumbers" | "stdev" | "stdevp" | "var" | "varp" | "countYes" | "percentYes" | "countNo" | "none";

export interface Field {
  name: string;
  type: "dimension" | "measure";
  id: string;
  /** True when this field is backed by a CalculatedField rather than a raw dataset column. */
  calc?: boolean;
  /** A formula measure (a formula over whole columns, such as a rate): worked out on the rows of each bar, slice or card, so it is never
   *  aggregated again and has no Sum / Average to pick. */
  formulaMeasure?: boolean;
  /** Aggregation function for measures (default "sum" when unset — preserves prior behavior). */
  agg?: AggFn;
  /** Set on the second and later copies of a column on one value well (an average and a median of the same field), to tell the copies apart on the
   *  shelf. The first copy has none and keeps the column's own id. Nothing but the shelf reads it: the data reads `id`. */
  uid?: string;
  /** Set on a true/false field: the words the data uses for true and false (Yes, No), for "Count of Yes" and the order No, Yes on an axis or legend. */
  booleanWords?: [string, string];
  /** How this field's numbers are written (a percentage, a currency). The first value field of a chart decides the chart's number format, after a format
   *  set on the chart itself and before the measure's own or the column's (lib/formula/datasetMeasures.ts `defaultFormatFor`). */
  format?: ColumnFormatSpec;
  /** When set, this field's actual column (id/name) is resolved at data-read time from a
   *  list-kind DashboardParameter's current value instead of being fixed — e.g. a "Measure"
   *  parameter listing Sales/Profit/Quantity lets the user swap which one drives this shelf
   *  slot without re-dragging fields. See resolveWidgetShelvesForParams in Dashboard.tsx. */
  paramId?: string;
  /** A dimension whose values are grouped in this visual: dates by a part, numbers into bins, items by hand into named groups. */
  grouping?: FieldGrouping;
  /** A dimension's calculated items: more members worked out from the others by a formula, as in a pivot (calculatedItems.ts). */
  calculatedItems?: { id: string; name: string; formula: string }[];
}

// ── Calculated fields (Tableau-style formula fields) ──────────────────────────
export interface CalculatedField {
  id: string;
  name: string;
  expression: string;
  /** User-facing/-overridable result type; auto-inferred by calculatedFields.ts on save. */
  resultType: "measure" | "dimension";
  /** Calculated fields are scoped to the dataset they were authored against. */
  datasetId: string;
}

export function createCalculatedFieldId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `calc-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// ── Parameters (Tableau/Power BI-style user-controlled values) ────────────────
// Minimal version: a named number-range or list value with a live control,
// usable in chart titles/axis titles via a "{paramName}" template token
// (see ChartArea.tsx). Not yet bound to shelf fields, filter values, or bin
// sizes — see DASHBOARD plan Phase 7 for the fuller design.
export interface DashboardParameter {
  id: string;
  name: string;
  /** number: a slider (whole numbers when `integer`). list: one pick. text: a piece of text. boolean: 1 or 0. date and datetime: milliseconds since 1970 (UTC), like a date column. set: the members in `members`. */
  kind: "number" | "list" | "text" | "boolean" | "date" | "datetime" | "set";
  numberRange?: { min: number; max: number; step: number };
  /** number: only whole numbers. */
  integer?: boolean;
  listValues?: string[];
  /** list: take the values from a field of a dataset instead of typing them; they are refreshed when the data changes. */
  listFromField?: { datasetId: string; field: string };
  /** The value comes from a calculation over a dataset (MAX([order_date]), AVERAGE([sales])) rather than a number typed in; "Reset to default" works it out again. */
  defaultExpression?: { datasetId: string; expression: string };
  /** set: the members, in the order they were added. */
  members?: string[];
  currentValue: number | string;
  /** A parameter action: clicking a mark in this visual sets the parameter to the mark's value (the category it stands for). */
  setByMarkIn?: string;
  /** list: the number format that goes with each item, for a list that swaps the measure of a visual (Sales as currency, Margin as a percentage): a visual drawn from the item takes its format. */
  itemFormats?: Record<string, ColumnFormatSpec>;
}

export function createParameterId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `param-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Replaces every "{paramName}" occurrence in a string with that parameter's
 *  current value — used for dynamic chart titles/axis titles. */
export function applyParameterTemplate(text: string | undefined, parameters: DashboardParameter[]): string | undefined {
  if (!text || !text.includes("{")) return text;
  return parameters.reduce((acc, p) => acc.split(`{${p.name}}`).join(describeParameterValue(p)), text);
}

export interface ShelfState {
  columns: Field[];
  rows: Field[];
  /** Legend/Color shelf — a single dimension field that breaks each category
   *  into its own series (a true second-dimension legend, à la Tableau's
   *  Color shelf), instead of the implicit "one series per measure" legend. */
  color: Field[];
  /** Size shelf — a single measure driving bubble/point size (scatter, packed-bubble). */
  size: Field[];
  /** Shape shelf — a single dimension driving point marker shape (scatter). */
  shape: Field[];
  /** Detail shelf — dimensions that add row granularity / real point labels
   *  without any visual encoding (Tableau's Detail well). */
  detail: Field[];
  /** Tooltip shelf — extra fields appended to the tooltip only. */
  tooltip: Field[];
  /** Play Axis shelf (scatter only) — a dimension whose distinct sorted values become
   *  animation frames (Gapminder-style "Play" button + scrubber), e.g. Year. Kept separate
   *  from Detail/Color since a proper animated scatter needs point identity (Detail), a color
   *  group (Color), AND a time dimension (this) all at once. */
  playAxis: Field[];
}

export function createShelfState(): ShelfState {
  return { columns: [], rows: [], color: [], size: [], shape: [], detail: [], tooltip: [], playAxis: [] };
}

export type ShelfRole = keyof ShelfState;
/** Shelves that hold at most one field — a new drop replaces whatever was there. */
export const SINGLE_FIELD_SHELVES = new Set<ShelfRole>(["color", "size", "shape", "playAxis"]);

// "asc"/"desc" sort by the measure's value (Tableau's "sort by field"); the
// "axis-*" variants sort by the category/dimension itself — numerically when
// every value parses as a number (e.g. a Year column), lexicographically
// otherwise — matching Tableau/PowerBI's separate "sort axis" control.
export type SortOrder = "none" | "asc" | "desc" | "axis-asc" | "axis-desc" | "custom";

export type ColorVisionMode = "normal" | "deuteranomaly" | "protanomaly" | "tritanomaly" | "grayscale";

export interface MarksConfig {
  /** Preserve numeric spacing, gaps and the entire class vocabulary. */
  scientific?: { numericX: boolean; sharedDomain?: [number, number]; normalization?: string; classLabels?: Record<string, string>; xDomain?: [number, number]; step?: 'before'; logX?: boolean; logY?: boolean };
  barSize: number;
  opacity: number;
  showLabels: boolean;
  /** bar/column only: also append the 2nd shelved measure's formatted value to the label
   *  (e.g. "$1.2K (18%)") when 2+ measures are on Rows. */
  showSecondaryLabel?: boolean;
  showTooltip: boolean;
  /** Chart title rendered on the tile itself (header bar + inside the chart). */
  title?: string;
  /** Base font size (px) for labels/ticks/title; chart-type specific scaling is
   *  applied on top of this. */
  fontSize?: number;
  xAxisTitle?: string;
  yAxisTitle?: string;
  showLegend?: boolean;
  /** Comparison/composition families: order categories by value. For
   *  matrix/highlight-table/heatmap this orders the ROW axis (Columns
   *  shelf); the COLUMN axis (Color shelf's pivot) is ordered separately
   *  by columnSortOrder below — the two axes are independent, like
   *  Tableau/PowerBI's separate row/column sort on a crosstab. */
  sortOrder?: SortOrder;
  /** Explicit category order, used when sortOrder === "custom". */
  customSortValues?: string[];
  /** matrix/highlight-table/heatmap only: orders the COLUMN axis (the
   *  Color-shelf pivot), independent of sortOrder's row ordering. */
  columnSortOrder?: SortOrder;
  /** Explicit column order, used when columnSortOrder === "custom". */
  customColumnSortValues?: string[];
  /** Line / dual-line / combo / stacked-area: curve smoothing (0-1). */
  smoothing?: number;
  /** Histogram: number of bins. */
  bins?: number;
  /** Histogram: drive bin count from a number-range parameter's current value instead of the
   *  fixed `bins` field — resolved in ChartArea.tsx before the generator sees it. */
  binsParamId?: string;
  /** Donut: show the center total + caption. */
  showCenterTotal?: boolean;
  /** Matrix: whether to add a Total row and column. On unless set to false; off suits a table of ratios or scores, where a sum means nothing. */
  showTotals?: boolean;
  /** Matrix with a hierarchy: how its levels are laid out (compact, outline or tabular), whether the names above are repeated on each row, a blank row after each item, and where the subtotals go. */
  matrixLayout?: "compact" | "outline" | "tabular";
  repeatLabels?: boolean;
  blankRows?: boolean;
  subtotals?: "top" | "bottom" | "off";
  /** Matrix: its look (a style of matrixStyles.ts), and the bands between rows and columns. */
  matrixStyle?: string;
  bandedRows?: boolean;
  bandedColumns?: boolean;
  /** Named palette preset id (see chartGenerators/shared/palettes.ts), or "custom" to use customPalette. */
  paletteId?: string;
  /** Colours the person chose for particular categories (the bars of a column chart, the slices of a donut) or series (the lines of a line chart), by name: the
   *  category's value, or the series' key in the chart's data. A name without one takes the palette's colour. */
  categoryColors?: Record<string, string>;
  /** Column, bar and funnel: a different palette colour for each bar, instead of one colour for all of them. */
  varyColors?: boolean;
  titleColor?: string;
  /** Applies to axis tick labels + axis titles. */
  axisLabelColor?: string;
  /** Accessibility preview: simulates a color-vision deficiency (or grayscale)
   *  by transforming the resolved palette before it's injected into the D3 code. */
  colorVisionMode?: ColorVisionMode;
  /** Choropleth/symbol-map: which bundled basemap topology to render — default "world". */
  geoScope?: GeoScope;
  /** Azure Map: which layer to render on the interactive tile basemap — default "bubble". */
  azureMapLayer?: "bubble" | "heatmap";
  /** Azure Map: what is drawn under the points. "outline" (the default) is a country outline map served by this site; "street" loads
   *  street map tiles from CARTO, which tells CARTO which area is being looked at. */
  mapTiles?: "outline" | "street";
  /** Overrides the auto-computed value-axis domain (Power BI's fixed axis min/max). */
  yAxisMin?: number;
  yAxisMax?: number;
  /** Overrides the default K/M/B compact formatter. */
  displayUnit?: DisplayUnit;
  numberFormat?: NumberFormatKind;
  /** How every number in this visual is written: labels, axes, tooltips and totals. The same description the data grids use, so a percentage or
   *  currency set here reads like one set on a column. Supersedes displayUnit and numberFormat, which older visuals still carry. */
  valueFormat?: ColumnFormatSpec;
  /** Constant/average/min/max reference lines + shaded bands. */
  referenceMarks?: ReferenceLineSpec[];
  /** Point annotations — a marker + callout label pinned to one category's value. */
  annotations?: AnnotationSpec[];
  /** Adds a bottom-pinned zoom/scroll slider once the chart is wider than its tile. */
  zoomEnabled?: boolean;
  /** Trend line overlay for the first measure (line chart). */
  trendLine?: boolean;
  /** Trend line regression model — default "linear". */
  trendLineModel?: TrendLineModel;
  /** Trend line: carry the fitted curve this many periods forward / backward, hold its intercept, and write its equation and R² on the chart. */
  trendLineForward?: number;
  trendLineBackward?: number;
  trendLineIntercept?: number;
  trendLineEquation?: boolean;
  trendLineR2?: boolean;
  /** Draw a trend line for every series of a line chart, not only the first. */
  trendPerSeries?: boolean;
  /** Rolling-window mean overlay for the first measure; 0/undefined = off. */
  movingAverageWindow?: number;
  /** Forecast projection past the last point, ± confidence band; 0/undefined = off. */
  forecastPeriods?: number;
  /** Forecast model — default "linear". */
  forecastModel?: ForecastModel;
  /** Forecast confidence-band width, as a multiple of the residual stdev (1 = ~68%, ~2 = ~95%). */
  forecastConfidence?: number;
  /** Cell background rule for table/matrix/highlight-table. */
  conditionalFormat?: ConditionalFormatConfig;
  /** Maps: which mark layers are drawn on one map — symbols at places, flows between places, a density of points. */
  mapLayers?: ("symbols" | "density" | "flows")[];
  /** Shape map: the polygons to fill, as GeoJSON text, and which property of a shape holds the name that data rows are matched to. */
  customGeoJson?: string;
  shapeNameKey?: string;
  /** Maps: a picture laid under the map, with the longitude and latitude of its corners [west, south, east, north]. */
  mapBackground?: { url: string; bounds: [number, number, number, number]; opacity?: number };
  /** Table/matrix: a mini chart at the end of each row, over the row's values. */
  sparklines?: SparklineKind;
  /** Container: how it lays its visuals out, the room between them and round them. */
  containerDirection?: "horizontal" | "vertical";
  containerGap?: number;
  containerPadding?: number;
  /** Text box: the words (they can quote a parameter {name} or a number from the data {=SUM([sales])}), and how they look. */
  text?: string;
  textAlign?: "left" | "center" | "right";
  textColor?: string;
  textSize?: number;
  textBold?: boolean;
  /** Image: a data: URL or an https address, how it fills its box, and the words that describe it. */
  imageUrl?: string;
  imageFit?: "contain" | "cover" | "fill";
  imageAlt?: string;
  /** Shape: what it is and how it is drawn. */
  shapeKind?: "rectangle" | "ellipse" | "line" | "arrow";
  shapeFill?: string;
  shapeStroke?: string;
  shapeStrokeWidth?: number;
  /** Web page: an https address shown in a frame that cannot reach the dashboard. */
  webUrl?: string;
  /** Download button: its label, and the visual whose data it saves as a CSV file. */
  downloadLabel?: string;
  downloadTarget?: string;
  /** What the button saves: the numbers the visual draws (summarized, the default) or the rows of the table behind it (underlying), and as a CSV file, an Excel workbook or, for a matrix, a crosstab. */
  downloadKind?: "summarized" | "underlying";
  downloadFormat?: "csv" | "xlsx" | "crosstab";
  /** Bookmark navigator: the group of bookmarks it lists as buttons (all of them when not set). */
  navigatorGroup?: string;
  /** Write-back table: the key columns, the columns a viewer can change, whether a row can be added, and who may save (names or roles; nobody listed means anyone). */
  writebackKeys?: string[];
  writebackColumns?: string[];
  writebackNewRows?: boolean;
  writebackEditors?: string[];
  /** Button: go to a bookmark (the default), or flip a true/false parameter, which shows or hides what depends on it. */
  buttonAction?: "bookmark" | "toggle" | "workflow";
  buttonToggleParameterId?: string;
  /** A button that runs a workflow: the published pipeline, which control gives each of its parameters, the files the viewer picks, and when it runs (lib/pipelines/dataApp.ts). */
  buttonWorkflow?: WorkflowBinding;
  /** Draw a category the data has elsewhere (a month with no sales once a region is picked) as zero instead of leaving it off the axis. */
  showEmptyCategories?: boolean;
  /** Error bars (or a band) on column, bar and line charts. */
  errorBars?: ErrorBarSpec;
  /** Line: a point with no value is drawn as zero (the default), leaves a gap in the line, or is joined over. */
  missingValues?: "zero" | "gap" | "connect";
  /** Line: place points by their date on a continuous time axis. */
  xAxisMode?: "categorical" | "continuous";
  /** A name made of levels ("East › Technology") is drawn as a grouped axis. */
  axisLabelMode?: "flat" | "grouped";
  /** The badge that counts the empty values behind a chart; on unless false. */
  showNullBadge?: boolean;
  /** An outline round every mark. */
  markBorder?: { color?: string; width: number };
  /** A soft glow round every mark. */
  markHalo?: { color?: string; radius: number };
  /** Table and matrix: rules of cell formatting like a spreadsheet's rule manager (equals, contains, dates, duplicates, top/bottom, data bars, icons, formulas), read from the top. */
  cellRules?: import("./cellRules").CellRule[];
  /** Decomposition tree: the visual chooses the field to split by at each level (the one that explains most), instead of taking them in the order they are on the shelf. */
  aiSplit?: boolean;
  /** Line: the points that stand out and the months with no data are marked, with the reason. */
  showAnomalies?: boolean;
  /** Hide data labels once the visual is small; on unless false. */
  autoHideLabels?: boolean;
  /** The marks fade in one after another when the chart is drawn. */
  animate?: boolean;
  /** Slicer layout — checkbox list (default) or a tile/button grid. */
  slicerStyle?: "list" | "tile" | "dropdown" | "timeline" | "relative" | "hierarchy";
  /** Slicer: one value at a time (picking another replaces it), as a radio list rather than checkboxes. */
  slicerSingle?: boolean;
  /** Slicer: a box that selects or clears every value offered. */
  slicerSelectAll?: boolean;
  /** Slicer: the search box takes a pattern with * and ?. */
  slicerWildcard?: boolean;
  /** Slicer: offer only these values, in this order. */
  slicerCustomList?: string[];
  /** Slicer: show the values the other filters leave out, greyed (selected, possible, alternative, excluded) instead of hiding them. */
  slicerStates?: boolean;
  /** Slicers with the same group name and field keep the same selection, on every page. */
  slicerSyncGroup?: string;
  /** Slicer: list only the values that remain once every other filter on the page is applied (cascading slicers; Tableau's "only relevant values"), not every value of the table. */
  slicerRelevantOnly?: boolean;
  /** Templated URL opened on mark click, e.g. "https://example.com/{field}". */
  urlAction?: string;
  /** Bookmark id this Button widget applies when clicked. */
  buttonBookmarkId?: string;
  /** Scatter: color points by k-means cluster (over x/y) instead of a Color field; 0/undefined = off. */
  clusterK?: number;
  /** Scatter: when clusterK is active, also mark each cluster's centroid with a distinct symbol. */
  showClusterCentroids?: boolean;
  /** Scatter: auto-label + ring points where the Y (or X, if no Y) value falls
   *  outside mean ± N·stdev. 0/undefined = off. */
  outlierStdev?: number;
  /** Histogram: overlay a fitted Gaussian (normal) PDF curve, scaled so its area matches the
   *  histogram's total count — the standard "does this look normally distributed" EDA check. */
  showGaussianOverlay?: boolean;
  /** Histogram: draw a kernel density estimate (KDE) curve over the bars. */
  showKde?: boolean;
  /** Histogram: multiplier on the KDE's automatic bandwidth (1 = Silverman's rule). */
  kdeBandwidth?: number;
}

export interface DashboardWidget {
  research?: { sessionId: string; runId: string; figureId: string; specHash: string; figureSpecHash?: string; dataHash: string; generatedAt: number; baseline?: Omit<DashboardWidget, 'research'>; overrides?: string[] };
  id: string;
  datasetId: string | null;
  chartType: ChartType;
  shelves: ShelfState;
  marks: MarksConfig;
  customPalette?: string[];   // user-defined colors
  /** What the visual shows, in words, for a screen reader (and for an image, which has nothing else to be read). */
  altText?: string;
  /** Where a screen reader reads this visual among the page's: lower first; visuals without one follow, top to bottom and left to right. */
  readingOrder?: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Only used when chartType === "slicer" — the field's currently selected values. */
  sliceSelection?: (string | number)[];
  /** A timeline slicer: the first and last day (as day numbers since 1970) picked on its time bar. */
  sliceRange?: [number, number];
  /** A relative-date slicer: the window it keeps ("last 30 days", "year to date"), counted from today. */
  sliceRelative?: RelativeDate;
  /** Slicers (by widget id) that do not filter this visual, as Power BI's "Edit interactions" turns one off for a chart: a train against validation chart ignores a slicer that picks one part. */
  slicerExclusions?: string[];
  /** Background image behind the chart (tile chrome, not the chart's own SVG). */
  customBackground?: { url: string; opacity: number };
  /** What a mark picked in each other visual (by its id) does to this one; filter unless it says otherwise. */
  interactions?: Record<string, InteractionMode>;
  /** Visuals with the same group id are picked and moved together. */
  groupId?: string;
  /** The container (a widget of type "container") this visual sits in: the container lays it out. */
  containerId?: string;
  /** Not drawn on the page (it is still in the selection pane, where it can be shown again). */
  hidden?: boolean;
  /** Drawn only while a condition holds: a parameter has a value, or a number worked out from the data passes a comparison. */
  visibleWhen?: VisibilityCondition;
  /** Shown in the phone layout of the page. */
  onPhone?: boolean;
  /** Set on the copy of a visual drawn for a viewer who switched its chart type: the type the author gave it. */
  personalizedFrom?: string;
  /** A visual a viewer can switch to another chart type of this list in reading view (the fields stay). */
  personalizeTypes?: string[];
  /** Another visual drawn in a small window when a mark of this one is pointed at, filtered to that mark. */
  tooltipWidgetId?: string;
  /** Matrix: the rows opened to show the level under them (the first of Columns' fields opened to the second); "all" opens every one. */
  expandedRows?: string[] | "all";
  /** Treemap/matrix with a hierarchy: a click on a mark opens the level under it (drill, the default) or picks it like any other mark. */
  drillMode?: "drill" | "pick";
  /** A chart made from a pivot table (matrix): the id of that matrix. The chart reads the pivot's fields — rows are its categories, columns its series, values its heights — so it follows the pivot as fields are added, moved or removed. */
  pivotSource?: string;
  /** A tile pinned to the shared page: the page and visual it shows, as that page shows it. */
  pinnedFrom?: { pageId: string; widgetId: string };
  /** The conditions the source is drawn with on its own page, worked out when the tile is read from its source. */
  pinnedConditions?: FilterCondition[];
  /** The source of the tile has been removed. */
  pinnedMissing?: boolean;
  /** Drill-down state (treemap/matrix/bar/column): when Columns holds 2+ dimension fields
   *  (outer->inner hierarchy), this is the chain of category values already drilled into —
   *  e.g. ["USA"] while hierarchy is [Country, Age] groups by Age within USA only. Distinct
   *  from drill-through (DrillthroughContext below), which navigates to a whole other page. */
  drillPath?: string[];
}

// ── Filters (Power BI-style Filters well: field + condition + scope) ─────────
export type FilterOp = "date_range" | "in" | "not_in" | "contains" | "starts_with" | "ends_with" | "wildcard" | "is_blank" | "not_blank" | "gt" | "gte" | "lt" | "lte" | "between" | "relative_date" | "compare_field" | "top_n";
/** visual: one visual. visuals: the visuals picked in widgetIds. page: every visual of the page. all_pages: every visual of every page. dataset: every visual, on every page, that reads the dataset in datasetId. */
export type FilterScope = "visual" | "visuals" | "page" | "all_pages" | "dataset";

/** "The last 3 months", "this year", "year to date", "the next 2 weeks": a window of whole days counted from today, for a date field. */
export interface RelativeDate {
  unit: "day" | "week" | "month" | "quarter" | "year";
  /** How many units. Ignored by "this" and "to_date". */
  amount: number;
  /** last: the units before the current one. this: the current unit. next: the units after it. to_date: from the start of the current unit up to today. */
  mode: "last" | "this" | "next" | "to_date";
}

export interface FilterCondition {
  id: string;
  field: string;
  fieldType: "dimension" | "measure";
  op: FilterOp;
  values?: (string | number)[]; // in / not_in / contains
  numValue?: number; // gt / gte / lt / lte
  topN?: number; // top_n
  topNMeasure?: string; // measure to rank by, for top_n
  /** top_n: keep the lowest N (a bottom N) instead of the highest. */
  topNDirection?: "top" | "bottom";
  /** A number parameter that gives N: the viewer changes the parameter and the visual shows that many (top_n only; `topN` is used when the parameter is gone). */
  topNParamId?: string;
  /** top_n: rank on the rows the context filters leave, before the other filters narrow them (Tableau's order of operations), so a top-3 stays the top 3 of all the data when a region is then picked. */
  topNFirst?: boolean;
  /** top_n: the rows left out of the top N are added up into one more row of this name, so the total is kept ("Others"). */
  topNOther?: string;
  /** top_n: what happens to rows that tie on the value at the cut-off. "data" (the default) keeps the order of the data, so the first of the tied rows make it; "name" puts tied rows in name order
   *  first; "all" keeps every row that ties with the last one that fits, so there can be more than N (as DAX's TOPN does). */
  topNTies?: "data" | "name" | "all";
  /** A context filter: it runs before a Top N that ranks first. */
  context?: boolean;
  /** between and date_range: the lower bound is numValue and the upper this (for a date range, as day numbers). */
  numValue2?: number;
  /** relative_date */
  relative?: RelativeDate;
  /** compare_field: the other field this one is compared with, and how (default: equal). */
  otherField?: string;
  compareOp?: "eq" | "neq" | "gt" | "gte" | "lt" | "lte";
  /** The field's values are grouped before the test: a mark picked in a visual that groups the field (a year, a group made by hand) filters the others to the rows of that group. */
  grouping?: FieldGrouping;
  scope: FilterScope;
  /** Set when scope === "visual" — which widget this filter is scoped to. */
  widgetId?: string;
  /** Set when scope === "visuals" — the widgets it applies to. */
  widgetIds?: string[];
  /** Set when scope === "dataset" — the dataset it applies to, wherever it is used. */
  datasetId?: string;
  /** Viewers cannot change or remove a locked filter in reading view, and do not see a hidden one in the list (it still applies). */
  locked?: boolean;
  hidden?: boolean;
}

/** A single active cross-filter selection on a page, produced by clicking a
 *  mark in one visual — filters every other visual on the page (Power BI's
 *  cross-filtering). Clicking the same mark again clears it. */
export interface CrossFilterState {
  field: string;
  value: string | number;
  sourceWidgetId: string;
  /** More marks picked with Ctrl (or Cmd) held: the filter is every value, this one first. */
  values?: (string | number)[];
  /** The selection was cleared and the page is told to show nothing then ("exclude all values"). */
  empty?: boolean;
}

/** What a mark picked in one visual does to another: filter it, highlight the marks that match in it (the rest dim), or nothing. */
export type InteractionMode = "filter" | "highlight" | "none";
/** What triggers it: a click, pointing at a mark, or a command in the mark's menu. */
export type ActionTrigger = "click" | "hover" | "menu";
/** What clearing the selection does: show everything again, leave the filter as it was, or show nothing. */
export type ClearBehavior = "show-all" | "keep" | "exclude";

export interface DashboardFilters {
  segments: Record<string, boolean>;
  regions: Record<string, boolean>;
  dateRange: [number, number];
}

/** When a visual is drawn: while a parameter has a value, or while a number worked out from the data (a formula over a dataset) compares the way it says. */
export interface VisibilityCondition {
  kind: "parameter" | "measure";
  parameterId?: string;
  expression?: string;
  datasetId?: string | null;
  op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains" | "empty" | "not_empty";
  value?: string | number;
}

export interface DashboardPage {
  id: string;
  name: string;
  widgets: DashboardWidget[];
  filters: DashboardFilters;
  /** Page + visual scoped filter conditions (all-pages filters live at the DashboardView level). */
  filterConditions: FilterCondition[];
  /** Left out of a PDF of the dashboard (and said so), though it is still in the dashboard. */
  hidden?: boolean;
  /** The shared dashboard: tiles pinned from the other pages. There is one. */
  shared?: boolean;
  crossFilter: CrossFilterState | null;
  /** If non-empty, this page is a drill-through target for any of these
   *  fields — other pages' marks offer "Drill through to <page.name>" when
   *  the clicked field matches one of them. */
  drillthroughFields?: string[];
  /** What a picked mark does to the other visuals of the page by default (a visual can say otherwise for each source in its own interactions). */
  interactionMode?: InteractionMode;
  actionTrigger?: ActionTrigger;
  clearBehavior?: ClearBehavior;
  /** Query reduction: hold the changes made to filters, slicers and parameters until the viewer presses Apply. */
  applyMode?: "instant" | "manual";
  /** A drill-through that arrives here brings the filters and selection of the page it came from. */
  drillthroughKeepFilters?: boolean;
  /** How the page is sized: the size it was given (fixed, the default), the window (auto), or the window held between a smallest and a largest size (range). */
  pageSize?: { mode: "fixed" | "auto" | "range"; min?: { width: number; height: number }; max?: { width: number; height: number } };
  /** Visuals snap to a grid of this many pixels when moved or resized; none when not set. */
  snapGrid?: number;
  /** The visuals shown in the phone layout, and the width it is drawn at, are set on each visual (onPhone). */
  /** Size of the page in pixels. Pages saved before this existed have none, see canvasSizeFor(). */
  canvas?: { width: number; height: number };
}

export interface DrillthroughContext {
  field: string;
  value: string | number;
  returnPageId: string;
  /** The filters the drill-through added to the target page, so going back takes exactly those off. */
  addedConditionIds?: string[];
}

export interface DashboardBookmark {
  id: string;
  name: string;
  pageId: string;
  filterConditions: FilterCondition[];
  crossFilter: CrossFilterState | null;
  sliceSelections: Record<string, (string | number)[]>;
  selectedWidgetId: string | null;
  /** The visuals that were hidden when it was taken (and so are hidden again when it is applied: a chart and a table that take turns), and the parameter values (a set by its members). */
  hiddenIds?: string[];
  parameterValues?: Record<string, number | string | string[]>;
  /** The name of the group it is listed under, and whether it is the viewer's own (kept in their browser, not in the dashboard). */
  group?: string;
  personal?: boolean;
  /** Story-point caption — set when this bookmark is used as a step in a DashboardStory.
   *  Optional so a bookmark can keep serving its original standalone purpose either way. */
  caption?: string;
}

// ── Stories (Tableau-style sequential narrative) ──────────────────────────────
// A story is literally "an ordered list of existing bookmarks" rather than a parallel
// snapshot system — each step replays a bookmark (via the existing applyBookmark()) and shows
// its caption, exactly like Tableau's story points are dashboard/sheet snapshots + text.
export interface DashboardStory {
  id: string;
  name: string;
  pointBookmarkIds: string[];
}

export function createStoryId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `story-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export const DEFAULT_MARKS: MarksConfig = {
  barSize: 40,
  opacity: 90,
  showLabels: false,
  showTooltip: true,
  title: "",
  fontSize: 11,
  xAxisTitle: "",
  yAxisTitle: "",
  showLegend: true,
  sortOrder: "none",
  smoothing: 0.5,
  bins: 12,
  showCenterTotal: true,
  paletteId: "default",
  titleColor: "",
  axisLabelColor: "",
};

export const DEFAULT_FILTERS: DashboardFilters = {
  segments: {},
  regions: {},
  dateRange: [0, 100],
};

export function createDashboardPage(name: string): DashboardPage {
  return {
    id:
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `page-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    name,
    widgets: [],
    filters: { ...DEFAULT_FILTERS },
    filterConditions: [],
    crossFilter: null,
    drillthroughFields: [],
    canvas: { ...DEFAULT_CANVAS },
  };
}

export function createFilterId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `filter-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
