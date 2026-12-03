import type { ChartGenerator } from "../types";
import { buildGanttCode } from "./render";

export const gantt: ChartGenerator = (data, rawRecords, cfg) => buildGanttCode(data, rawRecords ?? [], cfg);
