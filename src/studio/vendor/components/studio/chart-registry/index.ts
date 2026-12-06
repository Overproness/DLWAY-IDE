export type ChartCategory =
  | "comparison"
  | "distribution"
  | "composition"
  | "relationship"
  | "geographic"
  | "flow"
  | "kpi"
  | "tabular"
  | "controls";

export interface ChartTypeMeta {
  key: string;
  label: string;
  category: ChartCategory;
  templateKey: string;
  iconName: string;
  description: string;
  comingSoon?: boolean;
}

export const CHART_REGISTRY: ChartTypeMeta[] = [
  // ── Tabular ────────────────────────────────────────────────────────────────
  {
    key: "table",
    label: "Table",
    category: "tabular",
    templateKey: "table",
    iconName: "table",
    description: "Raw data in rows and columns.",
  },
  {
    key: "matrix",
    label: "Matrix",
    category: "tabular",
    templateKey: "matrix",
    iconName: "matrix",
    description: "Cross-tabulation of two dimensions.",
  },
  {
    key: "highlight-table",
    label: "Highlight Table",
    category: "tabular",
    templateKey: "highlight_table",
    iconName: "highlight-table",
    description: "Table with color-encoded cell values.",
  },

  // ── Comparison ─────────────────────────────────────────────────────────────
  {
    key: "column",
    label: "Column",
    category: "comparison",
    templateKey: "bar",
    iconName: "column",
    description: "Vertical bars for comparing categories.",
  },
  {
    key: "bar",
    label: "Bar",
    category: "comparison",
    templateKey: "bar_horizontal",
    iconName: "bar",
    description: "Horizontal bars; good for long category labels.",
  },
  {
    key: "line",
    label: "Line",
    category: "comparison",
    templateKey: "line",
    iconName: "line",
    description: "Trend over continuous axis.",
  },
  {
    key: "clustered-column",
    label: "Clustered Column",
    category: "comparison",
    templateKey: "clustered_column",
    iconName: "clustered-column",
    description: "Grouped vertical bars for multi-series comparison.",
  },
  {
    key: "clustered-bar",
    label: "Clustered Bar",
    category: "comparison",
    templateKey: "clustered_bar",
    iconName: "clustered-bar",
    description: "Grouped horizontal bars for multi-series comparison.",
  },
  {
    key: "dual-line",
    label: "Dual Line",
    category: "comparison",
    templateKey: "dual_line",
    iconName: "dual-line",
    description: "Two line series on independent Y-axes.",
  },
  {
    key: "combo",
    label: "Combo",
    category: "comparison",
    templateKey: "combo",
    iconName: "combo",
    description: "Overlays a line series on bar columns.",
  },
  {
    key: "bullet",
    label: "Bullet",
    category: "comparison",
    templateKey: "bullet",
    iconName: "bullet",
    description: "Compact bar vs target vs qualitative range.",
  },

  // ── Distribution ───────────────────────────────────────────────────────────
  {
    key: "scatter",
    label: "Scatter",
    category: "distribution",
    templateKey: "scatter",
    iconName: "scatter",
    description: "X/Y scatter with optional bubble size encoding.",
  },
  {
    key: "histogram",
    label: "Histogram",
    category: "distribution",
    templateKey: "histogram",
    iconName: "histogram",
    description: "Frequency distribution of a numeric variable.",
  },
  {
    key: "count-plot",
    label: "Count Plot",
    category: "distribution",
    templateKey: "bar",
    iconName: "count-plot",
    description: "How many rows fall in each category. No measure needed.",
  },
  {
    key: "boxplot",
    label: "Box Plot",
    category: "distribution",
    templateKey: "boxplot",
    iconName: "boxplot",
    description: "Five-number summary of distributions.",
  },
  {
    key: "violin",
    label: "Violin Plot",
    category: "distribution",
    templateKey: "violin",
    iconName: "violin",
    description: "Kernel density estimate of a distribution per category.",
  },
  {
    key: "packed-bubble",
    label: "Packed Bubble",
    category: "distribution",
    templateKey: "packed_bubble",
    iconName: "packed-bubble",
    description: "Circles sized by value, packed together.",
  },
  {
    key: "word-cloud",
    label: "Word Cloud",
    category: "distribution",
    templateKey: "word_cloud",
    iconName: "word-cloud",
    description: "Words sized by frequency/value, spiral-packed to fill the space.",
  },

  // ── Composition ────────────────────────────────────────────────────────────
  {
    key: "donut",
    label: "Donut",
    category: "composition",
    templateKey: "pie",
    iconName: "donut",
    description: "Part-to-whole proportions in a ring.",
  },
  {
    key: "stacked-column",
    label: "Stacked Column",
    category: "composition",
    templateKey: "stacked_column",
    iconName: "stacked-column",
    description: "Stacked vertical bars showing part-to-whole.",
  },
  {
    key: "stacked-bar-100",
    label: "100% Stacked Bar",
    category: "composition",
    templateKey: "stacked_bar_100",
    iconName: "stacked-bar-100",
    description: "Horizontal bars normalized to 100%.",
  },
  {
    key: "stacked-column-100",
    label: "100% Stacked Column",
    category: "composition",
    templateKey: "stacked_column_100",
    iconName: "stacked-column-100",
    description: "Vertical bars normalized to 100%.",
  },
  {
    key: "stacked-area",
    label: "Area",
    category: "composition",
    templateKey: "area",
    iconName: "stacked-area",
    description: "Stacked layers showing volume over time.",
  },
  {
    key: "treemap",
    label: "Treemap",
    category: "composition",
    templateKey: "treemap",
    iconName: "treemap",
    description: "Nested rectangles sized by measure.",
  },
  {
    key: "funnel",
    label: "Funnel",
    category: "composition",
    templateKey: "funnel",
    iconName: "funnel",
    description: "Progressive reduction through stages.",
  },
  {
    key: "waterfall",
    label: "Waterfall",
    category: "composition",
    templateKey: "waterfall",
    iconName: "waterfall",
    description: "Running total with positive/negative increments.",
  },

  // ── Relationship ───────────────────────────────────────────────────────────
  {
    key: "scatter-plot",
    label: "Scatter Plot",
    category: "relationship",
    templateKey: "scatter",
    iconName: "scatter",
    description: "Correlations between two numeric variables.",
  },
  {
    key: "heatmap",
    label: "Heatmap",
    category: "relationship",
    templateKey: "heatmap",
    iconName: "heatmap",
    description: "Color-encoded matrix of two dimensions.",
  },
  {
    key: "decomposition-tree",
    label: "Decomp. Tree",
    category: "relationship",
    templateKey: "decomposition_tree",
    iconName: "decomposition-tree",
    description: "Drill-down tree for root-cause analysis.",
  },
  {
    key: "network-diagram",
    label: "Network Diagram",
    category: "relationship",
    templateKey: "network_diagram",
    iconName: "network-diagram",
    description: "Force-directed node-edge graph, e.g. airports connected by flight routes.",
  },

  // ── Flow ───────────────────────────────────────────────────────────────────
  {
    key: "gantt",
    label: "Gantt",
    category: "flow",
    templateKey: "gantt",
    iconName: "gantt",
    description: "Task durations on a timeline.",
  },
  {
    key: "ribbon",
    label: "Ribbon",
    category: "flow",
    templateKey: "ribbon",
    iconName: "ribbon",
    description: "Flow between categories.",
  },

  // ── Geographic ─────────────────────────────────────────────────────────────
  {
    key: "symbol-map",
    label: "Symbol Map",
    category: "geographic",
    templateKey: "symbol_map",
    iconName: "symbol-map",
    description: "Sized / colored symbols at plotted coordinates, with an optional basemap outline.",
  },
  {
    key: "choropleth",
    label: "Choropleth",
    category: "geographic",
    templateKey: "choropleth",
    iconName: "choropleth",
    description: "Regions filled by measure value, with a bundled world/US-states basemap.",
  },
  {
    key: "density-map",
    label: "Density Map",
    category: "geographic",
    templateKey: "density_map",
    iconName: "density-map",
    description: "Where points crowd, as a heat layer over the coordinates, with an optional bundled outline (no map tiles needed).",
  },
  {
    key: "azure-maps",
    label: "Azure Map",
    category: "geographic",
    templateKey: "azure_map",
    iconName: "azure-maps",
    description: "Interactive, pannable/zoomable basemap with Bubble and Heat map layers.",
  },

  {
    key: "flow-map",
    label: "Flow Map",
    category: "geographic",
    templateKey: "flow_map",
    iconName: "flow-map",
    description: "Routes between places as curved lines as wide as the flow, with symbols at the places.",
  },
  {
    key: "layered-map",
    label: "Layered Map",
    category: "geographic",
    templateKey: "layered_map",
    iconName: "layered-map",
    description: "Symbols, flows and a density layer on one map; switch each layer on or off.",
  },
  {
    key: "shape-map",
    label: "Shape Map",
    category: "geographic",
    templateKey: "shape_map",
    iconName: "shape-map",
    description: "Your own polygons (GeoJSON) filled by value, over an optional background picture.",
  },

  // ── KPI ────────────────────────────────────────────────────────────────────
  {
    key: "card",
    label: "Card",
    category: "kpi",
    templateKey: "card",
    iconName: "card",
    description: "Single large KPI value.",
  },
  {
    key: "kpi",
    label: "KPI",
    category: "kpi",
    templateKey: "kpi",
    iconName: "kpi",
    description: "Value with comparison to a target or prior period.",
  },
  {
    key: "gauge",
    label: "Gauge",
    category: "kpi",
    templateKey: "gauge",
    iconName: "gauge",
    description: "Arc dial showing progress toward a target.",
  },
  {
    key: "multi-row-card",
    label: "Multi-row Card",
    category: "kpi",
    templateKey: "multi_row_card",
    iconName: "multi-row-card",
    description: "Grid of KPI tiles.",
  },
  {
    key: "smart-narrative",
    label: "Smart Narrative",
    category: "kpi",
    templateKey: "smart_narrative",
    iconName: "smart-narrative",
    description: "Auto-generated text summary: top category, its share of total, and trend direction.",
  },

  {
    key: "radar",
    label: "Radar",
    category: "comparison",
    templateKey: "radar",
    iconName: "radar",
    description: "Each category is a spoke and each measure a closed shape: compare profiles across many dimensions.",
  },
  {
    key: "lollipop",
    label: "Lollipop",
    category: "comparison",
    templateKey: "lollipop",
    iconName: "lollipop",
    description: "Bars drawn as a stem with a dot: the value of each category with less ink.",
  },
  {
    key: "dumbbell",
    label: "Dumbbell",
    category: "comparison",
    templateKey: "dumbbell",
    iconName: "dumbbell",
    description: "Two measures per category joined by a bar: before and after, plan and actual.",
  },
  {
    key: "slope",
    label: "Slope",
    category: "comparison",
    templateKey: "slope",
    iconName: "slope",
    description: "Lines from one measure to the next per category: who moved up, who moved down.",
  },
  {
    key: "bump",
    label: "Bump",
    category: "comparison",
    templateKey: "bump",
    iconName: "bump",
    description: "The rank of each series in each period, joined by lines.",
  },
  {
    key: "butterfly",
    label: "Butterfly",
    category: "comparison",
    templateKey: "butterfly",
    iconName: "butterfly",
    description: "Two measures back to back on one scale, as in a population pyramid.",
  },
  {
    key: "candlestick",
    label: "Candlestick",
    category: "comparison",
    templateKey: "candlestick",
    iconName: "candlestick",
    description: "Open, high, low and close of each period: a body and a wick.",
  },
  {
    key: "ohlc",
    label: "OHLC",
    category: "comparison",
    templateKey: "ohlc",
    iconName: "ohlc",
    description: "Open, high, low and close as a bar with a tick each side.",
  },
  {
    key: "marimekko",
    label: "Marimekko",
    category: "composition",
    templateKey: "marimekko",
    iconName: "marimekko",
    description: "Column widths by total, segments by share: a two-way mosaic.",
  },
  {
    key: "sunburst",
    label: "Sunburst",
    category: "composition",
    templateKey: "sunburst",
    iconName: "sunburst",
    description: "Two rings: the groups, and the parts within each.",
  },
  {
    key: "calendar-heatmap",
    label: "Calendar",
    category: "distribution",
    templateKey: "calendar_heatmap",
    iconName: "calendar-heatmap",
    description: "One cell per day, shaded by value, laid out as weeks of the year.",
  },
  {
    key: "sankey",
    label: "Sankey",
    category: "flow",
    templateKey: "sankey",
    iconName: "sankey",
    description: "Flows between steps as bands as wide as the amount that moves.",
  },
  {
    key: "chord",
    label: "Chord",
    category: "flow",
    templateKey: "chord",
    iconName: "chord",
    description: "Flows between nodes drawn as ribbons across a circle.",
  },
  {
    key: "scatter-matrix",
    label: "Scatter Matrix",
    category: "relationship",
    templateKey: "scatter_matrix",
    iconName: "scatter-matrix",
    description: "Every pair of measures as a scatter, with histograms and correlations.",
  },
  {
    key: "parallel-coordinates",
    label: "Parallel Coordinates",
    category: "relationship",
    templateKey: "parallel_coordinates",
    iconName: "parallel-coordinates",
    description: "One line per row across an axis per measure.",
  },
  {
    key: "contour",
    label: "Contour",
    category: "relationship",
    templateKey: "contour",
    iconName: "contour",
    description: "Lines of equal height (or equal density of points) across a plane.",
  },
  {
    key: "surface",
    label: "Surface",
    category: "relationship",
    templateKey: "surface",
    iconName: "surface",
    description: "The same grid as a 3-D mesh that can be turned by dragging.",
  },

  // ── Controls ───────────────────────────────────────────────────────────────
  {
    key: "slicer",
    label: "Slicer",
    category: "controls",
    templateKey: "slicer",
    iconName: "slicer",
    description: "Interactive filter list, bind a field, check values to filter every other visual on the page.",
  },
  {
    key: "container",
    label: "Container",
    category: "controls",
    templateKey: "container",
    iconName: "container",
    description: "Lays the visuals in it out in a row or a column, evenly, and reflows them when it changes.",
  },
  {
    key: "textbox",
    label: "Text Box",
    category: "controls",
    templateKey: "textbox",
    iconName: "textbox",
    description: "Words on the page; they can quote a parameter {name} or a number from the data {=SUM([sales])}.",
  },
  {
    key: "image",
    label: "Image",
    category: "controls",
    templateKey: "image",
    iconName: "image",
    description: "A picture (logo, diagram, photograph) from an https address or an image file.",
  },
  {
    key: "shape",
    label: "Shape",
    category: "controls",
    templateKey: "shape",
    iconName: "shape",
    description: "A rectangle, an ellipse, a line or an arrow, to frame or point at things.",
  },
  {
    key: "webpage",
    label: "Web Page",
    category: "controls",
    templateKey: "webpage",
    iconName: "webpage",
    description: "A web page (https) shown in a frame that cannot reach the dashboard.",
  },
  {
    key: "spacer",
    label: "Spacer",
    category: "controls",
    templateKey: "spacer",
    iconName: "spacer",
    description: "An empty box that keeps room between visuals (and keeps a container's layout).",
  },
  {
    key: "download",
    label: "Download Button",
    category: "controls",
    templateKey: "download",
    iconName: "download",
    description: "A button that saves the data of a visual as a CSV file.",
  },
  {
    key: "navigator",
    label: "Bookmark Navigator",
    category: "controls",
    templateKey: "navigator",
    iconName: "navigator",
    description: "A row of buttons, one for each bookmark (or each of a group), to move between views.",
  },
  {
    key: "qa",
    label: "Q&A Box",
    category: "controls",
    templateKey: "qa",
    iconName: "qa",
    description: "A box to ask the data a question in words and see the answer, the query behind it and the numbers traced to it.",
  },
  {
    key: "scorecard",
    label: "Scorecard",
    category: "controls",
    templateKey: "scorecard",
    iconName: "scorecard",
    description: "Goals with a target, a due day and a status from rules: check in on each, roll goals up into goals, or connect one to a column of the data.",
  },
  {
    key: "writeback",
    label: "Write-back Table",
    category: "controls",
    templateKey: "writeback",
    iconName: "writeback",
    description: "A table whose chosen columns the viewer can edit (a target, a forecast) and save back to the dataset as a new version.",
  },
  {
    key: "button",
    label: "Button",
    category: "controls",
    templateKey: "button",
    iconName: "button",
    description: "Click to jump to a saved bookmark (filters, selection, slicers).",
  },
];

export const CHART_BY_KEY = Object.fromEntries(
  CHART_REGISTRY.map((c) => [c.key, c])
) as Record<string, ChartTypeMeta>;

export const CHART_CATEGORIES = [
  "comparison",
  "distribution",
  "composition",
  "relationship",
  "flow",
  "geographic",
  "kpi",
  "tabular",
  "controls",
] as const;

export function chartsByCategory(cat: ChartCategory): ChartTypeMeta[] {
  return CHART_REGISTRY.filter((c) => c.category === cat);
}

export function getAllChartTypes(): ChartTypeMeta[] {
  return CHART_REGISTRY;
}
