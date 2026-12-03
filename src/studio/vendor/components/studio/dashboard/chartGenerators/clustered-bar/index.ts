import type { ChartGenerator } from "../types";
import { buildClusteredBarCode } from "./render";

export const clusteredBar: ChartGenerator = (data, _raw, cfg) => buildClusteredBarCode(data, cfg);
