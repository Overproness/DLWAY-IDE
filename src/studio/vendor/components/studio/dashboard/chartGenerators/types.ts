// dashboard/chartGenerators/types.ts
// Shared types for all D3 chart generators in visual mode.
import type { ReferenceLineSpec } from "./shared/referenceLines";
import type { AnnotationSpec } from "./shared/annotations";
import type { TrendLineModel, ForecastModel } from "./shared/trend";
import type { GeoScope } from "./shared/geo";
import type { DisplayUnit, NumberFormatKind } from "./shared/format";
import type { ConditionalFormatConfig } from "./shared/conditionalFormat";
import type { SparklineKind } from "./shared/sparkline";
import type { ErrorBarSpec } from "./shared/errorBars";

export interface VisualChartConfig {
  scientific?: import('../types').MarksConfig['scientific'];
  measureKeys: string[];       // selected measure field names
  groupByKey: string | null;   // primary dimension (x-axis / category)
  colorKey?: string | null;    // optional secondary dimension (or measure, for diverging) for color
  sizeKey?: string | null;     // optional measure for bubble size
  shapeKey?: string | null;    // optional dimension for marker shape (scatter)
  detailKey?: string | null;   // optional dimension for real point names/granularity without encoding
  playAxisKey?: string | null; // scatter: animate over this dimension's distinct sorted values
  tooltipKeys?: string[];      // optional extra fields appended to the tooltip only
  labelKey?: string | null;    // optional label dimension
  barSize?: number;
  opacity?: number;            // 0–100
  showLabels?: boolean;
  /** bar/column only: append the 2nd measure key's formatted value to the label. */
  showSecondaryLabel?: boolean;
  showTooltip?: boolean;
  isDark?: boolean;
  palette?: string[];
  /** Raw column name backing the Columns-shelf dimension (aggregated to `name` in `data`). Lets
   *  generators that need per-row detail (boxplot, gantt, packed-bubble) filter `rawRecords`
   *  by category without knowing the dataset's schema ahead of time. */
  rawGroupByField?: string | null;

