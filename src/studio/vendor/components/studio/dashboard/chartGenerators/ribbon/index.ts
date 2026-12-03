import type { ChartGenerator } from "../types";
import { buildRibbonCode } from "./render";

export const ribbon: ChartGenerator = (data, _raw, cfg) => buildRibbonCode(data, cfg);
