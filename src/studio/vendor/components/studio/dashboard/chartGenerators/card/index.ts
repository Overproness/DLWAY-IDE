import type { ChartGenerator } from "../types";
import { buildCardCode } from "./render";

export const card: ChartGenerator = (data, _raw, cfg) => buildCardCode(data, cfg);
