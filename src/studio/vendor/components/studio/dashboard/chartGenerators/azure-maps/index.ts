import type { ChartGenerator } from "../types";
import { buildAzureMapsCode } from "./render";

export const azureMaps: ChartGenerator = (data, _raw, cfg) => buildAzureMapsCode(data, cfg);
