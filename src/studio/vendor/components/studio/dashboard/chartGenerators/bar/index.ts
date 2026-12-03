import type { ChartGenerator } from "../types";
import { buildBarCode } from "./render";

export const bar: ChartGenerator = (data, _raw, cfg) => buildBarCode(data, cfg);
