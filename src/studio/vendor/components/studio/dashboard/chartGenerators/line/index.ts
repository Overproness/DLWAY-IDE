import type { ChartGenerator } from "../types";
import { buildLineCode } from "./render";

export const line: ChartGenerator = (data, _raw, cfg) => {
  return buildLineCode(data, cfg);
};