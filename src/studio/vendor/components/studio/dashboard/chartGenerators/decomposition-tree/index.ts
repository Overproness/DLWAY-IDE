import type { ChartGenerator } from "../types";
import { buildDecompositionTreeCode } from "./render";

export const decompositionTree: ChartGenerator = (data, _raw, cfg) => buildDecompositionTreeCode(data, cfg);
