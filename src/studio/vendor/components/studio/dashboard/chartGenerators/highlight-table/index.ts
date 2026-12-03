import type { ChartGenerator } from "../types";
import { buildHighlightTableCode } from "./render";

export const highlightTable: ChartGenerator = (data, _raw, cfg) => buildHighlightTableCode(data, cfg);
