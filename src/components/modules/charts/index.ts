// Barrel export for the shared SVG chart kit (Phase 0 §4.6). Every module
// panel imports charts from here rather than reaching into individual files.

export { default as LineChart } from './LineChart';
export type { LineChartSeries, LineChartProps } from './LineChart';

export { default as BarChart } from './BarChart';
export type { BarChartDatum, BarChartProps } from './BarChart';

export { default as Donut } from './Donut';
export type { DonutSlice, DonutProps } from './Donut';

export { default as Sparkline } from './Sparkline';
export type { SparklineProps } from './Sparkline';

export { default as Treemap } from './Treemap';
export type { TreemapItem, TreemapProps } from './Treemap';

export { default as Histogram } from './Histogram';
export type { HistogramBin, HistogramProps } from './Histogram';

export { default as Legend } from './Legend';
export type { LegendEntry } from './Legend';

export { default as ChartTooltip } from './ChartTooltip';
export type { TooltipRow, ChartTooltipProps } from './ChartTooltip';

export { CategoricalColorAssigner, assignCategoricalColors, CATEGORICAL_SLOTS } from './categoricalColor';
export { linearScale, niceStep, niceTicks, formatCompact, nearestIndex } from './chartScale';
export { squarify } from './squarify';
export type { TreemapInput, TreemapRect } from './squarify';
export { computeDonutAngles, donutSegmentPath } from './arcMath';
