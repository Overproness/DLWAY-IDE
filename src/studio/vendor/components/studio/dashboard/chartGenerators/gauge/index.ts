import type { ChartGenerator } from "../types";
import { buildGaugeCode } from "./render";

export const gauge: ChartGenerator = (data, _raw, cfg) => buildGaugeCode(data, cfg);
