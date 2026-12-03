import type { ChartGenerator } from "../types";
import { buildSmartNarrativeCode } from "./render";

export const smartNarrative: ChartGenerator = (data, _raw, cfg) => buildSmartNarrativeCode(data, cfg);
