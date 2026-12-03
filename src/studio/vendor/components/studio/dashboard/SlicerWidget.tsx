// dashboard/SlicerWidget.tsx
// A native (non-D3) filter control — Power BI's "Slicer" visual. Bind a dimension by dropping it on the Columns shelf for a list, tiles, a dropdown or a hierarchy, a measure for a
// numeric dual-handle range slider, or a date field for a timeline (drag over a time bar) or a relative-date picker. Selections filter every other widget on the page (see
// chartData.ts's effectiveConditionsFor). Single-select, a Select all box, wildcard search, a custom list and the states of each value (selected, possible, alternative,
// excluded) are settings of the slicer (see slicerModel.ts).
import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Slider } from "@/components/ui/slider";
import type { DashboardWidget } from "./types";
import { getDistinctValues } from "./filterEngine";
import { RELATIVE_PRESETS, offeredValues, rangeOfBars, selectAllToggle, timelineBars, togglePick, type Offered, type SlicerStyle } from "./slicerModel";

interface SlicerWidgetProps {
  widget: DashboardWidget;
  /** The rows the slicer takes its values from: every row, or only those the other filters leave. */
  records?: Record<string, unknown>[];
  /** The rows the other filters leave: with `slicerStates` on, a value found in `records` but not here is shown as excluded. */
  availableRecords?: Record<string, unknown>[];
  onSelectionChange: (values: (string | number)[]) => void;
  /** Changes other than the list of picked values: a date range, a relative window. */
  onPatch?: (patch: Partial<DashboardWidget>) => void;
}

const STATE_STYLE: Record<Offered["state"], string> = {
  selected: "bg-primary/15 border-primary/40 text-primary",
  possible: "border-studio-border text-foreground hover:bg-muted/50",
  alternative: "border-studio-border text-muted-foreground hover:bg-muted/50",
  excluded: "border-transparent text-muted-foreground/40 line-through",
};

