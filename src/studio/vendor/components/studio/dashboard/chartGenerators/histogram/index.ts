import type { ChartGenerator } from "../types";
import { buildHistogramCode } from "./render";

export const histogram: ChartGenerator = (_data, rawRecords, cfg) =>
  buildHistogramCode(rawRecords ?? [], cfg);