  /** Chart title, rendered inside the chart itself (in addition to the tile's header bar). */
  title?: string;
  /** Base font size (px) for labels/ticks/title. */
  fontSize?: number;
  xAxisTitle?: string;
  yAxisTitle?: string;
  /** Whether to render the series legend (default true when there are multiple series). */
  showLegend?: boolean;
  sortOrder?: "none" | "asc" | "desc" | "axis-asc" | "axis-desc" | "custom";
  /** Explicit category order, used when sortOrder === "custom". */
  customSortValues?: string[];
  /** matrix/highlight-table/heatmap only: orders the COLUMN axis (the
   *  Color-shelf pivot), independent of sortOrder's row ordering. */
  columnSortOrder?: "none" | "asc" | "desc" | "axis-asc" | "axis-desc" | "custom";
  /** Explicit column order, used when columnSortOrder === "custom". */
  customColumnSortValues?: string[];
  /** Line / dual-line / combo / stacked-area: curve smoothing (0-1). */
  smoothing?: number;
  /** Histogram: number of bins. */
  bins?: number;
  /** Donut: show the center total + caption. */
  showCenterTotal?: boolean;
  /** This widget's id — lets click handlers post cross-filter/drill-through
   *  messages up to Dashboard.tsx without knowing anything about page state. */
  widgetId?: string;
  /** Overrides the default bright title color when set. */
  titleColor?: string;
  /** Overrides the default dim axis tick/title color when set. */
  axisLabelColor?: string;
  /** Overrides the auto-computed value-axis domain. */
  yAxisMin?: number;
  yAxisMax?: number;
  /** Overrides the default K/M/B compact formatter. */
  displayUnit?: DisplayUnit;
  numberFormat?: NumberFormatKind;
  /** Colours the person chose for particular categories (the bars of a column chart, the slices of a donut), by category name. A category without one takes the palette's. */
  categoryColors?: Record<string, string>;
  /** Column, bar and funnel: a different palette colour for each bar instead of one for all of them. */
  varyColors?: boolean;
  /** Matrix: add a Total row and column (default true). */
  showTotals?: boolean;
  /** Matrix with a hierarchy: one column for all the levels (compact, the default), a column for each level with the item above its rows (outline), or with each item's subtotal under its rows (tabular). */
  matrixLayout?: "compact" | "outline" | "tabular";
  /** Outline and tabular: the names of the items above are written on every row, not only the first. */
  repeatLabels?: boolean;
  /** An empty row after each item of the top level. */
  blankRows?: boolean;
  /** Where the row that adds up an open item goes: above its rows (the default), under them (the tabular layout's default), or nowhere (the item is a heading). */
  subtotals?: "top" | "bottom" | "off";
  /** The look of the matrix: one of the styles of matrixStyles.ts. */
  matrixStyle?: string;
  /** Every other row (the default) and every other column are tinted. */
  bandedRows?: boolean;
  bandedColumns?: boolean;
  /** Matrix: the Total row as worked out over every row of each column (null: nothing sensible to show), and whether the values can also be added across a row (a
   *  sum or a count can; an average or a median cannot). Without it the totals are sums of what is shown. */
  totals?: { values: Record<string, number | null>; additive: boolean };
  /** What each measure is called, by the key it has in the data, for captions. */
  measureLabels?: Record<string, string>;
  /** The data is a correlation matrix (r between each pair of fields), not a value per category. */
  correlationMatrix?: boolean;
  /** Constant/average/min/max reference lines + shaded bands. */
  referenceMarks?: ReferenceLineSpec[];
  /** Point annotations — a marker + callout label pinned to one category's value. */
  annotations?: AnnotationSpec[];
  /** Adds a bottom-pinned zoom/scroll slider once the chart is wider than its tile. */
  zoomEnabled?: boolean;
  /** Trend line overlay for the first measure (line chart). */
  trendLine?: boolean;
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
  forecastModel?: ForecastModel;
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
  /** Error bars (or a band) on column, bar and line charts. */
  errorBars?: ErrorBarSpec;
  /** Line: what to do with a point that has no value — draw it as zero (the default), break the line there, or join the points either side. */
  missingValues?: "zero" | "gap" | "connect";
  /** Line: place points by their date on a continuous time axis rather than evenly, one per category. */
  xAxisMode?: "categorical" | "continuous";
  /** Cartesian: names made of levels ("East › Technology") are drawn as a grouped axis, the outer level once under its inner ones. */
  axisLabelMode?: "flat" | "grouped";
  /** The badge that counts empty values behind the chart; on unless set to false. */
  showNullBadge?: boolean;
  /** An outline round every mark. */
  markBorder?: { color?: string; width: number };
  /** A soft glow round every mark. */
  markHalo?: { color?: string; radius: number };
  /** Hide data labels once the visual is small; on unless set to false. */
  autoHideLabels?: boolean;
  /** The marks fade in one after another when the chart is drawn. */
  animate?: boolean;
  /** What triggers a pick on this page: a click (the default), pointing at a mark, or a command in its menu. */
  actionTrigger?: "click" | "hover" | "menu";
  /** Another visual is drawn in a small window when a mark is pointed at: the chart tells the page which mark (a "mark-hover" message). */
  tooltipWidgetId?: string;
  /** Table and matrix: the rules of cell formatting, read from the top (dashboard/cellRules.ts). */
  cellRules?: import("../cellRules").CellRule[];
  /** Line: points marked as standing out, with the reason, and the periods that have no data. */
  anomalies?: { name: string; kind: "spike" | "dip" | "missing"; text: string }[];
  /** The frame tells the page when the chart is drawn, and how long after it started that took (a performance recording is on). */
  reportRender?: boolean;
  /** The marks of another visual are picked and this one is told to highlight them: the marks that match stay as they are and the rest dim. */
  highlight?: { field: string; values: (string | number)[] };
  /** Templated URL opened on mark click instead of cross-filtering, e.g. "https://example.com/{field}". */
  urlAction?: string;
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
  /** Choropleth/symbol-map basemap — which bundled topology to render regions/outlines from. */
  geoScope?: GeoScope;
  /** Azure Map: "bubble" (sized/colored markers) or "heatmap" (weighted density) layer. */
  azureMapLayer?: "bubble" | "heatmap";
  /** Azure Map: an outline map from this site (the default) or street tiles from CARTO. */
  mapTiles?: "outline" | "street";
  /** Treemap/matrix: Columns holds 2+ dimension fields (a hierarchy) and there's a level below
   *  the one currently shown — a click should drill down (emit "drilldown") instead of
   *  cross-filtering. Computed in CanvasWidget.tsx, which has the widget's shelves + drillPath. */
  drillDownEnabled?: boolean;
  /** Matrix with a hierarchy: the field of each level from the one shown down, so a row opened under another picks by its own field. */
  levelFields?: string[];
}

export interface ChartDataRow {
  name: string;
  [key: string]: string | number;
}

export type ChartGenerator = (
  data: ChartDataRow[],
  rawRecords: Record<string, unknown>[],
  config: VisualChartConfig
) => string;

export type ChartType = string;