export function SlicerWidget({ widget, records, availableRecords, onSelectionChange, onPatch }: SlicerWidgetProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const field = widget.shelves.columns[0];
  const style = (widget.marks.slicerStyle ?? "list") as SlicerStyle;
  const hierarchy = style === "hierarchy" && widget.shelves.columns.length > 1;
  const leaf = hierarchy ? widget.shelves.columns[widget.shelves.columns.length - 1] : field;
  const fieldId = leaf?.id;
  const isRange = field?.type === "measure";
  const selection = widget.sliceSelection ?? [];
  const single = !!widget.marks.slicerSingle;

  const values = useMemo(() => {
    if (!fieldId || !records || isRange) return [];
    return getDistinctValues(records, fieldId, 500);
  }, [fieldId, records, isRange]);

  const available = useMemo(() => {
    const source = widget.marks.slicerStates && availableRecords ? availableRecords : records;
    return new Set((fieldId && source ? getDistinctValues(source, fieldId, 500) : []).map(String));
  }, [widget.marks.slicerStates, availableRecords, records, fieldId]);

  const offered = useMemo(
    () => offeredValues(values, available, selection, { customList: widget.marks.slicerCustomList, query, wildcard: widget.marks.slicerWildcard, showExcluded: !!widget.marks.slicerStates }),
    [values, available, selection, widget.marks.slicerCustomList, widget.marks.slicerWildcard, widget.marks.slicerStates, query],
  );

  const range = useMemo(() => {
    if (!fieldId || !records || !isRange) return null;
    const nums = records.map((r) => Number(r[fieldId])).filter((n) => !isNaN(n));
    if (nums.length === 0) return null;
    const allIntegers = nums.every((n) => Number.isInteger(n));
    return { min: Math.min(...nums), max: Math.max(...nums), allIntegers };
  }, [fieldId, records, isRange]);

  const bars = useMemo(() => (style === "timeline" && fieldId && records ? timelineBars(records, fieldId) : []), [style, fieldId, records]);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragTo, setDragTo] = useState<number | null>(null);

  if (!field) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-muted-foreground gap-2 p-4 text-center">
        <p className="text-xs font-medium">Slicer</p>
        <p className="text-[11px] text-muted-foreground/70">Drop a dimension (list) or measure (range) on the Columns shelf to bind this slicer.</p>
      </div>
    );
  }

  const pick = (v: string | number) => onSelectionChange(togglePick(selection, v, single));
  const footer = (
    <div className="shrink-0 flex items-center justify-between px-2 py-1 border-t border-studio-border">
      <span className="text-[10px] text-muted-foreground">{selection.length > 0 ? `${selection.length} selected` : "All"}</span>
      <div className="flex gap-1">
        {!single && (
          <Button size="sm" variant="ghost" className="h-5 text-[10px] px-1.5" onClick={() => onSelectionChange(offered.filter((o) => o.state !== "excluded").map((o) => o.value))}>
            {query.trim() ? "Select matching" : "All"}
          </Button>
        )}
        <Button size="sm" variant="ghost" className="h-5 text-[10px] px-1.5" onClick={() => onSelectionChange([])}>
          Clear
        </Button>
      </div>
    </div>
  );
  const search = (
    <div className="shrink-0 flex items-center gap-1.5 px-2 py-1.5 border-b border-studio-border">
      <Search className="h-3 w-3 text-muted-foreground shrink-0" />
      <Input
        className="h-6 text-[11px] border-0 shadow-none focus-visible:ring-0 px-0"
        placeholder={widget.marks.slicerWildcard ? `Search ${field.name} (* and ? allowed)…` : `Search ${field.name}…`}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
    </div>
  );
  const empty = <div className="text-[10px] text-muted-foreground p-3 text-center w-full">{values.length === 0 ? "No data loaded yet." : "No matches."}</div>;

  // ── a numeric range ──
  if (isRange) {
    if (!range) {
      return <div className="h-full flex items-center justify-center text-[11px] text-muted-foreground/70 p-4 text-center">No numeric data loaded yet for {field.name}.</div>;
    }
    const [lo, hi] = selection.length === 2 ? (selection as number[]) : [range.min, range.max];
    const span = range.max - range.min;
    const step = range.allIntegers ? Math.max(1, Math.round(span / 100)) : span / 100 || 1;
    const fmt = (n: number) => (range.allIntegers ? Math.round(n).toLocaleString() : (Math.round(n * 100) / 100).toLocaleString());
    const clamp = (n: number) => Math.min(range.max, Math.max(range.min, n));
    return (
      <div className="h-full flex flex-col justify-center gap-3 p-4">
        <div className="text-[11px] font-medium text-center truncate" title={field.name}>{field.name}</div>
        <div className="flex items-center justify-between text-[9px] text-muted-foreground/60 px-0.5">
          <span>Min {fmt(range.min)}</span>
          <span>Max {fmt(range.max)}</span>
        </div>
        <Slider value={[lo, hi]} min={range.min} max={range.max} step={step} onValueChange={(v) => onSelectionChange(v)} className="[&_[role=slider]]:cursor-grab [&_[role=slider]]:active:cursor-grabbing" />
        <div className="flex items-center gap-1.5 justify-center">
          <Input type="number" className="h-6 w-20 text-[10px] text-center px-1" value={fmt(lo).replace(/,/g, "")} min={range.min} max={hi} step={step} onChange={(e) => { const v = Number(e.target.value); if (!isNaN(v)) onSelectionChange([clamp(Math.min(v, hi)), hi]); }} />
          <span className="text-[10px] text-muted-foreground shrink-0">to</span>
          <Input type="number" className="h-6 w-20 text-[10px] text-center px-1" value={fmt(hi).replace(/,/g, "")} min={lo} max={range.max} step={step} onChange={(e) => { const v = Number(e.target.value); if (!isNaN(v)) onSelectionChange([lo, clamp(Math.max(v, lo))]); }} />
        </div>
        <Button size="sm" variant="ghost" className="h-5 text-[10px] self-center" onClick={() => onSelectionChange([])}>Reset</Button>
      </div>
    );
  }

  // ── a timeline: drag over the bars ──
  if (style === "timeline") {
    const picked = widget.sliceRange;
    const max = Math.max(1, ...bars.map((b) => b.count));
    const inside = (i: number) => (dragTo !== null && dragFrom !== null ? i >= Math.min(dragFrom, dragTo) && i <= Math.max(dragFrom, dragTo) : !!picked && bars[i].to >= picked[0] && bars[i].from <= picked[1]);
    return (
      <div className="h-full flex flex-col" data-slicer="timeline">
        <div className="shrink-0 px-2 pt-1.5 text-[11px] font-medium truncate" title={field.name}>{field.name}</div>
        {bars.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-[11px] text-muted-foreground/70 p-3 text-center">No dates found in {field.name}.</div>
        ) : (
          <div
            className="flex-1 min-h-0 flex items-end gap-px px-2 pb-1 select-none touch-none"
            role="group"
            aria-label={`Time bar for ${field.name}`}
            onPointerUp={() => {
              if (dragFrom !== null && dragTo !== null) {
                const [lo, hi] = rangeOfBars(bars, dragFrom, dragTo);
                onPatch?.({ sliceRange: [lo, hi] });
              }
              setDragFrom(null);
              setDragTo(null);
            }}
            onPointerLeave={() => { setDragFrom(null); setDragTo(null); }}
          >
            {bars.map((b, i) => (
              <div
                key={b.from}
                className="flex-1 min-w-[2px] h-full flex items-end cursor-col-resize"
                title={`${b.label}: ${b.count}`}
                data-bar={b.label}
                onPointerDown={() => { setDragFrom(i); setDragTo(i); }}
                onPointerEnter={() => { if (dragFrom !== null) setDragTo(i); }}
              >
                <div className={`w-full rounded-t ${inside(i) ? "bg-primary" : "bg-muted-foreground/30"}`} style={{ height: `${Math.max(6, (b.count / max) * 100)}%` }} />
              </div>
            ))}
          </div>
        )}
        <div className="shrink-0 flex items-center justify-between px-2 py-1 border-t border-studio-border">
          <span className="text-[10px] text-muted-foreground">
            {picked ? `${new Date(picked[0] * 864e5).toISOString().slice(0, 10)} → ${new Date(picked[1] * 864e5).toISOString().slice(0, 10)}` : bars.length ? `${bars[0].label} → ${bars[bars.length - 1].label}` : "All"}
          </span>
          <Button size="sm" variant="ghost" className="h-5 text-[10px] px-1.5" onClick={() => onPatch?.({ sliceRange: undefined })}>Clear</Button>
        </div>
      </div>
    );
  }

  // ── a relative date: pick a window ──
  if (style === "relative") {
    const current = RELATIVE_PRESETS.find((p) => JSON.stringify(p.relative) === JSON.stringify(widget.sliceRelative));
    return (
      <div className="h-full flex flex-col" data-slicer="relative">
        <div className="shrink-0 px-2 pt-1.5 text-[11px] font-medium truncate" title={field.name}>{field.name}</div>
        <ScrollArea className="flex-1">
          <div className="p-1.5 flex flex-wrap gap-1.5">
            {RELATIVE_PRESETS.map((p) => (
              <button
                key={p.id}
                className={`px-2 py-1 text-[11px] rounded border transition-colors ${current?.id === p.id ? STATE_STYLE.selected : STATE_STYLE.possible}`}
                onClick={() => onPatch?.({ sliceRelative: current?.id === p.id ? undefined : p.relative })}
              >
                {p.label}
              </button>
            ))}
          </div>
        </ScrollArea>
        <div className="shrink-0 flex items-center justify-between px-2 py-1 border-t border-studio-border">
          <span className="text-[10px] text-muted-foreground">{current ? current.label : "All dates"}</span>
          <Button size="sm" variant="ghost" className="h-5 text-[10px] px-1.5" onClick={() => onPatch?.({ sliceRelative: undefined })}>Clear</Button>
        </div>
      </div>
    );
  }

  // ── a dropdown: one field that opens a list ──
  if (style === "dropdown") {
    return (
      <div className="h-full flex flex-col p-2 gap-1.5" data-slicer="dropdown">
        <div className="text-[11px] font-medium truncate" title={field.name}>{field.name}</div>
        <button className="h-7 w-full rounded border border-studio-border bg-studio-bg px-2 text-left text-xs truncate" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {selection.length === 0 ? "All" : selection.length === 1 ? String(selection[0]) : `${selection.length} selected`}
        </button>
        {open && (
          <div className="flex-1 min-h-0 flex flex-col rounded border border-studio-border bg-studio-panel">
            {search}
            {widget.marks.slicerSelectAll && !single && (
              <label className="flex items-center gap-2 px-2 py-1 text-xs border-b border-studio-border cursor-pointer">
                <Checkbox checked={offered.length > 0 && offered.filter((o) => o.state !== "excluded").every((o) => o.state === "selected")} onCheckedChange={() => onSelectionChange(selectAllToggle(offered, selection))} />
                Select all
              </label>
            )}
            <ScrollArea className="flex-1">
              {offered.map((o) => (
                <label key={String(o.value)} className={`flex items-center gap-2 px-2 py-1 text-xs cursor-pointer ${o.state === "excluded" ? "opacity-40" : ""}`}>
                  {single ? <input type="radio" name={`slicer-${widget.id}`} checked={o.state === "selected"} onChange={() => pick(o.value)} /> : <Checkbox checked={o.state === "selected"} onCheckedChange={() => pick(o.value)} />}
                  <span className="truncate">{String(o.value)}</span>
                </label>
              ))}
              {offered.length === 0 && empty}
            </ScrollArea>
          </div>
        )}
      </div>
    );
  }

  // ── tiles ──
  if (style === "tile") {
    return (
      <div className="h-full flex flex-col" data-slicer="tile">
        {search}
        <ScrollArea className="flex-1">
          <div className="p-1.5 flex flex-wrap gap-1.5">
            {offered.map((o) => (
              <button key={String(o.value)} disabled={o.state === "excluded"} data-state={o.state} className={`px-2 py-1 text-[11px] rounded border transition-colors ${STATE_STYLE[o.state]}`} onClick={() => pick(o.value)}>
                {String(o.value)}
              </button>
            ))}
            {offered.length === 0 && empty}
          </div>
        </ScrollArea>
        {footer}
      </div>
    );
  }

  // ── a hierarchy: outer values with the inner ones under them ──
  if (hierarchy) {
    const parentOf = new Map<string, string>();
    const parentField = widget.shelves.columns[0].id;
    for (const r of records ?? []) {
      const l = String(r[fieldId!] ?? "");
      if (!parentOf.has(l)) parentOf.set(l, String(r[parentField] ?? ""));
    }
    const groups = new Map<string, Offered[]>();
    for (const o of offered) {
      const p = parentOf.get(String(o.value)) ?? "";
      groups.set(p, [...(groups.get(p) ?? []), o]);
    }
    const picked = new Set(selection.map(String));
    return (
      <div className="h-full flex flex-col" data-slicer="hierarchy">
        {search}
        <ScrollArea className="flex-1">
          <div className="p-1.5 space-y-1">
            {[...groups].map(([parent, kids]) => {
              const all = kids.filter((k) => k.state !== "excluded");
              const every = all.length > 0 && all.every((k) => picked.has(String(k.value)));
              return (
                <div key={parent}>
                  <label className="flex items-center gap-2 px-1 py-0.5 text-xs font-semibold cursor-pointer">
                    <Checkbox
                      checked={every}
                      onCheckedChange={() => {
                        const own = new Set(all.map((k) => String(k.value)));
                        onSelectionChange(every ? selection.filter((s) => !own.has(String(s))) : [...selection.filter((s) => !own.has(String(s))), ...all.map((k) => k.value)]);
                      }}
                    />
                    <span className="truncate">{parent || "(blank)"}</span>
                  </label>
                  {kids.map((k) => (
                    <label key={String(k.value)} className={`flex items-center gap-2 pl-6 pr-1 py-0.5 text-xs cursor-pointer ${k.state === "excluded" ? "opacity-40" : ""}`}>
                      <Checkbox checked={k.state === "selected"} onCheckedChange={() => pick(k.value)} />
                      <span className="truncate">{String(k.value)}</span>
                    </label>
                  ))}
                </div>
              );
            })}
            {offered.length === 0 && empty}
          </div>
        </ScrollArea>
        {footer}
      </div>
    );
  }

  // ── the list ──
  const everyOffered = offered.filter((o) => o.state !== "excluded");
  return (
    <div className="h-full flex flex-col" data-slicer="list">
      {search}
      <ScrollArea className="flex-1">
        <div className="p-1.5">
          {widget.marks.slicerSelectAll && !single && (
            <label className="flex items-center gap-2 px-1.5 py-1 text-xs rounded cursor-pointer hover:bg-muted/50 font-medium">
              <Checkbox checked={everyOffered.length > 0 && everyOffered.every((o) => o.state === "selected")} onCheckedChange={() => onSelectionChange(selectAllToggle(offered, selection))} />
              Select all
            </label>
          )}
          {offered.map((o) => (
            <label key={String(o.value)} data-state={o.state} className={`flex items-center gap-2 px-1.5 py-1 text-xs rounded cursor-pointer hover:bg-muted/50 ${o.state === "selected" ? "bg-primary/10 text-primary" : o.state === "excluded" ? "text-muted-foreground/40 line-through" : o.state === "alternative" ? "text-muted-foreground" : ""}`}>
              {single ? <input type="radio" name={`slicer-${widget.id}`} checked={o.state === "selected"} disabled={o.state === "excluded"} onChange={() => pick(o.value)} /> : <Checkbox checked={o.state === "selected"} disabled={o.state === "excluded"} onCheckedChange={() => pick(o.value)} />}
              <span className="truncate">{String(o.value)}</span>
            </label>
          ))}
          {offered.length === 0 && <div className="text-[10px] text-muted-foreground p-3 text-center">{values.length === 0 ? "No data loaded yet." : "No matches."}</div>}
        </div>
      </ScrollArea>
      {footer}
    </div>
  );
}
