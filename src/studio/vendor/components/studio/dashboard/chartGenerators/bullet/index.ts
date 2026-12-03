import type { ChartGenerator } from "../types";
import { buildBulletCode } from "./render";

export const bullet: ChartGenerator = (data, _raw, cfg) => buildBulletCode(data, cfg);
