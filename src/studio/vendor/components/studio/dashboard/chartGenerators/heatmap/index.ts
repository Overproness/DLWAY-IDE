import type { ChartGenerator } from "../types";
import { buildHeatmapCode } from "./render";

export const heatmap: ChartGenerator = (data, _raw, cfg) => buildHeatmapCode(data, cfg);
