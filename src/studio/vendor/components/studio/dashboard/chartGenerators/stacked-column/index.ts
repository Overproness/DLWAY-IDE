import type { ChartGenerator } from "../types";
import { buildStackedColumnCode } from "./render";

export const stackedColumn: ChartGenerator = (data, _raw, cfg) => buildStackedColumnCode(data, cfg, false);
