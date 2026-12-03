import type { ChartGenerator } from "../types";
import { buildKpiCode } from "./render";

export const kpi: ChartGenerator = (data, _raw, cfg) => buildKpiCode(data, cfg);
