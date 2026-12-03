import type { ChartGenerator } from "./types";

// ── refactored charts (folder-per-chart, same pattern as line/) ─────────────
import { line } from "./line";
import { column } from "./column";
import { bar } from "./bar";
import { clusteredColumn } from "./clustered-column";
import { clusteredBar } from "./clustered-bar";
import { dualLine } from "./dual-line";
import { combo } from "./combo";
import { bullet } from "./bullet";

import { donut } from "./donut";
import { stackedColumn } from "./stacked-column";
import { stackedColumn100 } from "./stacked-column-100";
import { stackedBar100 } from "./stacked-bar-100";
import { stackedArea } from "./stacked-area";
import { treemap } from "./treemap";
import { funnel } from "./funnel";
import { waterfall } from "./waterfall";

import { scatter } from "./scatter";
import { histogram } from "./histogram";
import { boxplot } from "./boxplot";
import { violin } from "./violin";
import { packedBubble } from "./packed-bubble";

import { heatmap } from "./heatmap";
import { decompositionTree } from "./decomposition-tree";

import { gantt } from "./gantt";
import { ribbon } from "./ribbon";

import { card } from "./card";
import { kpi } from "./kpi";
import { gauge } from "./gauge";
import { multiRowCard } from "./multi-row-card";

import { table } from "./table";
import { matrix } from "./matrix";
import { highlightTable } from "./highlight-table";

import { symbolMap } from "./symbol-map";
import { azureMaps } from "./azure-maps";

import { smartNarrative } from "./smart-narrative";
import { wordCloud } from "./word-cloud";
import { networkDiagram } from "./network-diagram";
import { choropleth } from "./choropleth";
import { extraGenerators } from "./extra";
import { withOverlays } from "./overlays";

// ── charts with no feasible client-side implementation yet ───────────────────
// (true geographic renders need bundled boundary/topology data; see _stubs.ts)
import * as stubs from "./_stubs";

// A count plot is plain bars of row counts; split by a second field it becomes side-by-side bars.
const countPlot: ChartGenerator = (data, raw, cfg) => (cfg.measureKeys.length > 1 ? clusteredColumn(data, raw, cfg) : column(data, raw, cfg));

const generatorMap: Record<string, ChartGenerator> = {
  "line": line,
  "column": column,
  "bar": bar,
  "clustered-column": clusteredColumn,
  "clustered-bar": clusteredBar,
  "dual-line": dualLine,
  "combo": combo,
  "bullet": bullet,

  "donut": donut,
  "stacked-column": stackedColumn,
  "stacked-column-100": stackedColumn100,
  "stacked-bar-100": stackedBar100,
  "stacked-area": stackedArea,
  "treemap": treemap,
  "funnel": funnel,
  "waterfall": waterfall,
  "ribbon": ribbon,

  "scatter": scatter,
  "scatter-plot": scatter,
  "histogram": histogram,
  "count-plot": countPlot,
  "boxplot": boxplot,
  "violin": violin,
  "packed-bubble": packedBubble,
  "circle-view": stubs.circleView,
  "side-by-side-circle": stubs.sideBySideCircle,

  "heatmap": heatmap,
  "decomposition-tree": decompositionTree,

  "gantt": gantt,

  "card": card,
  "kpi": kpi,
  "gauge": gauge,
  "multi-row-card": multiRowCard,

  "table": table,
  "matrix": matrix,
  "highlight-table": highlightTable,

  "symbol-map": symbolMap,
  "choropleth": choropleth,
  "density-map": stubs.densityMap,
  "polygon-map": stubs.polygonMap,

  "shape-map": stubs.shapeMap,
  "azure-maps": azureMaps,
  "key-influencers": stubs.keyInfluencers,
  "qa-visual": stubs.qaVisual,
  "smart-narrative": smartNarrative,
  "word-cloud": wordCloud,
  "network-diagram": networkDiagram,

  ...extraGenerators,
};

const wrapped = new Map<string, ChartGenerator>();

export function getGenerator(key: string): ChartGenerator | undefined {
  const base = generatorMap[key];
  if (!base) return undefined;
  let generator = wrapped.get(key);
  if (!generator) wrapped.set(key, (generator = withOverlays(key, base)));
  return generator;
}
