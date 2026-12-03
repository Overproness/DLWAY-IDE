// The chart types of the Extra family — radar, lollipop, dumbbell, stock charts, slope, bump, butterfly, marimekko, calendar, sunburst, Sankey, chord, scatter
// matrix, parallel coordinates, contour and surface — as generators for the dashboard's chart map.
import type { ChartGenerator } from "../types";
import { buildRadarCode } from "./radar";
import { buildLollipopCode, buildDumbbellCode, buildStockCode } from "./cartesian";
import { buildSlopeCode, buildBumpCode, buildButterflyCode } from "./ranking";
import { buildMarimekkoCode, buildCalendarCode, buildSunburstCode } from "./composition";
import { buildSankeyCode, buildChordCode } from "./flow";
import { buildScatterMatrixCode, buildParallelCode } from "./multivariate";
import { buildContourCode, buildSurfaceCode } from "./surface";
import { buildLayeredMapCode, buildShapeMapCode } from "./maps";

export const extraGenerators: Record<string, ChartGenerator> = {
  "radar": (data, _raw, cfg) => buildRadarCode(data, cfg),
  "lollipop": (data, _raw, cfg) => buildLollipopCode(data, cfg),
  "dumbbell": (data, _raw, cfg) => buildDumbbellCode(data, cfg),
  "candlestick": (data, _raw, cfg) => buildStockCode(data, cfg, "candles"),
  "ohlc": (data, _raw, cfg) => buildStockCode(data, cfg, "ohlc"),
  "slope": (data, _raw, cfg) => buildSlopeCode(data, cfg),
  "bump": (data, _raw, cfg) => buildBumpCode(data, cfg),
  "butterfly": (data, _raw, cfg) => buildButterflyCode(data, cfg),
  "marimekko": (data, _raw, cfg) => buildMarimekkoCode(data, cfg),
  "calendar-heatmap": (data, _raw, cfg) => buildCalendarCode(data, cfg),
  "sunburst": (data, _raw, cfg) => buildSunburstCode(data, cfg),
  "sankey": (data, _raw, cfg) => buildSankeyCode(data, cfg),
  "chord": (data, _raw, cfg) => buildChordCode(data, cfg),
  "scatter-matrix": (data, _raw, cfg) => buildScatterMatrixCode(data, cfg),
  "parallel-coordinates": (data, _raw, cfg) => buildParallelCode(data, cfg),
  "contour": (data, _raw, cfg) => buildContourCode(data, cfg),
  "surface": (data, _raw, cfg) => buildSurfaceCode(data, cfg),
  // one map engine, three starting points: points, density of points, routes between places (every layer can be switched on or off in the Marks panel)
  "layered-map": (data, _raw, cfg) => buildLayeredMapCode(data, cfg, ["symbols"]),
  "density-map": (data, _raw, cfg) => buildLayeredMapCode(data, cfg, ["density"]),
  "flow-map": (data, _raw, cfg) => buildLayeredMapCode(data, cfg, ["flows", "symbols"]),
  "shape-map": (data, _raw, cfg) => buildShapeMapCode(data, cfg),
};
