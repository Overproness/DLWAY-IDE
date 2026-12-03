import type { ChartGenerator } from "../types";
import { buildWaterfallCode } from "./render";

export const waterfall: ChartGenerator = (data, _raw, cfg) => buildWaterfallCode(data, cfg);
