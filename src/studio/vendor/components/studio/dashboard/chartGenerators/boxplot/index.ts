import type { ChartGenerator } from "../types";
import { buildBoxplotCode } from "./render";

export const boxplot: ChartGenerator = (data, rawRecords, cfg) =>
  buildBoxplotCode(data, rawRecords ?? [], cfg);
