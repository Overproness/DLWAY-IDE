// dashboard/MarksPanel.tsx
import { useState } from "react";
import { HexColorPicker } from "react-colorful";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Slider } from "@/components/ui/slider";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { ChartType, DashboardBookmark, DashboardFilters, DashboardParameter, MarksConfig, SortOrder } from "./types";
import { getColorMode, getColorTarget, VARY_COLOR_TYPES } from "./colorModes";
import { chosenColor } from "./dataColors";
import { CATEGORICAL_PALETTES, SEQUENTIAL_PALETTES, getPreset } from "./chartGenerators/shared/palettes";
import { ReferenceMarksEditor } from "./ReferenceMarksEditor";
import { ValueFormatEditor } from "./ValueFormatEditor";
import { legacyValueFormat } from "./chartGenerators/shared/valueFormat";
import { AnnotationsEditor } from "./AnnotationsEditor";
import { ChartExtras, FormatPainterButtons, SlicerSettings, TrendExtras } from "./ChartExtrasPanel";
import { SLICER_STYLES } from "./slicerModel";
import type { ConditionalFormatRule, ThresholdBasis, ThresholdScope } from "./chartGenerators/shared/conditionalFormat";
import { CROSSTAB_TYPES, OBJECT_WIDGET_TYPES } from "./shelfConfig";
import { MATRIX_STYLES } from "./matrixStyles";

// The most names the Category / Series Colors list shows; a chart with more says how many it left out.
const MAX_COLOR_NAMES = 40;

// Radix's Select requires a non-empty item value, so "no bookmark chosen"
// needs a real sentinel string rather than "".
const NO_BOOKMARK = "__none__";

// Per-rule color-stop labels/defaults for the Conditional Formatting swatches — kept in one
// place since conditionalFormatSnippet's fallback defaults (conditionalFormat.ts) must match.
const CF_COLOR_SLOTS: Record<Exclude<ConditionalFormatRule, "none">, { label: string; defaultHex: string }[]> = {
  sign: [
    { label: "Negative", defaultHex: "#b91c1c" },
    { label: "Positive", defaultHex: "#15803d" },
  ],
  gradient: [
    { label: "Low", defaultHex: "#b91c1c" },
    { label: "Mid", defaultHex: "#f4f4f5" },
    { label: "High", defaultHex: "#15803d" },
  ],
  threshold: [
    { label: "Below", defaultHex: "#b91c1c" },
    { label: "Mid", defaultHex: "#d97706" },
    { label: "Above", defaultHex: "#15803d" },
  ],
  "threshold-gradient": [
    { label: "Start", defaultHex: "#1e293b" },
    { label: "End", defaultHex: "#6366f1" },
  ],
  percentile: [
    { label: "<25th", defaultHex: "#b91c1c" },
    { label: "Mid", defaultHex: "#d97706" },
    { label: ">75th", defaultHex: "#15803d" },
  ],
};

interface MarksPanelProps {
  marks: MarksConfig;
  filters: DashboardFilters;
  onMarksChange: (marks: MarksConfig) => void;
  onFiltersChange: (filters: DashboardFilters) => void;
  customPalette?: string[];
  onPaletteChange: (palette: string[] | undefined) => void;
  chartType: ChartType;
  /** Active series count (measures, or color-shelf values post-pivot) — decides single vs. full palette. */
  seriesCount: number;
  /** Distinct values of the Columns-shelf dimension, for the "Custom" sort-order reorder list. */
  sortFieldValues?: (string | number)[];
  /** The names a colour can be picked for on this chart: its categories (the bars) or its series (the legend), by key in the data and as they read. */
  colorNames?: { key: string; label: string }[];
  /** matrix/highlight-table/heatmap only: distinct values of the Color-shelf
   *  (column-pivot) dimension, for the Column Sort "Custom" reorder list. */
  columnSortFieldValues?: (string | number)[];
  /** For chartType === "button" — the bookmark picker's option list. */
  bookmarks?: DashboardBookmark[];
  customBackground?: { url: string; opacity: number };
  onCustomBackgroundChange?: (bg: { url: string; opacity: number } | undefined) => void;
  /** For chartType === "histogram" — number-kind parameters that can drive bin count. */
  parameters?: DashboardParameter[];
  /** More settings, shown after the groups (the settings of the visual that are about the page). */
  extra?: React.ReactNode;
}

function moveItem<T>(arr: T[], from: number, to: number): T[] {
  const next = [...arr];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

// Chart-type families driving which "unique" controls show up — mirrors how
// Tableau/Power BI only surface a control when it actually does something.
const BAR_SIZE_TYPES = new Set([
  "column", "bar", "count-plot", "clustered-column", "clustered-bar",
  "stacked-column", "stacked-bar-100", "stacked-column-100",
  "waterfall", "combo", "boxplot", "violin",
]);
const AXIS_TITLE_TYPES = new Set([
  "column", "bar", "count-plot", "clustered-column", "clustered-bar",
  "stacked-column", "stacked-bar-100", "stacked-column-100",
  "waterfall", "line", "dual-line", "combo", "stacked-area",
  "scatter", "scatter-plot", "histogram", "boxplot", "violin",
  "lollipop", "dumbbell", "candlestick", "ohlc",
]);
const LEGEND_TYPES = new Set([
  "count-plot", "clustered-column", "clustered-bar", "stacked-column",
  "stacked-bar-100", "stacked-column-100", "stacked-area",
  "dual-line", "combo", "line", "donut",
  "scatter", "scatter-plot", "packed-bubble",
  "radar", "lollipop", "dumbbell", "marimekko",
]);
const SORT_ORDER_TYPES = new Set([
  "column", "bar", "count-plot", "clustered-column", "clustered-bar",
  "stacked-column", "stacked-bar-100", "stacked-column-100",
  "donut", "treemap", "funnel", "packed-bubble", "bullet",
  "line", "dual-line", "combo", "stacked-area", "waterfall",
  "gantt", "boxplot", "violin", "table", "matrix",
  "highlight-table", "heatmap", "multi-row-card", "symbol-map", "word-cloud",
  "radar", "lollipop", "dumbbell", "slope", "butterfly", "marimekko",
]);
const SMOOTHING_TYPES = new Set(["line", "dual-line", "combo", "stacked-area"]);
// The 9 chart types built on chartGenerators/shared/cartesian.ts's shared
// frame — the only ones wired for axis min/max override, display units, and
// the zoom slider (see cartesian.ts's CartesianFrameOptions).
const CARTESIAN_FRAME_TYPES = new Set([
  "column", "bar", "count-plot", "clustered-column", "clustered-bar",
  "stacked-column", "stacked-bar-100", "waterfall", "stacked-area", "boxplot", "violin",
  "lollipop", "dumbbell", "candlestick", "ohlc",
]);
// Reference lines/bands specifically: CARTESIAN_FRAME_TYPES above, plus histogram (vertical
// mean/median/min/max lines against the binned measure) and scatter (horizontal lines against
// the Y measure, e.g. a residual plot's y=0 line) — each wired individually in their own
// render.ts rather than through cartesian.ts's shared frame, since neither chart type uses it.
const REFERENCE_LINE_TYPES = new Set([...CARTESIAN_FRAME_TYPES, "histogram", "scatter", "line"]);
// No axis (or no meaningfully colorable axis text) — skip the axis-label-color picker.
const NO_AXIS_TYPES = new Set([
  "donut", "treemap", "packed-bubble", "card", "kpi", "gauge",
  "multi-row-card", "table", "matrix", "highlight-table", "slicer", "button",
  "smart-narrative", "word-cloud", "network-diagram", "choropleth",
  "radar", "sunburst", "sankey", "chord", "calendar-heatmap", "slope", "bump", "butterfly", "marimekko",
  "scatter-matrix", "parallel-coordinates", "contour", "surface", "density-map", "flow-map", "layered-map", "shape-map",
]);

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border-t border-studio-border pt-4">
      <label className="text-[10px] text-muted-foreground mb-2 block uppercase tracking-wider">
        {title}
      </label>
      {children}
    </div>
  );
}

