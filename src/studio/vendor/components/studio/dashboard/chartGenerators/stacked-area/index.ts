import type { ChartGenerator } from "../types";
import { buildStackedAreaCode } from "./render";

export const stackedArea: ChartGenerator = (data, _raw, cfg) => buildStackedAreaCode(data, cfg);
