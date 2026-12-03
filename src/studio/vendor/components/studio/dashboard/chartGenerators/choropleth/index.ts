import type { ChartGenerator } from "../types";
import { buildChoroplethCode } from "./render";

export const choropleth: ChartGenerator = (data, _raw, cfg) => buildChoroplethCode(data, cfg);
