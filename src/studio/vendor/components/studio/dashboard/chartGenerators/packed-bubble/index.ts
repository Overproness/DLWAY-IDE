import type { ChartGenerator } from "../types";
import { buildPackedBubbleCode } from "./render";

export const packedBubble: ChartGenerator = (data, _raw, cfg) => buildPackedBubbleCode(data, cfg);
