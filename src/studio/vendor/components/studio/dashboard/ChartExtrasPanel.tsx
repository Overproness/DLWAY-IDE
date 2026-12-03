// dashboard/ChartExtrasPanel.tsx
// The settings of the Marks panel that do not belong to one chart type's own section: error bars, missing values and the date axis of a line, sparklines in a
// table, grouped axis labels, outlines and glow on marks, the null badge, labels that drop away when small, the entrance animation, and the format painter.
import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { CellRulesEditor } from "./CellRulesEditor";
import { WorkflowSettings } from "./WorkflowSettings";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Paintbrush } from "lucide-react";
import type { ChartType, DashboardParameter, MarksConfig } from "./types";
import type { ErrorBarKind } from "./chartGenerators/shared/errorBars";
import { SPARKLINE_KINDS, type SparklineKind } from "./chartGenerators/shared/sparkline";
import { ERROR_BAR_TYPES } from "./chartGenerators/overlays";
import { MAP_LAYERS, parseGeoJson, type MapLayer } from "./chartGenerators/extra/maps";
import { copyFormat, getPaintedFormat, pasteFormat, setPaintedFormat, subscribePaintedFormat } from "./formatPainter";

export const ERROR_BAR_KINDS: { id: ErrorBarKind; label: string; unit?: string; hint: string }[] = [
  { id: "stdev", label: "Standard deviation", unit: "×", hint: "How far the rows behind each mark spread" },
  { id: "stderr", label: "Standard error", unit: "×", hint: "How uncertain the mean of those rows is" },
  { id: "ci", label: "Confidence interval", unit: "level %", hint: "A range the mean falls in with this confidence" },
  { id: "percent", label: "Percentage", unit: "%", hint: "A percentage of each value" },
  { id: "fixed", label: "Fixed amount", unit: "±", hint: "The same amount either side of every value" },
];

const hasChartFrame = (type: string) => ["column", "bar", "count-plot", "clustered-column", "clustered-bar", "stacked-column", "stacked-bar-100", "stacked-column-100", "waterfall", "stacked-area", "lollipop", "dumbbell", "candlestick", "ohlc"].includes(type);

function Row({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border-t border-studio-border pt-4">
      <label className="text-[10px] text-muted-foreground mb-2 block uppercase tracking-wider">{title}</label>
      {children}
    </div>
  );
}

/** Copy and paste a visual's looks. */
export function FormatPainterButtons({ marks, customPalette, onMarksChange, onPaletteChange }: { marks: MarksConfig; customPalette?: string[]; onMarksChange: (m: MarksConfig) => void; onPaletteChange: (p: string[] | undefined) => void }) {
  const painted = useSyncExternalStore(subscribePaintedFormat, getPaintedFormat, () => null);
  return (
    <div className="flex gap-1.5">
      <Button size="sm" variant="outline" className="h-6 text-[10px] flex-1 gap-1 px-1.5" title="Copy this visual's look: colours, fonts, labels and number format" onClick={() => setPaintedFormat(copyFormat(marks, customPalette))}>
        <Paintbrush className="h-3 w-3" /> Copy format
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="h-6 text-[10px] flex-1 px-1.5"
        disabled={!painted}
        title="Give this visual the copied look; what it shows is left alone"
        onClick={() => {
          if (!painted) return;
          onMarksChange(pasteFormat(marks, painted));
          onPaletteChange(painted.customPalette);
        }}
      >
        Paste format
      </Button>
    </div>
  );
}

