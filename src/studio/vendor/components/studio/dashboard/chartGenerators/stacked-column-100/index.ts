import type { ChartGenerator } from "../types";
import { buildStackedColumnCode } from "../stacked-column/render";

export const stackedColumn100: ChartGenerator = (data, _raw, cfg) => buildStackedColumnCode(data, cfg, true);
