import type { ChartGenerator } from "../types";
import { buildTableCode } from "./render";

export const table: ChartGenerator = (data, _raw, cfg) => buildTableCode(data, cfg);
