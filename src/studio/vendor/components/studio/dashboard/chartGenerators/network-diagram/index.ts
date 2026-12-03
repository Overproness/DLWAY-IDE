import type { ChartGenerator } from "../types";
import { buildNetworkDiagramCode } from "./render";

export const networkDiagram: ChartGenerator = (data, _raw, cfg) => buildNetworkDiagramCode(data, cfg);
