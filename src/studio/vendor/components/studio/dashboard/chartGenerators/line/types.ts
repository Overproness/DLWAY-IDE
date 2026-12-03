import type { VisualChartConfig } from "../types";

export interface LineChartConfig extends VisualChartConfig {
  // up to 4 series from measureKeys
  // curve: catmull-rom by default
  smoothing?: number; // 0–1, catmullRom alpha
}