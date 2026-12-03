import type { ChartGenerator } from "../types";
import { buildStackedBar100Code } from "./render";

export const stackedBar100: ChartGenerator = (data, _raw, cfg) => buildStackedBar100Code(data, cfg);
