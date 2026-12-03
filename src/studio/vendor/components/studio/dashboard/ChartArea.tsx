// dashboard/ChartArea.tsx
import { useMemo } from "react";
import { runtimeAssetUrl } from "@/lib/ai/runtime-assets";
import { BarChart3 } from "lucide-react";
import { getGenerator } from "./chartGenerators";
import type { VisualChartConfig, ChartDataRow } from "./chartGenerators/types";
import type { ChartType, MarksConfig } from "./types";
import type { ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";
import { resolveChartColors } from "./dataColors";
import { applyValueFormat, legacyValueFormat, resolveValueFormat } from "./chartGenerators/shared/valueFormat";
import { withParameterValues } from "./chartGenerators/shared/referenceLines";
import { detectSeriesAnomalies } from "@/lib/assist/insights";
import { applyParameterTemplate, type DashboardParameter } from "./types";
import { Loader2 } from "lucide-react"; // add this import
import { useTheme } from "@/hooks/use-theme";

interface ChartAreaProps {
  data: Record<string, unknown>[];
  measureKeys: string[];
  chartType: ChartType;
  marks: MarksConfig;
  hasConfig: boolean;
  /** Why nothing is drawn, shown in place of the generic "drop fields" prompt. */
  notice?: string;
  /** What each measure is called, by the key it has in the data (a calculated field's key is an internal id). */
  measureLabels?: Record<string, string>;
  /** Set when the data is a correlation matrix; `note` says which fields were left out. */
  matrix?: { kind: "correlation"; note?: string };
  /** A matrix's Total row, worked out over all the rows of each column. */
  totals?: VisualChartConfig["totals"];
  /** What this chart type still needs, shown when nothing can be drawn yet. */
  emptyHint?: string;
  rawRecords?: Record<string, unknown>[];
  customPalette?: string[];
  width: number;
  height: number;
  isAggregating?: boolean;
  groupByField?: string | null;
  widgetId?: string;
  colorField?: string | null;
  sizeField?: string | null;
  shapeField?: string | null;
  detailField?: string | null;
  tooltipFields?: string[];
  parameters?: DashboardParameter[];
  /** Treemap/matrix drill-down — see VisualChartConfig.drillDownEnabled. */
  drillDownEnabled?: boolean;
  /** Matrix with a hierarchy: the field of each level from the one shown down. */
  levelFields?: string[];
  /** Scatter Play Axis field (see VisualChartConfig.playAxisKey). */
  playAxisField?: string | null;
  /** The number format to use when the chart itself sets none: the measure's own, else its column's on the dataset (lib/formula/datasetMeasures.ts). */
  defaultValueFormat?: ColumnFormatSpec | null;
  /** The order the dataset keeps for the values of the category field. A chart with no sort of its own draws them in it. */
  valueOrder?: string[];
  /** The titles with the numbers they quote filled in ({=SUM([sales])}): these are drawn in place of the typed ones. */
  quotedText?: { title?: string; xAxisTitle?: string; yAxisTitle?: string };
  /** What triggers a pick on this page. */
  actionTrigger?: "click" | "hover" | "menu";
  /** Marks picked in another visual that this one only highlights. */
  highlight?: { field: string; values: (string | number)[] };
  /** Another visual drawn in a small window when a mark is pointed at. */
  tooltipWidgetId?: string;
  /** The frame tells the page when the chart is drawn (a performance recording). */
  reportRender?: boolean;
}

// This document's CSP carries a per-request nonce (proxy.ts) that Next stamps onto its own
// inline scripts automatically; a srcDoc iframe inherits the same CSP (it has no HTTP response
// of its own to carry a header) but its content is a plain string we build ourselves, so we have
// to find and stamp the nonce by hand. app/layout.tsx exposes it via this <meta> tag.
function getCspNonce(): string {
  if (typeof document === "undefined") return "";
  return document.querySelector('meta[name="csp-nonce"]')?.getAttribute("content") ?? "";
}

// The chart frame's libraries, pinned to exact versions. This site serves its own copies of them (lib/net/ownCopies.ts) when it has them;
// otherwise these are the jsDelivr addresses. The frame is an opaque origin, so its addresses are absolute.
export const CHART_LIBRARIES = {
  d3: "https://cdn.jsdelivr.net/npm/d3@7.9.2/dist/d3.min.js",
  topojson: "https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/dist/topojson-client.min.js",
  leafletJs: "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js",
  leafletCss: "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css",
  leafletHeat: "https://cdn.jsdelivr.net/npm/leaflet.heat@0.2.0/dist/leaflet-heat.js",
} as const;

export function chartLibraryUrl(url: string): string {
  const address = runtimeAssetUrl(url);
  return address.startsWith("/") && typeof window !== "undefined" ? `${window.location.origin}${address}` : address;
}

function buildD3Iframe(code: string, isDark = true, needsLeaflet = false): string {
  const nonce = getCspNonce();
  const nonceAttr = nonce ? ` nonce="${nonce}"` : "";
  // Transparent — the tile's own bg-studio-panel shows through, so the chart
  // always matches the surrounding card instead of a hardcoded (and
  // mismatched) near-black fill.
  const textColor = isDark ? "#94a3b8" : "#64748b";
  const gridColor = isDark
    ? "rgba(148,163,184,0.12)"
    : "rgba(100,116,139,0.12)";

  // Chart-generator code (theme.ts's DARK_BG/PANEL_BG/BORDER/TEXT_*/GRID_DASH)
  // interpolates these var() names as literal strings at codegen time, so a
  // generator never needs to know the theme itself — resolving happens here,
  // once, at the point the actual light/dark theme is known.
  const themeVars = isDark
    ? `--dlway-chart-bg:#0f1117; --dlway-chart-panel:#1e293b; --dlway-chart-border:#334155; --dlway-chart-text-dim:#94a3b8; --dlway-chart-text-med:#cbd5e1; --dlway-chart-text-bright:#f1f5f9; --dlway-chart-grid-dash:rgba(148,163,184,0.15);`
    : `--dlway-chart-bg:#ffffff; --dlway-chart-panel:#f8fafc; --dlway-chart-border:#e2e8f0; --dlway-chart-text-dim:#64748b; --dlway-chart-text-med:#334155; --dlway-chart-text-bright:#0f172a; --dlway-chart-grid-dash:rgba(100,116,139,0.15);`;

  // Leaflet's own CSS (tile/control/marker layout) is required for the Azure Map chart type to
  // render correctly — only injected for that chart type so every other chart's iframe doesn't
  // pay for an unused stylesheet fetch. jsdelivr is already an allowed style-src host (proxy.ts),
  // so this needs no nonce (nonces gate script-src, not style-src here).
  const leafletCss = needsLeaflet
    ? `<link rel="stylesheet" href="${chartLibraryUrl(CHART_LIBRARIES.leafletCss)}">
  <style>#dlway-map .leaflet-tooltip{background:${isDark ? "#1e293b" : "#f8fafc"};color:${textColor};border:1px solid ${isDark ? "#334155" : "#e2e8f0"};font-size:11px;} #dlway-map .leaflet-tooltip-top:before{border-top-color:${isDark ? "#334155" : "#e2e8f0"};}</style>`
    : "";

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="${isDark ? "dark" : "light"}">
${leafletCss}
<style>
  /* Declared so the frame's colour scheme matches the page's (app/globals.css sets the page's from
     the theme). When the two differ the browser paints a frame transparent-by-CSS as an opaque
     white canvas, a white chart on a dark card. */
  :root { color-scheme:${isDark ? "dark" : "light"}; ${themeVars} }
  * { margin:0; padding:0; box-sizing:border-box; }
  html, body { width:100%; height:100%; background:transparent; overflow:hidden; }
  #scroll-container { width:100%; height:100%; overflow-x:auto; overflow-y:hidden; }
  #chart-inner { height:100%; }
  svg { display:block; height:100%; }
  text, .tick text { font-family:ui-sans-serif,system-ui,sans-serif; font-size:11px; fill:${textColor}; }
  .domain { stroke:${gridColor}; }
  .tick line { stroke:${gridColor}; }

  * { scrollbar-width:thin; scrollbar-color:rgba(148,163,184,0.35) transparent; }
  *::-webkit-scrollbar { width:6px; height:6px; }
  *::-webkit-scrollbar-track { background:transparent; }
  *::-webkit-scrollbar-thumb { background:rgba(148,163,184,0.25); border-radius:999px; }
  *::-webkit-scrollbar-thumb:hover { background:rgba(148,163,184,0.55); }
  *::-webkit-scrollbar-corner { background:transparent; }
</style>
</head>
<body>
<div id="scroll-container">
  <div id="chart-inner">
    <svg id="chart"></svg>
  </div>
</div>
<script src="${chartLibraryUrl(CHART_LIBRARIES.d3)}"${nonceAttr}></script>
<script src="${chartLibraryUrl(CHART_LIBRARIES.topojson)}"${nonceAttr}></script>
${needsLeaflet ? `<script src="${chartLibraryUrl(CHART_LIBRARIES.leafletJs)}"${nonceAttr}></script>
<script src="${chartLibraryUrl(CHART_LIBRARIES.leafletHeat)}"${nonceAttr}></script>` : ""}
<script${nonceAttr}>
(function() {
  function render() {
    const container = document.getElementById('scroll-container');
    const containerW = container.clientWidth;
    const containerH = container.clientHeight;
    const svg = document.getElementById('chart');
    d3.select(svg).selectAll('*').remove();
    d3.select('body').selectAll('.d3-tooltip').remove();

    let width = containerW;
    let height = containerH;

    try {
      ${code}
      const svgEl = document.getElementById('chart');
      const svgW = svgEl.getAttribute('width');
      if (svgW && parseInt(svgW) > containerW) {
        document.getElementById('chart-inner').style.width = svgW + 'px';
        document.getElementById('scroll-container').style.overflowX = 'auto';
      } else {
        document.getElementById('chart-inner').style.width = '100%';
      }
    } catch(e) {
      d3.select('body').append('div')
        .style('color','#f87171').style('padding','16px')
        .style('font-family','monospace').style('font-size','12px')
        .style('white-space','pre-wrap')
        .text('Error: ' + e.message + (e.stack ? '\\n' + e.stack : ''));
    }
  }

  render();

  if (window.ResizeObserver) {
    let timer;
    new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(render, 60);
    }).observe(document.getElementById('scroll-container'));
  }

  // Dashboard PNG export (Dashboard.tsx's exportCanvas): each chart lives in
  // a sandboxed, cross-origin iframe (deliberately, see the sandbox attr on
  // the <iframe> below) so html-to-image can never reach in and rasterize it
  // directly. Instead, on request, this iframe hands back its OWN content,
  // the <svg> for SVG-based charts, or (for the ~6 HTML-based ones: table,
  // matrix, highlight-table, card, kpi, multi-row-card) the #html-root div
  // wrapped in an SVG <foreignObject>, as a self-contained SVG data URL the
  // parent can draw onto a canvas at this iframe's on-page position. A
  // <style> clone of the theme vars/axis-text rules is embedded since the
  // serialized markup no longer has this document's <html><style> around it.
  var svgNS = 'http://www.w3.org/2000/svg';
  var themeStyle = ':root{${themeVars.replace(/'/g, "\\'")}} text,.tick text{font-family:ui-sans-serif,system-ui,sans-serif;font-size:11px;fill:${textColor}} .domain{stroke:${gridColor}} .tick line{stroke:${gridColor}}';
  window.addEventListener('message', function(e) {
    if (e.data !== 'dlway-capture') return;
    try {
      var htmlRoot = document.getElementById('html-root');
      var svgEl = document.getElementById('chart');
      var markup, w, h;
      if (htmlRoot && htmlRoot.style.display !== 'none' && htmlRoot.offsetParent !== null) {
        var hrect = htmlRoot.getBoundingClientRect();
        w = Math.max(1, Math.ceil(hrect.width));
        h = Math.max(1, Math.ceil(hrect.height));
        var hclone = htmlRoot.cloneNode(true);
        hclone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
        var wrap = document.createElementNS(svgNS, 'svg');
        wrap.setAttribute('xmlns', svgNS);
        wrap.setAttribute('width', String(w));
        wrap.setAttribute('height', String(h));
        var hstyle = document.createElementNS(svgNS, 'style');
        hstyle.textContent = themeStyle;
        wrap.appendChild(hstyle);
        var fo = document.createElementNS(svgNS, 'foreignObject');
        fo.setAttribute('width', '100%');
        fo.setAttribute('height', '100%');
        fo.appendChild(hclone);
        wrap.appendChild(fo);
        markup = new XMLSerializer().serializeToString(wrap);
      } else if (svgEl && svgEl.style.display !== 'none') {
        var srect = svgEl.getBoundingClientRect();
        w = Math.max(1, Math.ceil(srect.width) || parseInt(svgEl.getAttribute('width')) || 1);
        h = Math.max(1, Math.ceil(srect.height) || parseInt(svgEl.getAttribute('height')) || 1);
        var sclone = svgEl.cloneNode(true);
        sclone.setAttribute('xmlns', svgNS);
        sclone.setAttribute('width', String(w));
        sclone.setAttribute('height', String(h));
        var sstyle = document.createElementNS(svgNS, 'style');
        sstyle.textContent = themeStyle;
        sclone.insertBefore(sstyle, sclone.firstChild);
        markup = new XMLSerializer().serializeToString(sclone);
      } else {
        window.parent.postMessage({ source: 'dlway-chart', type: 'capture-result' }, '*');
        return;
      }
      var dataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(markup);
      window.parent.postMessage({ source: 'dlway-chart', type: 'capture-result', dataUrl: dataUrl, width: w, height: h }, '*');
    } catch (err) {
      window.parent.postMessage({ source: 'dlway-chart', type: 'capture-result' }, '*');
    }
  });
})();
</script>
</body>
</html>`.replace(/https:\/\/cdn\.jsdelivr\.net\/[^\s"'`<>]+/g, url => runtimeAssetUrl(url));
}
export function ChartArea({
  data,
  measureKeys,
  chartType,
  marks,
  hasConfig,
  notice,
  measureLabels,
  matrix,
  totals,
  emptyHint,
  rawRecords,
  customPalette,
  width,
  height,
  isAggregating,
  groupByField,
  widgetId,
  colorField,
  sizeField,
  shapeField,
  detailField,
  tooltipFields,
  parameters = [],
  drillDownEnabled = false,
  levelFields,
  playAxisField,
  defaultValueFormat,
  valueOrder,
  actionTrigger,
  highlight,
  tooltipWidgetId,
  reportRender,
  quotedText,
}: ChartAreaProps) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";

  const d3Code = useMemo(() => {
    if (!hasConfig || data.length === 0) return "";

    const generator = getGenerator(chartType);
    if (!generator) return `// Unsupported chart type: ${chartType}`;

    const { palette: resolvedPalette, categoryColors } = resolveChartColors({ chartType, measureKeys, marks, customPalette });

    const config: VisualChartConfig = {
      scientific: marks.scientific,
      measureKeys,
      groupByKey: "name",
      colorKey: colorField ?? null,
      sizeKey: sizeField ?? null,
      shapeKey: shapeField ?? null,
      detailKey: detailField ?? null,
      playAxisKey: playAxisField ?? null,
      tooltipKeys: tooltipFields ?? [],
      labelKey: "name",
      barSize: marks.barSize,
      opacity: marks.opacity,
      showLabels: marks.showLabels,
      showSecondaryLabel: marks.showSecondaryLabel,
      showTooltip: marks.showTooltip,
      isDark,
      palette: resolvedPalette,
      categoryColors,
      varyColors: marks.varyColors,
      rawGroupByField: groupByField ?? null,
      drillDownEnabled,
      levelFields,
      title: applyParameterTemplate(quotedText?.title ?? marks.title, parameters),
      fontSize: marks.fontSize,
      xAxisTitle: applyParameterTemplate(quotedText?.xAxisTitle ?? marks.xAxisTitle, parameters),
      yAxisTitle: applyParameterTemplate(quotedText?.yAxisTitle ?? marks.yAxisTitle, parameters),
      showLegend: marks.showLegend,
      // A sort chosen on the chart wins; with none, a field that has an order saved on the dataset is drawn in it.
      sortOrder: !marks.sortOrder || marks.sortOrder === "none" ? (valueOrder && valueOrder.length > 0 ? "custom" : marks.sortOrder) : marks.sortOrder,
      customSortValues: !marks.sortOrder || marks.sortOrder === "none" ? (valueOrder && valueOrder.length > 0 ? valueOrder : marks.customSortValues) : marks.customSortValues,
      columnSortOrder: marks.columnSortOrder,
      customColumnSortValues: marks.customColumnSortValues,
      smoothing: marks.smoothing,
      bins: marks.binsParamId
        ? Math.round(Number(parameters.find((p) => p.id === marks.binsParamId)?.currentValue ?? marks.bins ?? 12))
        : marks.bins,
      showCenterTotal: marks.showCenterTotal,
      widgetId,
      titleColor: marks.titleColor,
      axisLabelColor: marks.axisLabelColor,
      yAxisMin: marks.yAxisMin,
      yAxisMax: marks.yAxisMax,
      displayUnit: marks.displayUnit,
      numberFormat: marks.numberFormat,
      measureLabels,
      showTotals: marks.showTotals,
      matrixLayout: marks.matrixLayout,
      repeatLabels: marks.repeatLabels,
      blankRows: marks.blankRows,
      subtotals: marks.subtotals,
      matrixStyle: marks.matrixStyle,
      bandedRows: marks.bandedRows,
      bandedColumns: marks.bandedColumns,
      totals,
      correlationMatrix: matrix?.kind === "correlation",
      referenceMarks: withParameterValues(marks.referenceMarks, parameters),
      annotations: marks.annotations,
      zoomEnabled: marks.zoomEnabled,
      trendLine: marks.trendLine,
      trendLineModel: marks.trendLineModel,
      trendLineForward: marks.trendLineForward,
      trendLineBackward: marks.trendLineBackward,
      trendLineIntercept: marks.trendLineIntercept,
      trendLineEquation: marks.trendLineEquation,
      trendLineR2: marks.trendLineR2,
      trendPerSeries: marks.trendPerSeries,
      movingAverageWindow: marks.movingAverageWindow,
      forecastPeriods: marks.forecastPeriods,
      forecastModel: marks.forecastModel,
      forecastConfidence: marks.forecastConfidence,
      conditionalFormat: marks.conditionalFormat,
      sparklines: marks.sparklines,
      mapLayers: marks.mapLayers,
      customGeoJson: marks.customGeoJson,
      shapeNameKey: marks.shapeNameKey,
      mapBackground: marks.mapBackground,
      errorBars: marks.errorBars,
      missingValues: marks.missingValues,
      xAxisMode: marks.xAxisMode,
      axisLabelMode: marks.axisLabelMode,
      showNullBadge: marks.showNullBadge,
      markBorder: marks.markBorder,
      markHalo: marks.markHalo,
      autoHideLabels: marks.autoHideLabels,
      animate: marks.animate,
      actionTrigger,
      highlight,
      tooltipWidgetId,
      reportRender,
      cellRules: marks.cellRules,
      anomalies: marks.showAnomalies && chartType === "line" && measureKeys[0] ? detectSeriesAnomalies((data as ChartDataRow[]).map((r) => ({ name: String(r.name), value: Number.isFinite(Number(r[measureKeys[0]])) ? Number(r[measureKeys[0]]) : null }))) : undefined,
      urlAction: marks.urlAction,
      clusterK: marks.clusterK,
      showClusterCentroids: marks.showClusterCentroids,
      outlierStdev: marks.outlierStdev,
      showGaussianOverlay: marks.showGaussianOverlay,
      showKde: marks.showKde,
      kdeBandwidth: marks.kdeBandwidth,
      geoScope: marks.geoScope,
      azureMapLayer: marks.azureMapLayer,
      mapTiles: marks.mapTiles,
    };

    try {
      const code = generator(
        data as ChartDataRow[],
        rawRecords ?? (data as Record<string, unknown>[]),
        config,
      );
      // One number format for every visual: the chart's own setting, or the one older charts carried as separate Units and Currency choices.
      const valueFormat = marks.valueFormat ?? legacyValueFormat(marks.displayUnit, marks.numberFormat) ?? defaultValueFormat ?? undefined;
      return valueFormat
        ? applyValueFormat(code, resolveValueFormat(valueFormat, data, measureKeys), { displayUnit: marks.displayUnit, numberFormat: marks.numberFormat })
        : code;
    } catch (e) {
      // Mirrors the runtime error path below (a JS comment here would render
      // as a silent blank chart — the generator threw before producing any
      // code to run, so build real D3 code that shows the same visible error).
      const message = e instanceof Error ? e.message : String(e);
      return `d3.select('body').append('div')
        .style('color','#f87171').style('padding','16px')
        .style('font-family','monospace').style('font-size','12px')
        .style('white-space','pre-wrap')
        .text(${JSON.stringify("Error generating chart: " + message)});`;
    }
  }, [
    hasConfig,
    data,
    chartType,
    measureKeys,
    marks,
    rawRecords,
    customPalette,
    groupByField,
    widgetId,
    colorField,
    sizeField,
    shapeField,
    detailField,
    tooltipFields,
    parameters,
    drillDownEnabled,
    playAxisField,
    isDark,
    measureLabels,
    matrix,
    totals,
    defaultValueFormat,
    valueOrder,
    actionTrigger,
    highlight,
    tooltipWidgetId,
    reportRender,
    levelFields,
    quotedText,
  ]);

  // Note: width/height props still used as a cache-bust key so iframe rerenders when widget resizes
  const iframeSrc = d3Code ? buildD3Iframe(d3Code, isDark, chartType === "azure-maps") : "";
  const cacheKey = d3Code;

  if (isAggregating) {
    return (
    <div className="flex flex-col items-center justify-center h-full gap-2 text-xs text-primary">
      <Loader2 className="h-5 w-5 animate-spin" />
      <span>Aggregating…</span>
    </div>
    );
  }

  if (!hasConfig || data.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-muted-foreground gap-4">
        <BarChart3 className="h-16 w-16 opacity-20" />
        <div className="text-center">
          <p className="text-sm font-medium">
            {notice ? "This chart cannot be drawn" : "Drop fields to build a visualization"}
          </p>
          <p className="text-xs text-muted-foreground/60 mt-1 max-w-xs">
            {notice ?? emptyHint ?? "Drag dimensions to Columns and measures to Rows"}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative w-full h-full">
      {matrix?.note && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-background/80 px-2 py-0.5 text-[10px] text-muted-foreground" role="note">
          {matrix.note}
        </div>
      )}
      {d3Code ? (
        <iframe
          key={cacheKey}
          srcDoc={iframeSrc}
          className="w-full h-full border-0"
          sandbox="allow-scripts"
          title="D3 Visualization"
        />
      ) : (
        <div className="flex items-center justify-center h-full text-muted-foreground">
          <p className="text-sm">Generating chart…</p>
        </div>
      )}
    </div>
  );
}
