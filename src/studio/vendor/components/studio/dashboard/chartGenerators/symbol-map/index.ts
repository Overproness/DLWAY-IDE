import type { ChartGenerator } from "../types";
import { buildSymbolMapCode } from "./render";

export const symbolMap: ChartGenerator = (data, _raw, cfg) => buildSymbolMapCode(data, cfg);
