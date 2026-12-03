import { buildViolinCode } from "./render";
import type { ChartGenerator } from "../types";

export const violin: ChartGenerator = (data, rawRecords, cfg) => buildViolinCode(data, rawRecords, cfg);
