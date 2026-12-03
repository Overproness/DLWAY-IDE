import type { ChartGenerator } from "../types";
import { buildColumnCode } from "./render";

export const column: ChartGenerator = (data, _raw, cfg) => buildColumnCode(data, cfg);