/** The none/axis-asc/axis-desc/value-asc/value-desc/custom sort dropdown +
 *  its reorderable list (when "custom" is picked) — used once for a chart's
 *  single sortable axis, or twice on a crosstab (row axis + column axis,
 *  independently). */
function SortControl({
  title,
  order,
  fieldValues,
  customValues,
  onChange,
}: {
  title: string;
  order: SortOrder;
  fieldValues: (string | number)[];
  customValues: string[] | undefined;
  onChange: (order: SortOrder, customValues: string[] | undefined) => void;
}) {
  return (
    <Section title={title}>
      <Select
        value={order}
        onValueChange={(opt: SortOrder) =>
          onChange(opt, opt === "custom" && !customValues?.length ? fieldValues.map(String) : customValues)
        }
      >
        <SelectTrigger className="h-7 text-[10px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none" className="text-[10px]">Default (data order)</SelectItem>
          <SelectItem value="axis-asc" className="text-[10px]">Sort axis A→Z / 1→9</SelectItem>
          <SelectItem value="axis-desc" className="text-[10px]">Sort axis Z→A / 9→1</SelectItem>
          <SelectItem value="desc" className="text-[10px]">Sort by value, High→Low</SelectItem>
          <SelectItem value="asc" className="text-[10px]">Sort by value, Low→High</SelectItem>
          <SelectItem value="custom" className="text-[10px]">Custom order…</SelectItem>
        </SelectContent>
      </Select>
      {order === "custom" && (
        <div className="mt-2 space-y-1 max-h-40 overflow-y-auto border border-studio-border rounded p-1.5">
          {(customValues?.length ? customValues : fieldValues.map(String)).map((v, i, arr) => (
            <div key={v} className="flex items-center gap-1 text-[10px] bg-studio-bg rounded px-1.5 py-1">
              <span className="flex-1 truncate">{v}</span>
              <button
                className="disabled:opacity-30 hover:text-primary transition-colors"
                disabled={i === 0}
                onClick={() => onChange(order, moveItem(arr, i, i - 1))}
              >
                <ChevronUp className="h-3 w-3" />
              </button>
              <button
                className="disabled:opacity-30 hover:text-primary transition-colors"
                disabled={i === arr.length - 1}
                onClick={() => onChange(order, moveItem(arr, i, i + 1))}
              >
                <ChevronDown className="h-3 w-3" />
              </button>
            </div>
          ))}
          {fieldValues.length === 0 && (
            <div className="text-[10px] text-muted-foreground/60 p-1">No dimension on Columns yet.</div>
          )}
        </div>
      )}
    </Section>
  );
}

/** Collapsible top-level category — keeps the panel scannable now that it has
 *  ~20 possible sections; less-frequently-touched groups default closed. */
function Group({ title, defaultOpen = true, children }: { title: string; defaultOpen?: boolean; children: React.ReactNode }) {
  return (
    <details className="group -mx-3 px-3" open={defaultOpen}>
      <summary className="flex items-center justify-between cursor-pointer select-none py-1.5 text-[11px] font-bold uppercase text-foreground/90 tracking-wider list-none [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-4 pb-3">{children}</div>
    </details>
  );
}

