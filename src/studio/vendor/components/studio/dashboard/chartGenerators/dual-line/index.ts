import type { ChartGenerator } from "../types";
import { buildDualLineCode } from "./render";

export const dualLine: ChartGenerator = (data, _raw, cfg) => buildDualLineCode(data, cfg);