/** Error bars on a column, bar or line chart. */
function ErrorBars({ marks, onMarksChange, chartType }: { marks: MarksConfig; onMarksChange: (m: MarksConfig) => void; chartType: ChartType }) {
  const spec = marks.errorBars;
  const kind = ERROR_BAR_KINDS.find((k) => k.id === spec?.kind);
  const set = (patch: Partial<NonNullable<MarksConfig["errorBars"]>>) => onMarksChange({ ...marks, errorBars: { kind: "stdev", ...spec, ...patch } });
  return (
    <Row title="Error Bars">
      <Select value={spec?.kind ?? "off"} onValueChange={(v) => onMarksChange({ ...marks, errorBars: v === "off" ? undefined : { ...spec, kind: v as ErrorBarKind, value: undefined } })}>
        <SelectTrigger className="h-7 text-xs" aria-label="Error bars">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="off">Off</SelectItem>
          {ERROR_BAR_KINDS.map((k) => (
            <SelectItem key={k.id} value={k.id}>{k.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {spec && kind && (
        <div className="mt-1.5 space-y-1.5">
          <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <span className="w-14">{kind.unit}</span>
            <Input
              className="h-7 text-xs"
              type="number"
              step="any"
              placeholder={spec.kind === "ci" ? "95" : spec.kind === "fixed" || spec.kind === "percent" ? "10" : "1"}
              value={spec.kind === "ci" ? (spec.confidence !== undefined ? spec.confidence * 100 : "") : (spec.value ?? "")}
              onChange={(e) => {
                const v = e.target.value === "" ? undefined : Number(e.target.value);
                if (spec.kind === "ci") set({ confidence: v === undefined ? undefined : Math.min(99.9, Math.max(50, v)) / 100 });
                else set({ value: v });
              }}
            />
          </label>
          {chartType === "line" && (
            <div className="flex gap-1">
              {(["bars", "band"] as const).map((s) => (
                <Button key={s} size="sm" variant={(spec.style ?? "bars") === s ? "default" : "outline"} className="h-6 text-[10px] flex-1 px-1" onClick={() => set({ style: s })}>
                  {s === "bars" ? "Bars" : "Band"}
                </Button>
              ))}
            </div>
          )}
          <p className="text-[9px] text-muted-foreground/60">{kind.hint}.{["stdev", "stderr", "ci"].includes(spec.kind) ? " Needs the dimension on Columns; drawn around each mark." : ""}</p>
        </div>
      )}
    </Row>
  );
}

/** The settings that go with the chart type being edited. */
export function ChartExtras({ chartType, marks, onMarksChange, parameters }: { chartType: ChartType; marks: MarksConfig; onMarksChange: (m: MarksConfig) => void; parameters?: DashboardParameter[] }) {
  return (
    <>
      <ObjectSettings chartType={chartType} marks={marks} onMarksChange={onMarksChange} parameters={parameters} />
      <MapSettings chartType={chartType} marks={marks} onMarksChange={onMarksChange} />

      {ERROR_BAR_TYPES[chartType] && <ErrorBars marks={marks} onMarksChange={onMarksChange} chartType={chartType} />}

      {chartType === "line" && (
        <>
          <Row title="Missing Values">
            <Select value={marks.missingValues ?? "zero"} onValueChange={(v) => onMarksChange({ ...marks, missingValues: v as MarksConfig["missingValues"] })}>
              <SelectTrigger className="h-7 text-xs" aria-label="Missing values">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="zero">Show as zero</SelectItem>
                <SelectItem value="gap">Leave a gap in the line</SelectItem>
                <SelectItem value="connect">Connect the points either side</SelectItem>
              </SelectContent>
            </Select>
          </Row>
          <Row title="Horizontal Axis">
            <Select value={marks.xAxisMode ?? "categorical"} onValueChange={(v) => onMarksChange({ ...marks, xAxisMode: v as MarksConfig["xAxisMode"] })}>
              <SelectTrigger className="h-7 text-xs" aria-label="Horizontal axis">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="categorical">Categories, evenly spaced</SelectItem>
                <SelectItem value="continuous">Continuous time (by date)</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-[9px] text-muted-foreground/60 mt-1">Continuous needs every label to be a date; otherwise the points stay evenly spaced.</p>
          </Row>
        </>
      )}

      {chartType === "line" && (
        <Row title="Anomalies">
          <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Checkbox checked={marks.showAnomalies ?? false} onCheckedChange={(c) => onMarksChange({ ...marks, showAnomalies: !!c })} aria-label="Mark anomalies" />
            Ring the points that stand out and count the months with no data
          </label>
          <p className="text-[9px] text-muted-foreground/60 mt-1">A point is compared with the ones before it; hover a ringed point for the reason.</p>
        </Row>
      )}

      {chartType === "decomposition-tree" && (
        <Row title="Split">
          <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Checkbox checked={marks.aiSplit ?? false} onCheckedChange={(c) => onMarksChange({ ...marks, aiSplit: !!c })} aria-label="Choose the split by itself" />
            Choose the field to split by at each level (the one that explains most)
          </label>
        </Row>
      )}

      {(chartType === "table" || chartType === "matrix") && (
        <Row title="Cell rules">
          <CellRulesEditor rules={marks.cellRules ?? []} onChange={(rules) => onMarksChange({ ...marks, cellRules: rules.length > 0 ? rules : undefined })} />
        </Row>
      )}

      {(chartType === "table" || chartType === "matrix") && (
        <Row title="Sparklines">
          <div className="flex gap-1">
            {SPARKLINE_KINDS.map((k) => (
              <Button key={k.id} size="sm" variant={(marks.sparklines ?? "none") === k.id ? "default" : "outline"} className="h-6 text-[10px] flex-1 px-1" onClick={() => onMarksChange({ ...marks, sparklines: k.id as SparklineKind })}>
                {k.label}
              </Button>
            ))}
          </div>
          <p className="text-[9px] text-muted-foreground/60 mt-1">A mini chart at the end of each row over its values, in the order the columns are shown.</p>
        </Row>
      )}

      {hasChartFrame(chartType) && (
        <Row title="Axis Labels">
          <Select value={marks.axisLabelMode ?? "flat"} onValueChange={(v) => onMarksChange({ ...marks, axisLabelMode: v as MarksConfig["axisLabelMode"] })}>
            <SelectTrigger className="h-7 text-xs" aria-label="Axis labels">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="flat">One label per mark</SelectItem>
              <SelectItem value="grouped">Grouped by level (East › Technology)</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-[9px] text-muted-foreground/60 mt-1">A category made of levels joined with “ › ” (a calculated field can join two fields) is drawn with the outer level once under its marks.</p>
        </Row>
      )}

      <Row title="Mark Outline & Glow">
        <div className="space-y-2">
          <div>
            <label className="text-[10px] text-muted-foreground mb-1 block">Outline {marks.markBorder?.width ? `(${marks.markBorder.width}px)` : "(off)"}</label>
            <div className="flex items-center gap-2">
              <Slider className="flex-1" value={[marks.markBorder?.width ?? 0]} min={0} max={4} step={0.5} onValueChange={([v]) => onMarksChange({ ...marks, markBorder: v > 0 ? { color: marks.markBorder?.color, width: v } : undefined })} />
              <Input className="h-7 w-24 text-[10px] font-mono" placeholder="#ffffff" value={marks.markBorder?.color ?? ""} disabled={!marks.markBorder} onChange={(e) => onMarksChange({ ...marks, markBorder: marks.markBorder ? { ...marks.markBorder, color: e.target.value || undefined } : undefined })} />
            </div>
          </div>
          <div>
            <label className="text-[10px] text-muted-foreground mb-1 block">Glow {marks.markHalo?.radius ? `(${marks.markHalo.radius}px)` : "(off)"}</label>
            <div className="flex items-center gap-2">
              <Slider className="flex-1" value={[marks.markHalo?.radius ?? 0]} min={0} max={12} step={1} onValueChange={([v]) => onMarksChange({ ...marks, markHalo: v > 0 ? { color: marks.markHalo?.color, radius: v } : undefined })} />
              <Input className="h-7 w-24 text-[10px] font-mono" placeholder="#6366f1" value={marks.markHalo?.color ?? ""} disabled={!marks.markHalo} onChange={(e) => onMarksChange({ ...marks, markHalo: marks.markHalo ? { ...marks.markHalo, color: e.target.value || undefined } : undefined })} />
            </div>
          </div>
        </div>
      </Row>

      <Row title="Behaviour">
        {([
          ["showNullBadge", "Badge counting empty values", true],
          ["autoHideLabels", "Hide data labels when the visual is small", true],
          ["animate", "Animate the marks when drawn", false],
          ["showEmptyCategories", "Draw categories the data has elsewhere as zero", false],
        ] as const).map(([key, label, on]) => (
          <div key={key} className="flex items-center mb-1.5">
            <Checkbox checked={marks[key] ?? on} onCheckedChange={(c) => onMarksChange({ ...marks, [key]: !!c })} />
            <span className="text-xs ml-2">{label}</span>
          </div>
        ))}
      </Row>
    </>
  );
}

/** Extras of a trend line: carry it past either end, hold its intercept, write the equation and R², one per series. */
export function TrendExtras({ marks, onMarksChange }: { marks: MarksConfig; onMarksChange: (m: MarksConfig) => void }) {
  if (!marks.trendLine) return null;
  return (
    <div className="space-y-1.5 mb-2">
      <div className="grid grid-cols-2 gap-1.5">
        <label className="text-[10px] text-muted-foreground">
          Forward
          <Input className="mt-0.5 h-7 text-xs" type="number" min={0} max={24} placeholder="0" value={marks.trendLineForward ?? ""} onChange={(e) => onMarksChange({ ...marks, trendLineForward: e.target.value === "" ? undefined : Math.max(0, Math.round(Number(e.target.value))) })} />
        </label>
        <label className="text-[10px] text-muted-foreground">
          Backward
          <Input className="mt-0.5 h-7 text-xs" type="number" min={0} max={24} placeholder="0" value={marks.trendLineBackward ?? ""} onChange={(e) => onMarksChange({ ...marks, trendLineBackward: e.target.value === "" ? undefined : Math.max(0, Math.round(Number(e.target.value))) })} />
        </label>
      </div>
      <label className="text-[10px] text-muted-foreground block">
        Set intercept (value at x = 0)
        <Input className="mt-0.5 h-7 text-xs" type="number" step="any" placeholder="Calculated" value={marks.trendLineIntercept ?? ""} onChange={(e) => onMarksChange({ ...marks, trendLineIntercept: e.target.value === "" ? undefined : Number(e.target.value) })} />
      </label>
      {([
        ["trendLineEquation", "Show equation on chart"],
        ["trendLineR2", "Show R² on chart"],
        ["trendPerSeries", "A trend line for every series"],
      ] as const).map(([key, label]) => (
        <div key={key} className="flex items-center">
          <Checkbox checked={marks[key] ?? false} onCheckedChange={(c) => onMarksChange({ ...marks, [key]: !!c })} />
          <span className="text-xs ml-2">{label}</span>
        </div>
      ))}
    </div>
  );
}

const MAP_TYPES = new Set(["density-map", "flow-map", "layered-map"]);
const MAX_FILE_BYTES = 5_000_000;

/** Read a picked file as text or as a data: URL, refusing one that is too large for a chart to carry. */
function readFile(file: File, as: "text" | "dataUrl", done: (result: string) => void, fail: (message: string) => void) {
  if (file.size > MAX_FILE_BYTES) return fail(`The file is ${(file.size / 1e6).toFixed(1)} MB; a map can carry up to ${MAX_FILE_BYTES / 1e6} MB.`);
  const reader = new FileReader();
  reader.onload = () => done(String(reader.result ?? ""));
  reader.onerror = () => fail("The file could not be read.");
  if (as === "text") reader.readAsText(file);
  else reader.readAsDataURL(file);
}

/** Settings of the map types: which layers, an outline behind them, polygons to fill, a picture under it all. */
export function MapSettings({ chartType, marks, onMarksChange }: { chartType: ChartType; marks: MarksConfig; onMarksChange: (m: MarksConfig) => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const shape = chartType === "shape-map";
  const layered = MAP_TYPES.has(chartType);
  if (!shape && !layered) return null;
  const parsed = (() => {
    if (!shape || !marks.customGeoJson) return null;
    try {
      const p = parseGeoJson(marks.customGeoJson, marks.shapeNameKey);
      return { count: p.features.length, simplified: p.simplified, error: null as string | null };
    } catch (e) {
      return { count: 0, simplified: 0, error: (e as Error).message };
    }
  })();
  const bg = marks.mapBackground;
  const setBg = (patch: Partial<NonNullable<MarksConfig["mapBackground"]>>) => onMarksChange({ ...marks, mapBackground: { url: "", bounds: [-180, -90, 180, 90], ...bg, ...patch } as NonNullable<MarksConfig["mapBackground"]> });
  const defaults: MapLayer[] = chartType === "density-map" ? ["density"] : chartType === "flow-map" ? ["flows", "symbols"] : ["symbols"];
  const layers = marks.mapLayers && marks.mapLayers.length > 0 ? marks.mapLayers : defaults;
  return (
    <Row title="Map">
      {layered && (
        <div className="space-y-1.5">
          {MAP_LAYERS.map((l) => (
            <div key={l.id} className="flex items-center">
              <Checkbox checked={layers.includes(l.id)} onCheckedChange={(c) => onMarksChange({ ...marks, mapLayers: c ? [...layers.filter((x) => x !== l.id), l.id] : layers.filter((x) => x !== l.id) })} />
              <span className="text-xs ml-2">{l.label}</span>
            </div>
          ))}
          <Select value={marks.geoScope ?? "none"} onValueChange={(v) => onMarksChange({ ...marks, geoScope: v === "none" ? undefined : (v as MarksConfig["geoScope"]) })}>
            <SelectTrigger className="h-7 text-xs" aria-label="Outline behind the layers">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">No outline</SelectItem>
              <SelectItem value="world">World outline</SelectItem>
              <SelectItem value="us-states">US states outline</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}

      {shape && (
        <div className="space-y-1.5">
          <label className="block text-[10px] text-muted-foreground">
            Polygons (GeoJSON file)
            <input
              type="file"
              accept=".json,.geojson,application/geo+json,application/json"
              className="mt-1 block w-full text-[10px]"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setProblem(null);
                readFile(file, "text", (text) => onMarksChange({ ...marks, customGeoJson: text }), setProblem);
              }}
            />
          </label>
          {parsed && !parsed.error && <p className="text-[9px] text-muted-foreground/70">{parsed.count} shapes loaded{parsed.simplified ? `; ${parsed.simplified} points left out to keep the map light` : ""}.</p>}
          {(parsed?.error || problem) && <p className="text-[9px] text-destructive">{problem ?? parsed?.error}</p>}
          <Input className="h-7 text-xs" placeholder="Property holding the name (auto: name, id, code …)" value={marks.shapeNameKey ?? ""} onChange={(e) => onMarksChange({ ...marks, shapeNameKey: e.target.value || undefined })} />
          {marks.customGeoJson && (
            <Button size="sm" variant="outline" className="h-6 w-full text-[10px]" onClick={() => onMarksChange({ ...marks, customGeoJson: undefined })}>
              Remove the polygons
            </Button>
          )}
        </div>
      )}

      <div className="mt-2 space-y-1.5">
        <label className="block text-[10px] text-muted-foreground">
          Background picture
          <input
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
            className="mt-1 block w-full text-[10px]"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setProblem(null);
              readFile(file, "dataUrl", (url) => setBg({ url }), setProblem);
            }}
          />
        </label>
        {bg?.url && (
          <>
            <div className="grid grid-cols-2 gap-1.5">
              {(["West", "South", "East", "North"] as const).map((label, i) => (
                <label key={label} className="text-[9px] text-muted-foreground">
                  {label} ({i % 2 === 0 ? "longitude" : "latitude"})
                  <Input className="mt-0.5 h-7 text-xs" type="number" step="any" value={bg.bounds[i]} onChange={(e) => { const bounds = [...bg.bounds] as [number, number, number, number]; bounds[i] = Number(e.target.value); setBg({ bounds }); }} />
                </label>
              ))}
            </div>
            <Slider value={[Math.round((bg.opacity ?? 0.6) * 100)]} min={10} max={100} onValueChange={([v]) => setBg({ opacity: v / 100 })} />
            <Button size="sm" variant="outline" className="h-6 w-full text-[10px]" onClick={() => onMarksChange({ ...marks, mapBackground: undefined })}>
              Remove the picture
            </Button>
          </>
        )}
      </div>
    </Row>
  );
}

/** The settings of a slicer beyond its style: how picks work, which values it offers, what it shows for the ones the other filters leave out, and where it stays in step. */
export function SlicerSettings({ marks, onMarksChange }: { marks: MarksConfig; onMarksChange: (m: MarksConfig) => void }) {
  const flag = (key: "slicerSingle" | "slicerSelectAll" | "slicerWildcard" | "slicerStates", label: string) => (
    <label key={key} className="flex items-center gap-1.5 text-[10px] mt-1.5 cursor-pointer">
      <input type="checkbox" checked={!!marks[key]} onChange={(e) => onMarksChange({ ...marks, [key]: e.target.checked || undefined })} />
      {label}
    </label>
  );
  return (
    <div className="mt-1">
      {flag("slicerSingle", "Single value (picking another replaces it)")}
      {flag("slicerSelectAll", "A Select all box")}
      {flag("slicerWildcard", "Search with a pattern (* and ?)")}
      {flag("slicerStates", "Show every value, greyed when the other filters leave it out")}
      <label className="block text-[10px] text-muted-foreground mt-2">
        Offer only these values (one per line, in this order)
        <textarea
          className="mt-1 w-full rounded border border-studio-border bg-studio-bg p-1.5 text-xs"
          rows={3}
          value={(marks.slicerCustomList ?? []).join("\n")}
          onChange={(e) => onMarksChange({ ...marks, slicerCustomList: e.target.value.split("\n").map((v) => v.trim()).filter(Boolean) })}
        />
      </label>
      <label className="block text-[10px] text-muted-foreground mt-2">
        Keep in step with slicers of this group name (on any page)
        <Input className="mt-1 h-7 text-xs" placeholder="e.g. Region" value={marks.slicerSyncGroup ?? ""} onChange={(e) => onMarksChange({ ...marks, slicerSyncGroup: e.target.value || undefined })} />
      </label>
    </div>
  );
}

/** What an object on the page says or shows: the words of a text box, a picture, a shape, a web address, a container's layout, a button's action, a download button's label. */
export function ObjectSettings({ chartType, marks, onMarksChange, parameters = [] }: { chartType: ChartType; marks: MarksConfig; onMarksChange: (m: MarksConfig) => void; parameters?: DashboardParameter[] }) {
  const [problem, setProblem] = useState<string | null>(null);
  const field = "mt-0.5 h-7 text-xs";
  const flags = parameters.filter((p) => p.kind === "boolean");
  if (chartType === "container") {
    return (
      <Row title="Container">
        <div className="grid grid-cols-3 gap-1.5 text-[10px] text-muted-foreground">
          <label>
            Direction
            <select className="mt-0.5 h-7 w-full rounded border border-studio-border bg-studio-bg px-1 text-xs" value={marks.containerDirection ?? "horizontal"} onChange={(e) => onMarksChange({ ...marks, containerDirection: e.target.value as "horizontal" | "vertical" })}>
              <option value="horizontal">Row</option>
              <option value="vertical">Column</option>
            </select>
          </label>
          <label>
            Gap
            <Input className={field} type="number" min={0} value={marks.containerGap ?? 8} onChange={(e) => onMarksChange({ ...marks, containerGap: Math.max(0, Number(e.target.value) || 0) })} />
          </label>
          <label>
            Padding
            <Input className={field} type="number" min={0} value={marks.containerPadding ?? 8} onChange={(e) => onMarksChange({ ...marks, containerPadding: Math.max(0, Number(e.target.value) || 0) })} />
          </label>
        </div>
        <p className="mt-1 text-[9px] text-muted-foreground/60">The visuals in it share its width (or height) evenly and are laid out again whenever it changes. Drag a visual in or out to change what it holds.</p>
      </Row>
    );
  }
  if (chartType === "textbox") {
    return (
      <Row title="Text">
        <textarea className="w-full rounded border border-studio-border bg-studio-bg p-1.5 text-xs" rows={4} aria-label="Text" placeholder="Words. {Parameter name} quotes a parameter; {=SUM([sales])} a number from the data." value={marks.text ?? ""} onChange={(e) => onMarksChange({ ...marks, text: e.target.value })} />
        <div className="mt-1.5 grid grid-cols-3 gap-1.5 text-[10px] text-muted-foreground">
          <label>
            Size
            <Input className={field} type="number" min={8} max={96} value={marks.textSize ?? 14} onChange={(e) => onMarksChange({ ...marks, textSize: Math.max(8, Number(e.target.value) || 14) })} />
          </label>
          <label>
            Align
            <select className="mt-0.5 h-7 w-full rounded border border-studio-border bg-studio-bg px-1 text-xs" value={marks.textAlign ?? "left"} onChange={(e) => onMarksChange({ ...marks, textAlign: e.target.value as "left" | "center" | "right" })}>
              <option value="left">Left</option>
              <option value="center">Centre</option>
              <option value="right">Right</option>
            </select>
          </label>
          <label>
            Colour
            <Input className={`${field} font-mono`} placeholder="#hex" value={marks.textColor ?? ""} onChange={(e) => onMarksChange({ ...marks, textColor: e.target.value || undefined })} />
          </label>
        </div>
        <label className="mt-1.5 flex items-center gap-1.5 text-[11px]">
          <input type="checkbox" checked={!!marks.textBold} onChange={(e) => onMarksChange({ ...marks, textBold: e.target.checked || undefined })} /> Bold
        </label>
      </Row>
    );
  }
  if (chartType === "image") {
    return (
      <Row title="Image">
        <Input className={field} placeholder="https:// address" aria-label="Image address" value={marks.imageUrl?.startsWith("data:") ? "" : (marks.imageUrl ?? "")} onChange={(e) => onMarksChange({ ...marks, imageUrl: e.target.value || undefined })} />
        <label className="mt-1.5 block text-[10px] text-muted-foreground">
          …or an image file
          <input
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
            className="mt-1 block w-full text-[10px]"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setProblem(null);
              readFile(file, "dataUrl", (url) => onMarksChange({ ...marks, imageUrl: url }), setProblem);
            }}
          />
        </label>
        {problem && <p className="mt-1 text-[9px] text-destructive">{problem}</p>}
        <div className="mt-1.5 grid grid-cols-2 gap-1.5 text-[10px] text-muted-foreground">
          <label>
            Fit
            <select className="mt-0.5 h-7 w-full rounded border border-studio-border bg-studio-bg px-1 text-xs" value={marks.imageFit ?? "contain"} onChange={(e) => onMarksChange({ ...marks, imageFit: e.target.value as "contain" | "cover" | "fill" })}>
              <option value="contain">Whole picture</option>
              <option value="cover">Fill the box</option>
              <option value="fill">Stretch</option>
            </select>
          </label>
          <label>
            Describe it
            <Input className={field} value={marks.imageAlt ?? ""} onChange={(e) => onMarksChange({ ...marks, imageAlt: e.target.value || undefined })} />
          </label>
        </div>
      </Row>
    );
  }
  if (chartType === "shape") {
    return (
      <Row title="Shape">
        <select className="h-7 w-full rounded border border-studio-border bg-studio-bg px-1 text-xs" aria-label="Shape" value={marks.shapeKind ?? "rectangle"} onChange={(e) => onMarksChange({ ...marks, shapeKind: e.target.value as NonNullable<MarksConfig["shapeKind"]> })}>
          <option value="rectangle">Rectangle</option>
          <option value="ellipse">Ellipse</option>
          <option value="line">Line</option>
          <option value="arrow">Arrow</option>
        </select>
        <div className="mt-1.5 grid grid-cols-3 gap-1.5 text-[10px] text-muted-foreground">
          <label>
            Fill
            <Input className={`${field} font-mono`} placeholder="#hex" value={marks.shapeFill ?? ""} onChange={(e) => onMarksChange({ ...marks, shapeFill: e.target.value || undefined })} />
          </label>
          <label>
            Line
            <Input className={`${field} font-mono`} placeholder="#hex" value={marks.shapeStroke ?? ""} onChange={(e) => onMarksChange({ ...marks, shapeStroke: e.target.value || undefined })} />
          </label>
          <label>
            Width
            <Input className={field} type="number" min={0} max={20} value={marks.shapeStrokeWidth ?? 2} onChange={(e) => onMarksChange({ ...marks, shapeStrokeWidth: Math.max(0, Number(e.target.value) || 0) })} />
          </label>
        </div>
      </Row>
    );
  }
  if (chartType === "webpage") {
    return (
      <Row title="Web page">
        <Input className={field} placeholder="https://…" aria-label="Web address" value={marks.webUrl ?? ""} onChange={(e) => onMarksChange({ ...marks, webUrl: e.target.value || undefined })} />
        <p className="mt-1 text-[9px] text-muted-foreground/60">Only https addresses. The page runs in a frame that cannot reach the dashboard or its data; a site that forbids being framed shows nothing.</p>
      </Row>
    );
  }
  if (chartType === "navigator") {
    return (
      <Row title="Bookmark navigator">
        <Input className={field} placeholder="Bookmark group (all when empty)" value={marks.navigatorGroup ?? ""} onChange={(e) => onMarksChange({ ...marks, navigatorGroup: e.target.value || undefined })} />
        <p className="mt-1 text-[9px] text-muted-foreground/60">One button for each bookmark of the group; give a bookmark a group when you capture it.</p>
      </Row>
    );
  }
  if (chartType === "writeback") {
    const list = (text: string): string[] | undefined => {
      const items = text.split(",").map((s) => s.trim()).filter(Boolean);
      return items.length > 0 ? items : undefined;
    };
    return (
      <Row title="Write-back table">
        <Input className={field} placeholder="Key columns (comma separated)" aria-label="Key columns" value={(marks.writebackKeys ?? []).join(", ")} onChange={(e) => onMarksChange({ ...marks, writebackKeys: list(e.target.value) })} />
        <Input className={`${field} mt-1.5`} placeholder="Columns that can be edited" aria-label="Editable columns" value={(marks.writebackColumns ?? []).join(", ")} onChange={(e) => onMarksChange({ ...marks, writebackColumns: list(e.target.value) })} />
        <Input className={`${field} mt-1.5`} placeholder="Who may save: names or roles (anyone when empty)" aria-label="Who may save" value={(marks.writebackEditors ?? []).join(", ")} onChange={(e) => onMarksChange({ ...marks, writebackEditors: list(e.target.value) })} />
        <label className="mt-1.5 flex items-center gap-1.5 text-[11px]">
          <input type="checkbox" checked={!!marks.writebackNewRows} onChange={(e) => onMarksChange({ ...marks, writebackNewRows: e.target.checked || undefined })} /> Rows can be added
        </label>
        <p className="mt-1 text-[9px] text-muted-foreground/60">Saving writes a new version of the dataset the visual reads. The person and what changed go to the activity log, and a save is refused if someone saved a newer version first.</p>
      </Row>
    );
  }
  if (chartType === "download") {
    return (
      <Row title="Download button">
        <Input className={field} placeholder="Button label" value={marks.downloadLabel ?? ""} onChange={(e) => onMarksChange({ ...marks, downloadLabel: e.target.value || undefined })} />
        <p className="mt-1 text-[9px] text-muted-foreground/60">Choose the visual it saves under “On the page”.</p>
      </Row>
    );
  }
  if (chartType === "button") {
    return (
      <Row title="What the button does">
        <select className="h-7 w-full rounded border border-studio-border bg-studio-bg px-1 text-xs" aria-label="Button action" value={marks.buttonAction ?? "bookmark"} onChange={(e) => onMarksChange({ ...marks, buttonAction: e.target.value as "bookmark" | "toggle" | "workflow" })}>
          <option value="bookmark">Go to a bookmark</option>
          <option value="toggle">Show or hide: flip a true/false parameter</option>
          <option value="workflow">Run a workflow</option>
        </select>
        {marks.buttonAction === "workflow" && <WorkflowSettings marks={marks} onMarksChange={onMarksChange} parameters={parameters} />}
        {marks.buttonAction === "toggle" && (
          <select className="mt-1.5 h-7 w-full rounded border border-studio-border bg-studio-bg px-1 text-xs" aria-label="Parameter to flip" value={marks.buttonToggleParameterId ?? ""} onChange={(e) => onMarksChange({ ...marks, buttonToggleParameterId: e.target.value || undefined })}>
            <option value="">{flags.length === 0 ? "Make a true/false parameter first" : "Choose the parameter…"}</option>
            {flags.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        )}
      </Row>
    );
  }
  return null;
}
