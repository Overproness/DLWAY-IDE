import type { ChartGenerator } from "../types";
import { buildClusteredColumnCode } from "./render";

export const clusteredColumn: ChartGenerator = (data, _raw, cfg) => buildClusteredColumnCode(data, cfg);
