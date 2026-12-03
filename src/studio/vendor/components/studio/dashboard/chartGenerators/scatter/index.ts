import type { ChartGenerator } from "../types";
import { buildScatterCode } from "./render";

export const scatter: ChartGenerator = (data, _raw, cfg) => buildScatterCode(data, cfg);
