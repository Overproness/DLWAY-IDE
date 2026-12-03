import type { ChartGenerator } from "../types";
import { buildDonutCode } from "./render";

export const donut: ChartGenerator = (data, _raw, cfg) => buildDonutCode(data, cfg);