function ColorSwatch({
  color,
  fallback,
  onChange,
}: {
  color: string | undefined;
  fallback: string;
  onChange: (color: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          className="w-7 h-7 rounded border border-studio-border shrink-0"
          style={{ backgroundColor: color || fallback }}
        />
      </PopoverTrigger>
      <PopoverContent className="w-auto p-2">
        <HexColorPicker color={color || fallback} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
}

/** Title/axis text color row — a swatch + hex input + a clear button to fall back to the theme default. */
function TextColorRow({
  label,
  value,
  defaultHex,
  onChange,
}: {
  label: string;
  value: string | undefined;
  defaultHex: string;
  onChange: (v: string | undefined) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <ColorSwatch color={value} fallback={defaultHex} onChange={onChange} />
      <Input
        className="h-7 flex-1 text-[10px] font-mono"
        value={value ?? ""}
        placeholder={`Default (${defaultHex})`}
        onChange={(e) => onChange(e.target.value || undefined)}
      />
      {value && (
        <button
          className="text-muted-foreground hover:text-destructive transition-colors shrink-0"
          onClick={() => onChange(undefined)}
          title={`Reset ${label.toLowerCase()}`}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

export function MarksPanel({
  marks,
  filters,
  onMarksChange,
  onFiltersChange,
  customPalette,
  onPaletteChange,
  chartType,
  seriesCount,
  sortFieldValues = [],
  colorNames = [],
  columnSortFieldValues = [],
  bookmarks = [],
  customBackground,
  onCustomBackgroundChange,
  parameters = [],
  extra,
}: MarksPanelProps) {
  const numberParameters = parameters.filter((p) => p.kind === "number");
  const segmentEntries = Object.entries(filters.segments);
  const regionEntries = Object.entries(filters.regions);
  const [openPickerIndex, setOpenPickerIndex] = useState<number | null>(null);

  const fontSize = marks.fontSize ?? 11;
  const sortOrder: SortOrder = marks.sortOrder ?? "none";
  const columnSortOrder: SortOrder = marks.columnSortOrder ?? "none";
  const isCrosstab = CROSSTAB_TYPES.has(chartType);
  const colorMode = getColorMode(chartType, seriesCount);
  const paletteId = marks.paletteId ?? (colorMode === "sequential" ? "blues" : "default");
  const isCustomPalette = paletteId === "custom";
  const presetList = colorMode === "sequential" ? SEQUENTIAL_PALETTES : CATEGORICAL_PALETTES;
  // Colours for particular categories (each bar) or series (each line), under the palette: a swatch for each name, starting at the colour the chart draws it in.
  const colorTarget = colorMode === "sequential" ? null : getColorTarget(chartType, seriesCount);
  const palette = isCustomPalette && customPalette && customPalette.length > 0 ? customPalette : (getPreset(paletteId)?.colors ?? CATEGORICAL_PALETTES[0].colors);
  const drawnColors = colorMode === "single" && !isCustomPalette && customPalette?.[0] ? [customPalette[0], ...palette.slice(1)] : palette;
  const defaultColorAt = (index: number) => (colorTarget === "categories" && !marks.varyColors ? drawnColors[0] : drawnColors[index % drawnColors.length]);
  const setChosenColor = (key: string, color: string | undefined) => {
    const next = { ...(marks.categoryColors ?? {}) };
    if (color) next[key] = color;
    else delete next[key];
    onMarksChange({ ...marks, categoryColors: Object.keys(next).length > 0 ? next : undefined });
  };
  const anyChosen = colorNames.some((n) => chosenColor(marks.categoryColors, n.key));

  const hasAnalyticsSection =
    CARTESIAN_FRAME_TYPES.has(chartType) ||
    chartType === "matrix" ||
    chartType === "table" ||
    chartType === "highlight-table" ||
    chartType === "scatter" ||
    chartType === "scatter-plot" ||
    chartType === "line" ||
    chartType === "histogram";

  return (
    // No w-* or shrink-0 here — the animated wrapper in Dashboard.tsx owns sizing
    <aside className="h-full bg-studio-sidebar border-l border-studio-border flex flex-col">
      <div className="px-3 py-2 text-[11px] font-semibold uppercase text-muted-foreground tracking-wider border-b border-studio-border shrink-0">
        Marks
      </div>
      <ScrollArea className="flex-1 p-3">
        <div className="space-y-1">
          {/* ── General — title, size/opacity/font, labels & tooltip: always relevant ── */}
          <Group title="General">
            <div>
              <label className="text-[10px] text-muted-foreground mb-2 block uppercase tracking-wider">
                Title
              </label>
              <Input
                className="h-7 text-xs"
                placeholder="Untitled chart"
                value={marks.title ?? ""}
                onChange={(e) => onMarksChange({ ...marks, title: e.target.value })}
              />
            </div>

            {BAR_SIZE_TYPES.has(chartType) && (
              <div>
                <label className="text-[10px] text-muted-foreground mb-2 block uppercase tracking-wider">
                  Bar Size <span className="text-primary">{marks.barSize}</span>
                </label>
                <Slider
                  value={[marks.barSize]}
                  onValueChange={([v]) => onMarksChange({ ...marks, barSize: v })}
                  min={10}
                  max={80}
                />
              </div>
            )}

            <div>
              <label className="text-[10px] text-muted-foreground mb-2 block uppercase tracking-wider">
                Opacity <span className="text-primary">{marks.opacity}%</span>
              </label>
              <Slider
                value={[marks.opacity]}
                onValueChange={([v]) => onMarksChange({ ...marks, opacity: v })}
                min={10}
                max={100}
              />
            </div>

            <div>
              <label className="text-[10px] text-muted-foreground mb-2 block uppercase tracking-wider">
                Font Size <span className="text-primary">{fontSize}px</span>
              </label>
              <Slider
                value={[fontSize]}
                onValueChange={([v]) => onMarksChange({ ...marks, fontSize: v })}
                min={8}
                max={18}
              />
            </div>

            {chartType === "histogram" && (
              <Section title={`Bins: ${marks.bins ?? 12}`}>
                {numberParameters.length > 0 && (
                  <Select
                    value={marks.binsParamId ?? "__none__"}
                    onValueChange={(value) =>
                      onMarksChange({ ...marks, binsParamId: value === "__none__" ? undefined : value })
                    }
                  >
                    <SelectTrigger className="h-7 w-full text-xs mb-1.5">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">Fixed value</SelectItem>
                      {numberParameters.map((p) => (
                        <SelectItem key={p.id} value={p.id}>{p.name} (parameter)</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {!marks.binsParamId && (
                  <Slider
                    value={[marks.bins ?? 12]}
                    onValueChange={([v]) => onMarksChange({ ...marks, bins: v })}
                    min={4}
                    max={40}
                  />
                )}
                <div className="flex items-center mt-2">
                  <Checkbox
                    checked={marks.showGaussianOverlay ?? false}
                    onCheckedChange={(c) => onMarksChange({ ...marks, showGaussianOverlay: !!c })}
                  />
                  <span className="text-xs ml-2">Gaussian (normal) curve overlay</span>
                </div>
                <label className="flex items-center mt-2 cursor-pointer">
                  <Checkbox
                    checked={marks.showKde ?? false}
                    onCheckedChange={(c) => onMarksChange({ ...marks, showKde: !!c })}
                  />
                  <span className="text-xs ml-2">Density curve (KDE)</span>
                </label>
                {marks.showKde && (
                  <div className="mt-2">
                    <div className="mb-2 flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>KDE smoothing</span>
                      <span className="tabular-nums">{(marks.kdeBandwidth ?? 1).toFixed(2)}x</span>
                    </div>
                    <Slider
                      value={[marks.kdeBandwidth ?? 1]}
                      onValueChange={([v]) => onMarksChange({ ...marks, kdeBandwidth: v })}
                      min={0.25}
                      max={3}
                      step={0.05}
                    />
                  </div>
                )}
              </Section>
            )}

            {chartType === "azure-maps" && (
              <Section title="Layer">
                <Select
                  value={marks.azureMapLayer ?? "bubble"}
                  onValueChange={(value) => onMarksChange({ ...marks, azureMapLayer: value as MarksConfig["azureMapLayer"] })}
                >
                  <SelectTrigger className="h-7 w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="bubble">Bubble layer</SelectItem>
                    <SelectItem value="heatmap">Heat map layer</SelectItem>
                  </SelectContent>
                </Select>
              </Section>
            )}

            {chartType === "azure-maps" && (
              <Section title="Background">
                <Select
                  value={marks.mapTiles ?? "outline"}
                  onValueChange={(value) => onMarksChange({ ...marks, mapTiles: value as MarksConfig["mapTiles"] })}
                >
                  <SelectTrigger className="h-7 w-full text-xs" aria-label="Map background">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="outline">Outline map (works offline)</SelectItem>
                    <SelectItem value="street">Street map (loads tiles from CARTO)</SelectItem>
                  </SelectContent>
                </Select>
                {marks.mapTiles === "street" && (
                  <p className="mt-1.5 text-[10px] leading-snug text-muted-foreground">
                    Each tile is fetched from CARTO&apos;s servers, so CARTO sees which part of the map is on screen. Your data stays here.
                  </p>
                )}
              </Section>
            )}

            {(chartType === "choropleth" || chartType === "symbol-map") && (
              <Section title="Basemap">
                <Select
                  value={marks.geoScope ?? "world"}
                  onValueChange={(value) => onMarksChange({ ...marks, geoScope: value as MarksConfig["geoScope"] })}
                >
                  <SelectTrigger className="h-7 w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="world">World (countries)</SelectItem>
                    <SelectItem value="us-states">US (states)</SelectItem>
                  </SelectContent>
                </Select>
              </Section>
            )}

            {chartType === "donut" && (
              <Section title="Center">
                <div className="flex items-center">
                  <Checkbox
                    checked={marks.showCenterTotal ?? true}
                    onCheckedChange={(c) => onMarksChange({ ...marks, showCenterTotal: !!c })}
                  />
                  <span className="text-xs ml-2">Show total</span>
                </div>
              </Section>
            )}

            <Section title="Label">
              <div className="flex items-center">
                <Checkbox
                  checked={marks.showLabels}
                  onCheckedChange={(c) => onMarksChange({ ...marks, showLabels: !!c })}
                />
                <span className="text-xs ml-2">Show values</span>
              </div>
              {marks.showLabels && (chartType === "bar" || chartType === "column") && seriesCount > 1 && (
                <div className="flex items-center mt-1.5">
                  <Checkbox
                    checked={marks.showSecondaryLabel ?? false}
                    onCheckedChange={(c) => onMarksChange({ ...marks, showSecondaryLabel: !!c })}
                  />
                  <span className="text-xs ml-2">Also show 2nd measure in label</span>
                </div>
              )}
            </Section>

            <Section title="Number Format">
              <ValueFormatEditor
                value={marks.valueFormat ?? legacyValueFormat(marks.displayUnit, marks.numberFormat) ?? undefined}
                onChange={(next) => onMarksChange({ ...marks, valueFormat: next, displayUnit: undefined, numberFormat: undefined })}
              />
            </Section>

            <Section title="Tooltip">
              <div className="flex items-center">
                <Checkbox
                  checked={marks.showTooltip}
                  onCheckedChange={(c) => onMarksChange({ ...marks, showTooltip: !!c })}
                />
                <span className="text-xs ml-2">Enabled</span>
              </div>
            </Section>
          </Group>

          {/* ── Color & Style ── */}
          <Group title="Color & Style">
            {colorMode === "single" && (
              <Section title="Color">
                <div className="flex items-center gap-2">
                  <ColorSwatch
                    color={customPalette?.[0]}
                    fallback="#6366f1"
                    onChange={(c) => onPaletteChange([c])}
                  />
                  <Input
                    className="h-7 flex-1 text-[10px] font-mono"
                    value={customPalette?.[0] ?? ""}
                    placeholder="#6366f1"
                    onChange={(e) => onPaletteChange([e.target.value])}
                  />
                </div>
              </Section>
            )}

            {colorMode === "categorical" && (
              <Section title="Color Palette">
                <Select
                  value={paletteId}
                  onValueChange={(value) => onMarksChange({ ...marks, paletteId: value })}
                >
                  <SelectTrigger className="h-7 w-full text-xs mb-2">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {presetList.map((p) => (
                      <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>
                    ))}
                    <SelectItem value="custom">Custom…</SelectItem>
                  </SelectContent>
                </Select>

                {isCustomPalette ? (
                  <div className="flex flex-col gap-2">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <Popover
                          open={openPickerIndex === i}
                          onOpenChange={(open) => setOpenPickerIndex(open ? i : null)}
                        >
                          <PopoverTrigger asChild>
                            <button
                              className="w-7 h-7 rounded border border-studio-border"
                              style={{
                                backgroundColor: customPalette?.[i] ?? "#6366f1",
                              }}
                            />
                          </PopoverTrigger>
                          <PopoverContent className="w-auto p-2">
                            <HexColorPicker
                              color={customPalette?.[i] ?? "#6366f1"}
                              onChange={(newColor) => {
                                const newPalette = [...(customPalette ?? [])];
                                newPalette[i] = newColor;
                                onPaletteChange(newPalette);
                              }}
                            />
                          </PopoverContent>
                        </Popover>
                        <Input
                          className="h-6 w-20 text-[10px] font-mono"
                          value={customPalette?.[i] ?? "#6366f1"}
                          onChange={(e) => {
                            const newPalette = [...(customPalette ?? [])];
                            newPalette[i] = e.target.value;
                            onPaletteChange(newPalette);
                          }}
                          placeholder="#000000"
                        />
                      </div>
                    ))}
                    {customPalette && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-[10px] mt-1 h-6 self-start"
                        onClick={() => onPaletteChange(undefined)}
                      >
                        Clear custom colors
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="flex gap-1 flex-wrap">
                    {getPreset(paletteId)?.colors.map((c, i) => (
                      <div key={i} className="w-5 h-5 rounded border border-studio-border/50" style={{ backgroundColor: c }} />
                    ))}
                  </div>
                )}
              </Section>
            )}

            {colorMode === "sequential" && (
              <Section title="Color Scale">
                <Select
                  value={paletteId}
                  onValueChange={(value) => onMarksChange({ ...marks, paletteId: value })}
                >
                  <SelectTrigger className="h-7 w-full text-xs mb-2">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {presetList.map((p) => (
                      <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <div
                  className="h-4 rounded"
                  style={{
                    background: `linear-gradient(to right, ${(getPreset(paletteId)?.colors ?? []).join(", ")})`,
                  }}
                />
                <div className="flex justify-between text-[9px] text-muted-foreground/60 mt-1">
                  <span>Low</span>
                  <span>High</span>
                </div>
              </Section>
            )}

            {colorTarget && colorNames.length > 0 && (
              <Section title={colorTarget === "series" ? "Series Colors" : "Category Colors"}>
                {colorTarget === "categories" && VARY_COLOR_TYPES.has(chartType) && (
                  <label className="mb-2 flex items-center cursor-pointer">
                    <Checkbox checked={marks.varyColors ?? false} onCheckedChange={(c) => onMarksChange({ ...marks, varyColors: !!c })} />
                    <span className="text-xs ml-2">Different color for each {chartType === "funnel" ? "stage" : "bar"}</span>
                  </label>
                )}
                <div className="flex max-h-56 flex-col gap-1.5 overflow-y-auto pr-1">
                  {colorNames.slice(0, MAX_COLOR_NAMES).map((name, i) => {
                    const chosen = chosenColor(marks.categoryColors, name.key);
                    return (
                      <div key={name.key} className="flex items-center gap-2">
                        <ColorSwatch color={chosen} fallback={defaultColorAt(i)} onChange={(c) => setChosenColor(name.key, c)} />
                        <span className="flex-1 truncate text-[10px]" title={name.label}>{name.label}</span>
                        {chosen && (
                          <button
                            className="text-muted-foreground hover:text-destructive transition-colors shrink-0"
                            onClick={() => setChosenColor(name.key, undefined)}
                            title={`Put ${name.label} back to the palette color`}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                {colorNames.length > MAX_COLOR_NAMES && (
                  <p className="mt-1 text-[10px] text-muted-foreground/60">Showing the first {MAX_COLOR_NAMES} of {colorNames.length}.</p>
                )}
                {anyChosen && (
                  <Button size="sm" variant="ghost" className="mt-1 h-6 self-start text-[10px]" onClick={() => onMarksChange({ ...marks, categoryColors: undefined })}>
                    Reset all colors
                  </Button>
                )}
              </Section>
            )}

            <Section title="Color Vision Preview">
              <Select
                value={marks.colorVisionMode ?? "normal"}
                onValueChange={(value) => onMarksChange({ ...marks, colorVisionMode: value as MarksConfig["colorVisionMode"] })}
              >
                <SelectTrigger className="h-7 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                <SelectItem value="normal">Normal vision</SelectItem>
                <SelectItem value="deuteranomaly">Deuteranomaly (red-green)</SelectItem>
                <SelectItem value="protanomaly">Protanomaly (red-green)</SelectItem>
                <SelectItem value="tritanomaly">Tritanomaly (blue-yellow)</SelectItem>
                <SelectItem value="grayscale">Grayscale</SelectItem>
                </SelectContent>
              </Select>
            </Section>

            <Section title="Title Color">
              <TextColorRow
                label="Title color"
                value={marks.titleColor || undefined}
                defaultHex="#f1f5f9"
                onChange={(v) => onMarksChange({ ...marks, titleColor: v ?? "" })}
              />
            </Section>

            {!NO_AXIS_TYPES.has(chartType) && (
              <Section title="Axis Label Color">
                <TextColorRow
                  label="Axis label color"
                  value={marks.axisLabelColor || undefined}
                  defaultHex="#94a3b8"
                  onChange={(v) => onMarksChange({ ...marks, axisLabelColor: v ?? "" })}
                />
              </Section>
            )}

            <Section title="Background Image">
              <Input
                className="h-7 text-xs"
                placeholder="Image URL"
                value={customBackground?.url ?? ""}
                onChange={(e) =>
                  onCustomBackgroundChange?.(
                    e.target.value ? { url: e.target.value, opacity: customBackground?.opacity ?? 25 } : undefined,
                  )
                }
              />
              {customBackground?.url && (
                <div className="mt-2">
                  <label className="text-[10px] text-muted-foreground mb-1 block">
                    Opacity <span className="text-primary">{customBackground.opacity}%</span>
                  </label>
                  <Slider
                    value={[customBackground.opacity]}
                    onValueChange={([v]) => onCustomBackgroundChange?.({ ...customBackground, opacity: v })}
                    min={5}
                    max={100}
                  />
                </div>
              )}
            </Section>
          </Group>

          {/* ── Axis & Legend ── */}
          {(AXIS_TITLE_TYPES.has(chartType) || CARTESIAN_FRAME_TYPES.has(chartType) || LEGEND_TYPES.has(chartType) || SORT_ORDER_TYPES.has(chartType) || SMOOTHING_TYPES.has(chartType)) && (
            <Group title="Axis & Legend">
              {SORT_ORDER_TYPES.has(chartType) && (
                <SortControl
                  title={isCrosstab ? "Row Sort" : "Sort"}
                  order={sortOrder}
                  fieldValues={sortFieldValues}
                  customValues={marks.customSortValues}
                  onChange={(order, customValues) =>
                    onMarksChange({ ...marks, sortOrder: order, customSortValues: customValues })
                  }
                />
              )}

              {chartType === "matrix" && (
                <Section title="Totals">
                  <div className="flex items-center">
                    <Checkbox checked={marks.showTotals ?? true} onCheckedChange={(c) => onMarksChange({ ...marks, showTotals: !!c })} />
                    <span className="text-xs ml-2">Show a Total row and column</span>
                  </div>
                </Section>
              )}

              {chartType === "matrix" && (
                <Section title="Layout">
                  <p className="mb-1 text-[10px] text-muted-foreground">For a matrix with more than one field in Columns.</p>
                  <Select value={marks.matrixLayout ?? "compact"} onValueChange={(v) => onMarksChange({ ...marks, matrixLayout: v as "compact" | "outline" | "tabular" })}>
                    <SelectTrigger className="h-8 text-xs" aria-label="Report layout">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="compact">Compact: levels in one column</SelectItem>
                      <SelectItem value="outline">Outline: a column for each level</SelectItem>
                      <SelectItem value="tabular">Tabular: subtotals under the rows</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select value={marks.subtotals ?? "default"} onValueChange={(v) => onMarksChange({ ...marks, subtotals: v === "default" ? undefined : (v as "top" | "bottom" | "off") })}>
                    <SelectTrigger className="mt-1.5 h-8 text-xs" aria-label="Subtotals">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="default">Subtotals: as the layout does</SelectItem>
                      <SelectItem value="top">Subtotals above the rows</SelectItem>
                      <SelectItem value="bottom">Subtotals under the rows</SelectItem>
                      <SelectItem value="off">No subtotals (the item is a heading)</SelectItem>
                    </SelectContent>
                  </Select>
                  <div className="mt-1.5 flex items-center">
                    <Checkbox checked={marks.repeatLabels ?? false} onCheckedChange={(c) => onMarksChange({ ...marks, repeatLabels: !!c })} />
                    <span className="text-xs ml-2">Repeat item labels</span>
                  </div>
                  <div className="mt-1 flex items-center">
                    <Checkbox checked={marks.blankRows ?? false} onCheckedChange={(c) => onMarksChange({ ...marks, blankRows: !!c })} />
                    <span className="text-xs ml-2">Blank row after each item</span>
                  </div>
                </Section>
              )}

              {chartType === "matrix" && (
                <Section title="Style">
                  <Select value={marks.matrixStyle ?? "default"} onValueChange={(v) => onMarksChange({ ...marks, matrixStyle: v === "default" ? undefined : v })}>
                    <SelectTrigger className="h-8 text-xs" aria-label="Matrix style">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {MATRIX_STYLES.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <div className="mt-1.5 flex items-center">
                    <Checkbox checked={marks.bandedRows ?? true} onCheckedChange={(c) => onMarksChange({ ...marks, bandedRows: !!c })} />
                    <span className="text-xs ml-2">Banded rows</span>
                  </div>
                  <div className="mt-1 flex items-center">
                    <Checkbox checked={marks.bandedColumns ?? false} onCheckedChange={(c) => onMarksChange({ ...marks, bandedColumns: !!c })} />
                    <span className="text-xs ml-2">Banded columns</span>
                  </div>
                </Section>
              )}

              {SORT_ORDER_TYPES.has(chartType) && isCrosstab && (
                <SortControl
                  title="Column Sort"
                  order={columnSortOrder}
                  fieldValues={columnSortFieldValues}
                  customValues={marks.customColumnSortValues}
                  onChange={(order, customValues) =>
                    onMarksChange({ ...marks, columnSortOrder: order, customColumnSortValues: customValues })
                  }
                />
              )}

              {SMOOTHING_TYPES.has(chartType) && (
                <Section title={`Smoothing: ${((marks.smoothing ?? 0.5) * 100).toFixed(0)}%`}>
                  <Slider
                    value={[Math.round((marks.smoothing ?? 0.5) * 100)]}
                    onValueChange={([v]) => onMarksChange({ ...marks, smoothing: v / 100 })}
                    min={0}
                    max={100}
                  />
                </Section>
              )}

              {AXIS_TITLE_TYPES.has(chartType) && (
                <Section title="Axis Titles">
                  <div className="space-y-2">
                    <Input
                      className="h-7 text-xs"
                      placeholder="X axis title"
                      value={marks.xAxisTitle ?? ""}
                      onChange={(e) => onMarksChange({ ...marks, xAxisTitle: e.target.value })}
                    />
                    <Input
                      className="h-7 text-xs"
                      placeholder="Y axis title"
                      value={marks.yAxisTitle ?? ""}
                      onChange={(e) => onMarksChange({ ...marks, yAxisTitle: e.target.value })}
                    />
                  </div>
                </Section>
              )}

              {CARTESIAN_FRAME_TYPES.has(chartType) && (
                <Section title="Axis Format">
                  <div className="grid grid-cols-2 gap-1.5 mb-2">
                    <Input
                      className="h-7 text-xs"
                      type="number"
                      placeholder="Axis min (auto)"
                      value={marks.yAxisMin ?? ""}
                      onChange={(e) => onMarksChange({ ...marks, yAxisMin: e.target.value === "" ? undefined : Number(e.target.value) })}
                    />
                    <Input
                      className="h-7 text-xs"
                      type="number"
                      placeholder="Axis max (auto)"
                      value={marks.yAxisMax ?? ""}
                      onChange={(e) => onMarksChange({ ...marks, yAxisMax: e.target.value === "" ? undefined : Number(e.target.value) })}
                    />
                  </div>
                  <div className="flex items-center mt-2">
                    <Checkbox
                      checked={marks.zoomEnabled ?? false}
                      onCheckedChange={(c) => onMarksChange({ ...marks, zoomEnabled: !!c })}
                    />
                    <span className="text-xs ml-2">Zoom slider</span>
                  </div>
                </Section>
              )}

              {LEGEND_TYPES.has(chartType) && (
                <Section title="Legend">
                  <div className="flex items-center">
                    <Checkbox
                      checked={marks.showLegend ?? true}
                      onCheckedChange={(c) => onMarksChange({ ...marks, showLegend: !!c })}
                    />
                    <span className="text-xs ml-2">Show legend</span>
                  </div>
                </Section>
              )}
            </Group>
          )}

          {/* ── Analytics — reference lines, conditional formatting, clustering/outliers, trend/forecast ── */}
          {hasAnalyticsSection && (
            <Group title="Analytics" defaultOpen={false}>
              {REFERENCE_LINE_TYPES.has(chartType) && (
                <Section title="Reference Lines">
                  <ReferenceMarksEditor
                    marks={marks.referenceMarks ?? []}
                    onChange={(referenceMarks) => onMarksChange({ ...marks, referenceMarks })}
                    scatter={chartType === "scatter" || chartType === "scatter-plot"}
                    parameters={parameters}
                  />
                </Section>
              )}

              {CARTESIAN_FRAME_TYPES.has(chartType) && (
                <Section title="Annotations">
                  <AnnotationsEditor
                    annotations={marks.annotations ?? []}
                    onChange={(annotations) => onMarksChange({ ...marks, annotations })}
                    categoryValues={sortFieldValues}
                  />
                </Section>
              )}

              {(chartType === "matrix" || chartType === "table" || chartType === "highlight-table") && (
                <Section title="Conditional Formatting">
                  <Select
                    value={marks.conditionalFormat?.rule ?? (chartType === "highlight-table" ? "gradient" : "none")}
                    onValueChange={(value) =>
                      onMarksChange({
                        ...marks,
                        conditionalFormat: { ...marks.conditionalFormat, rule: value as ConditionalFormatRule },
                      })
                    }
                  >
                    <SelectTrigger className="h-7 w-full text-xs mb-2">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">None</SelectItem>
                      <SelectItem value="gradient">Gradient (min→max)</SelectItem>
                      <SelectItem value="sign">Positive / negative</SelectItem>
                      <SelectItem value="threshold">Fixed threshold (flat colors)</SelectItem>
                      <SelectItem value="threshold-gradient">Greater-than gradient (light→dark)</SelectItem>
                      <SelectItem value="percentile">Percentile (25th/75th)</SelectItem>
                    </SelectContent>
                  </Select>
                  {(() => {
                    const rule = marks.conditionalFormat?.rule;
                    if (!rule || rule === "none") return null;
                    return (
                      <div className="flex gap-2 mb-2">
                        {CF_COLOR_SLOTS[rule].map((slot, i) => (
                          <div key={slot.label} className="flex flex-col items-center gap-0.5">
                            <ColorSwatch
                              color={marks.conditionalFormat?.colors?.[i]}
                              fallback={slot.defaultHex}
                              onChange={(hex) => {
                                const colors = [
                                  ...(marks.conditionalFormat?.colors ?? CF_COLOR_SLOTS[rule].map((s) => s.defaultHex)),
                                ];
                                colors[i] = hex;
                                onMarksChange({ ...marks, conditionalFormat: { ...marks.conditionalFormat!, rule, colors } });
                              }}
                            />
                            <span className="text-[8px] text-muted-foreground/60">{slot.label}</span>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                  {(marks.conditionalFormat?.rule === "threshold" || marks.conditionalFormat?.rule === "threshold-gradient") && (
                    <div className="space-y-1.5">
                      <div className="flex gap-1.5">
                        <select
                          className="h-7 flex-1 text-xs rounded border border-studio-border bg-studio-bg px-2"
                          value={marks.conditionalFormat?.thresholdBasis ?? "fixed"}
                          onChange={(e) =>
                            onMarksChange({
                              ...marks,
                              conditionalFormat: {
                                rule: marks.conditionalFormat?.rule ?? "threshold",
                                thresholds: marks.conditionalFormat?.thresholds,
                                colors: marks.conditionalFormat?.colors,
                                thresholdScope: marks.conditionalFormat?.thresholdScope,
                                thresholdCompare: marks.conditionalFormat?.thresholdCompare,
                                thresholdBasis: e.target.value as ThresholdBasis,
                              },
                            })
                          }
                        >
                          <option value="fixed">Fixed value…</option>
                          <option value="avg">Average</option>
                          <option value="sum">Sum</option>
                          <option value="min">Min</option>
                          <option value="max">Max</option>
                          <option value="median">Median</option>
                        </select>
                        <select
                          className="h-7 w-28 text-xs rounded border border-studio-border bg-studio-bg px-2"
                          value={marks.conditionalFormat?.thresholdScope ?? "table"}
                          onChange={(e) =>
                            onMarksChange({
                              ...marks,
                              conditionalFormat: {
                                ...marks.conditionalFormat,
                                rule: marks.conditionalFormat?.rule ?? "threshold",
                                thresholdScope: e.target.value as ThresholdScope,
                              },
                            })
                          }
                        >
                          <option value="table">of Values field</option>
                          <option value="column">of Column</option>
                          <option value="row">of Row</option>
                        </select>
                      </div>
                      {marks.conditionalFormat?.rule === "threshold" && (
                        <select
                          className="h-7 w-full text-xs rounded border border-studio-border bg-studio-bg px-2"
                          aria-label="A cell exactly on the threshold"
                          value={marks.conditionalFormat?.thresholdCompare ?? "at-least"}
                          onChange={(e) =>
                            onMarksChange({
                              ...marks,
                              conditionalFormat: {
                                ...marks.conditionalFormat,
                                rule: "threshold",
                                thresholdCompare: e.target.value === "above" ? "above" : "at-least",
                              },
                            })
                          }
                        >
                          <option value="at-least">A cell on the threshold counts as over it (at least)</option>
                          <option value="above">Only cells strictly above it count (greater than)</option>
                        </select>
                      )}
                      {(marks.conditionalFormat?.thresholdBasis ?? "fixed") === "fixed" && (
                        <Input
                          className="h-7 text-xs"
                          type="number"
                          placeholder="Threshold (e.g. 0)"
                          value={marks.conditionalFormat?.thresholds?.[0] ?? ""}
                          onChange={(e) =>
                            onMarksChange({
                              ...marks,
                              conditionalFormat: {
                                ...marks.conditionalFormat,
                                rule: marks.conditionalFormat?.rule ?? "threshold",
                                thresholds: [Number(e.target.value)],
                              },
                            })
                          }
                        />
                      )}
                      {(marks.conditionalFormat?.thresholdBasis ?? "fixed") !== "fixed" && (
                        <p className="text-[9px] text-muted-foreground/60">
                          {(marks.conditionalFormat?.thresholdScope ?? "table") === "table"
                            ? `Every cell is compared against the ${marks.conditionalFormat?.thresholdBasis} of the whole Values field, e.g. "above the average Life Expectancy overall".`
                            : `Each cell is compared against the ${marks.conditionalFormat?.thresholdBasis} of its own ${marks.conditionalFormat?.thresholdScope}, useful when columns/rows are on different scales (e.g. a matrix pivoted by Year).`}
                        </p>
                      )}
                    </div>
                  )}
                  {marks.conditionalFormat?.rule === "threshold-gradient" && (
                    <p className="text-[9px] text-muted-foreground/60 mt-1.5">
                      Only cells above the threshold get shaded, from light to dark as the value approaches the column max.
                    </p>
                  )}
                  <p className="text-[9px] text-muted-foreground/60 mt-1.5">
                    Blank/missing cells are never formatted.
                  </p>
                </Section>
              )}

              {(chartType === "scatter" || chartType === "scatter-plot") && (
                <>
                  <Section title={`Cluster Analysis ${marks.clusterK ? `(k=${marks.clusterK})` : "(off)"}`}>
                    <Slider
                      value={[marks.clusterK ?? 0]}
                      onValueChange={([v]) => onMarksChange({ ...marks, clusterK: v })}
                      min={0}
                      max={6}
                    />
                    <p className="text-[9px] text-muted-foreground/60 mt-1.5">
                      Groups points by x/y into k clusters (k-means), overriding Color. 0 = off.
                    </p>
                    {(marks.clusterK ?? 0) > 1 && (
                      <div className="flex items-center mt-2">
                        <Checkbox
                          checked={marks.showClusterCentroids ?? false}
                          onCheckedChange={(c) => onMarksChange({ ...marks, showClusterCentroids: !!c })}
                        />
                        <span className="text-xs ml-2">Show cluster centroids</span>
                      </div>
                    )}
                  </Section>
                  <Section title={`Outlier Detection ${marks.outlierStdev ? `(±${marks.outlierStdev}σ)` : "(off)"}`}>
                    <Slider
                      value={[marks.outlierStdev ?? 0]}
                      onValueChange={([v]) => onMarksChange({ ...marks, outlierStdev: v })}
                      min={0}
                      max={5}
                      step={0.5}
                    />
                    <p className="text-[9px] text-muted-foreground/60 mt-1.5">
                      Rings + labels points more than N standard deviations from the mean. 0 = off.
                    </p>
                  </Section>
                </>
              )}

              {chartType === "line" && (
                <Section title="Trend / Forecast">
                  <div className="flex items-center mb-1.5">
                    <Checkbox
                      checked={marks.trendLine ?? false}
                      onCheckedChange={(c) => onMarksChange({ ...marks, trendLine: !!c })}
                    />
                    <span className="text-xs ml-2">Trend line</span>
                  </div>
                  {marks.trendLine && (
                    <Select
                      value={marks.trendLineModel ?? "linear"}
                      onValueChange={(value) => onMarksChange({ ...marks, trendLineModel: value as MarksConfig["trendLineModel"] })}
                    >
                      <SelectTrigger className="h-7 w-full text-xs mb-2">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="linear">Linear</SelectItem>
                        <SelectItem value="polynomial2">Polynomial (degree 2)</SelectItem>
                        <SelectItem value="polynomial3">Polynomial (degree 3)</SelectItem>
                        <SelectItem value="polynomial4">Polynomial (degree 4)</SelectItem>
                        <SelectItem value="polynomial5">Polynomial (degree 5)</SelectItem>
                        <SelectItem value="polynomial6">Polynomial (degree 6)</SelectItem>
                        <SelectItem value="exponential">Exponential</SelectItem>
                        <SelectItem value="logarithmic">Logarithmic</SelectItem>
                        <SelectItem value="power">Power</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                  <TrendExtras marks={marks} onMarksChange={onMarksChange} />
                  <div className="mb-2">
                    <label className="text-[10px] text-muted-foreground mb-1 block">
                      Moving average {marks.movingAverageWindow ? `(${marks.movingAverageWindow}-pt)` : "(off)"}
                    </label>
                    <Slider
                      value={[marks.movingAverageWindow ?? 0]}
                      onValueChange={([v]) => onMarksChange({ ...marks, movingAverageWindow: v })}
                      min={0}
                      max={12}
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-muted-foreground mb-1 block">
                      Forecast periods {marks.forecastPeriods ? `(${marks.forecastPeriods})` : "(off)"}
                    </label>
                    <Slider
                      value={[marks.forecastPeriods ?? 0]}
                      onValueChange={([v]) => onMarksChange({ ...marks, forecastPeriods: v })}
                      min={0}
                      max={12}
                    />
                  </div>
                  {(marks.forecastPeriods ?? 0) > 0 && (
                    <div className="grid grid-cols-2 gap-1.5 mt-1.5">
                      <Select
                        value={marks.forecastModel ?? "linear"}
                        onValueChange={(value) => onMarksChange({ ...marks, forecastModel: value as MarksConfig["forecastModel"] })}
                      >
                        <SelectTrigger className="h-7 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="linear">Linear</SelectItem>
                          <SelectItem value="exponential-smoothing">Exp. smoothing</SelectItem>
                          <SelectItem value="moving-average">Moving average</SelectItem>
                        </SelectContent>
                      </Select>
                      <Select
                        value={String(marks.forecastConfidence ?? 1)}
                        onValueChange={(value) => onMarksChange({ ...marks, forecastConfidence: Number(value) })}
                      >
                        <SelectTrigger className="h-7 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="1">±1σ (~68%)</SelectItem>
                          <SelectItem value="1.5">±1.5σ (~87%)</SelectItem>
                          <SelectItem value="2">±2σ (~95%)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </Section>
              )}
            </Group>
          )}

          {extra && <Group title="On the page" defaultOpen={false}>{extra}</Group>}

          {/* ── Advanced — error bars, missing values, sparklines, outlines, badge, animation, format painter ── */}
          <Group key={chartType} title={OBJECT_WIDGET_TYPES.has(chartType) || chartType === "button" ? "Settings" : "Advanced"} defaultOpen={OBJECT_WIDGET_TYPES.has(chartType) || chartType === "button"}>
            <FormatPainterButtons marks={marks} customPalette={customPalette} onMarksChange={onMarksChange} onPaletteChange={onPaletteChange} />
            <ChartExtras chartType={chartType} marks={marks} onMarksChange={onMarksChange} parameters={parameters} />
          </Group>

          {/* ── Actions & Filters — bookmarks, slicer style, URL actions, legacy segment/region filters ── */}
          <Group title="Actions & Filters" defaultOpen={false}>
              {chartType === "button" && (
                <Section title="Bookmark">
                  <Select
                    value={marks.buttonBookmarkId ?? NO_BOOKMARK}
                    onValueChange={(value) => onMarksChange({ ...marks, buttonBookmarkId: value === NO_BOOKMARK ? undefined : value })}
                  >
                    <SelectTrigger className="h-7 w-full text-xs">
                      <SelectValue placeholder="Choose a bookmark…" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_BOOKMARK}>Choose a bookmark…</SelectItem>
                      {bookmarks.map((b) => (
                        <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {bookmarks.length === 0 && (
                    <p className="text-[9px] text-muted-foreground/60 mt-1.5">
                      Capture a bookmark first (Bookmarks panel, bottom-right).
                    </p>
                  )}
                </Section>
              )}

              {chartType === "slicer" && (
                <Section title="Slicer Style">
                  <Select value={marks.slicerStyle ?? "list"} onValueChange={(s) => onMarksChange({ ...marks, slicerStyle: s as MarksConfig["slicerStyle"] })}>
                    <SelectTrigger className="h-7 w-full text-xs" aria-label="Slicer style">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SLICER_STYLES.map((s) => (
                        <SelectItem key={s.id} value={s.id}>{s.label}: {s.hint}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-[9px] text-muted-foreground/60 mt-1.5">
                    A measure on Columns switches this to a numeric range slider automatically.
                  </p>
                  <label className="flex items-center gap-1.5 text-[10px] mt-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={marks.slicerRelevantOnly ?? false}
                      onChange={(e) => onMarksChange({ ...marks, slicerRelevantOnly: e.target.checked })}
                    />
                    Only values left by the other filters
                  </label>
                  <SlicerSettings marks={marks} onMarksChange={onMarksChange} />
                </Section>
              )}

              {chartType !== "slicer" && (
                <Section title="URL Action">
                  <Input
                    className="h-7 text-xs font-mono"
                    placeholder="https://example.com/{field}"
                    value={marks.urlAction ?? ""}
                    onChange={(e) => onMarksChange({ ...marks, urlAction: e.target.value || undefined })}
                  />
                  <p className="text-[9px] text-muted-foreground/60 mt-1.5">
                    {"{field}"} is replaced with the clicked mark&apos;s value. Opens in a new tab instead of cross-filtering.
                  </p>
                </Section>
              )}

              {segmentEntries.length > 0 && (
                <Section title="Segment Filter">
                  <div className="space-y-1">
                    {segmentEntries.map(([key, checked]) => (
                      <div key={key} className="flex items-center gap-2">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(c) =>
                            onFiltersChange({
                              ...filters,
                              segments: { ...filters.segments, [key]: !!c },
                            })
                          }
                        />
                        <span className="text-xs">{key}</span>
                      </div>
                    ))}
                  </div>
                </Section>
              )}

              {regionEntries.length > 0 && (
                <Section title="Region Filter">
                  <div className="space-y-1">
                    {regionEntries.map(([key, checked]) => (
                      <div key={key} className="flex items-center gap-2">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(c) =>
                            onFiltersChange({
                              ...filters,
                              regions: { ...filters.regions, [key]: !!c },
                            })
                          }
                        />
                        <span className="text-xs">{key}</span>
                      </div>
                    ))}
                  </div>
                </Section>
              )}
            </Group>
        </div>
      </ScrollArea>
    </aside>
  );
}
