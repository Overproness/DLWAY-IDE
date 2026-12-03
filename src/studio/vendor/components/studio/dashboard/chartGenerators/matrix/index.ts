import type { ChartGenerator } from "../types";
import { buildMatrixCode } from "./render";

export const matrix: ChartGenerator = (data, _raw, cfg) => buildMatrixCode(data, cfg);
