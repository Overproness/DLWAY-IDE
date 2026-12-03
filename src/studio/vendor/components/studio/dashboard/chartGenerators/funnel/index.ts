import type { ChartGenerator } from "../types";
import { buildFunnelCode } from "./render";

export const funnel: ChartGenerator = (data, _raw, cfg) => buildFunnelCode(data, cfg);
