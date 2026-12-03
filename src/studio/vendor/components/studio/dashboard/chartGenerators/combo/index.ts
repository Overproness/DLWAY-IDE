import type { ChartGenerator } from "../types";
import { buildComboCode } from "./render";

export const combo: ChartGenerator = (data, _raw, cfg) => buildComboCode(data, cfg);
