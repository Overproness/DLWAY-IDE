import type { ChartGenerator } from "../types";
import { buildTreemapCode } from "./render";

export const treemap: ChartGenerator = (data, _raw, cfg) => buildTreemapCode(data, cfg);
