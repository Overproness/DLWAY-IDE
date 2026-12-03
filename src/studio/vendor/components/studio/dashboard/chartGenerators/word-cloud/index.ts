import type { ChartGenerator } from "../types";
import { buildWordCloudCode } from "./render";

export const wordCloud: ChartGenerator = (data, _raw, cfg) => buildWordCloudCode(data, cfg);
