import type { ChartGenerator } from "../types";
import { buildMultiRowCardCode } from "./render";

export const multiRowCard: ChartGenerator = (data, _raw, cfg) => buildMultiRowCardCode(data, cfg);
