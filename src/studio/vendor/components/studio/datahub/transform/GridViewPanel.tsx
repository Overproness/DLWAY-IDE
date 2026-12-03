// GridViewPanel.tsx
// Looking at the table your own way: slicers (tick the values of a column), a filter and a sort laid over the grid — nothing is added to the recipe — and views you can name, keep and come back to.
import { useState } from "react";
import { Filter, SlidersHorizontal } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { HubButton } from "../ui/hub";
import { BLANK, slicerValues, type GridSlicer, type GridView } from "@/components/studio/grid/views";
import type { CellValue, GridPredicate, GridPredicateOp, GridSortKey } from "@/components/studio/grid/types";

const select = "h-7 w-full rounded border border-border bg-background px-1 text-xs";
const OPS: { op: GridPredicateOp; label: string; needsValue: boolean }[] = [
  { op: "eq", label: "equals", needsValue: true }, { op: "neq", label: "does not equal", needsValue: true }, { op: "contains", label: "contains", needsValue: true },
  { op: "gt", label: "is more than", needsValue: true }, { op: "lt", label: "is less than", needsValue: true }, { op: "isNull", label: "is empty", needsValue: false }, { op: "notNull", label: "is not empty", needsValue: false },
];

interface Props {
  columns: { name: string; type?: string; values: readonly CellValue[] }[];
  slicers: GridSlicer[];
  onSlicers: (next: GridSlicer[]) => void;
  filters: GridPredicate[];
  onFilters: (next: GridPredicate[]) => void;
  sort: GridSortKey[];
  onSort: (next: GridSortKey[]) => void;
  views: GridView[];
  onSaveView: (name: string) => void;
  onApplyView: (view: GridView) => void;
  onDeleteView: (id: string) => void;
  active: boolean;
}

export function GridViewPanel({ columns, slicers, onSlicers, filters, onFilters, sort, onSort, views, onSaveView, onApplyView, onDeleteView, active }: Props) {
  const [open, setOpen] = useState(false);
  const [slicerColumn, setSlicerColumn] = useState("");
  const [filterColumn, setFilterColumn] = useState(columns[0]?.name ?? "");
  const [filterOp, setFilterOp] = useState<GridPredicateOp>("eq");
  const [filterValue, setFilterValue] = useState("");
  const [name, setName] = useState("");
  const needsValue = OPS.find((o) => o.op === filterOp)?.needsValue ?? true;
  const column = columns.find((c) => c.name === filterColumn);
  const numeric = column?.type === "int64" || column?.type === "float64";
  const toggle = (slicer: GridSlicer, value: string) =>
    onSlicers(slicers.map((s) => (s.column === slicer.column ? { ...s, selected: s.selected.includes(value) ? s.selected.filter((v) => v !== value) : [...s.selected, value] } : s)));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={`flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] ${active ? "border-primary text-primary" : "border-border text-muted-foreground"} hover:text-foreground`} aria-label="My view of the table" aria-pressed={active}>
          <SlidersHorizontal className="h-3 w-3" aria-hidden="true" /> My view{active ? " (on)" : ""}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[380px] space-y-3 p-3 font-sans text-xs text-foreground">
        <p className="text-[11px] text-muted-foreground">A sort, a filter and slicers for looking at the table. They are yours, kept in this browser, and change nothing in the recipe. Editing is off while a view is on.</p>
        <section className="space-y-1.5">
          <div className="font-medium">Slicers</div>
          {slicers.map((s) => (
            <div key={s.column} className="rounded border border-border p-1.5" data-slicer={s.column}>
              <div className="mb-1 flex items-center justify-between"><span className="font-medium">{s.column}</span><button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => onSlicers(slicers.filter((x) => x.column !== s.column))} aria-label={`Remove the ${s.column} slicer`}>Remove</button></div>
              <div className="flex max-h-28 flex-wrap gap-1 overflow-auto">
                {slicerValues(columns.find((c) => c.name === s.column)?.values ?? [], 40).map((v) => (
                  <button key={v.value} type="button" aria-pressed={s.selected.includes(v.value)} onClick={() => toggle(s, v.value)} className={`rounded-full border px-2 py-0.5 ${s.selected.includes(v.value) ? "border-primary bg-primary/15 text-primary" : "border-border"}`}>
                    {v.value === BLANK ? "(empty)" : v.value} <span className="text-muted-foreground">{v.count}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="flex gap-1.5">
            <select className={select} aria-label="Column for a slicer" value={slicerColumn} onChange={(e) => setSlicerColumn(e.target.value)}>
              <option value="">Add a slicer on…</option>
              {columns.filter((c) => !slicers.some((s) => s.column === c.name)).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            </select>
            <HubButton variant="outline" size="xs" disabled={!slicerColumn} onClick={() => { onSlicers([...slicers, { column: slicerColumn, selected: [] }]); setSlicerColumn(""); }}>Add</HubButton>
          </div>
        </section>
        <section className="space-y-1.5">
          <div className="flex items-center gap-1 font-medium"><Filter className="h-3 w-3" aria-hidden="true" /> Filter</div>
          {filters.map((f, i) => (
            <div key={i} className="flex items-center justify-between rounded bg-muted/40 px-1.5 py-0.5">
              <span>{f.column} {OPS.find((o) => o.op === f.op)?.label ?? f.op} {f.value !== undefined && f.value !== null ? String(f.value) : ""}</span>
              <button type="button" onClick={() => onFilters(filters.filter((_, j) => j !== i))} aria-label="Remove this filter">Remove</button>
            </div>
          ))}
          <div className="flex gap-1.5">
            <select className={select} aria-label="Filter column" value={filterColumn} onChange={(e) => setFilterColumn(e.target.value)}>{columns.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}</select>
            <select className={select} aria-label="Filter condition" value={filterOp} onChange={(e) => setFilterOp(e.target.value as GridPredicateOp)}>{OPS.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}</select>
            {needsValue && <input className={select} aria-label="Filter value" value={filterValue} onChange={(e) => setFilterValue(e.target.value)} />}
            <HubButton variant="outline" size="xs" disabled={!filterColumn || (needsValue && filterValue === "")} onClick={() => { onFilters([...filters, { column: filterColumn, op: filterOp, ...(needsValue ? { value: numeric && Number.isFinite(Number(filterValue)) ? Number(filterValue) : filterValue } : {}) }]); setFilterValue(""); }}>Add</HubButton>
          </div>
        </section>
        <section className="space-y-1.5">
          <div className="font-medium">Sort</div>
          <div className="flex gap-1.5">
            <select className={select} aria-label="Sort column" value={sort[0]?.column ?? ""} onChange={(e) => onSort(e.target.value ? [{ column: e.target.value, desc: sort[0]?.desc ?? false }] : [])}>
              <option value="">No sort</option>
              {columns.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            </select>
            <select className={select} aria-label="Sort direction" value={sort[0]?.desc ? "desc" : "asc"} disabled={sort.length === 0} onChange={(e) => onSort(sort.length ? [{ column: sort[0].column, desc: e.target.value === "desc" }] : [])}>
              <option value="asc">Ascending</option><option value="desc">Descending</option>
            </select>
          </div>
        </section>
        <section className="space-y-1.5 border-t border-border pt-2">
          <div className="font-medium">Views</div>
          {views.map((v) => (
            <div key={v.id} className="flex items-center justify-between">
              <button type="button" className="text-left hover:text-primary" onClick={() => onApplyView(v)}>{v.name}</button>
              <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => onDeleteView(v.id)} aria-label={`Delete the view ${v.name}`}>Delete</button>
            </div>
          ))}
          <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onSaveView(name.trim()); setName(""); } }}>
            <input className={select} aria-label="Name of the view" placeholder="Name this view" value={name} onChange={(e) => setName(e.target.value)} />
            <HubButton type="submit" variant="outline" size="xs" disabled={!name.trim()}>Save</HubButton>
          </form>
          {active && <HubButton variant="ghost" size="xs" onClick={() => { onSlicers(slicers.map((s) => ({ ...s, selected: [] }))); onFilters([]); onSort([]); }}>Clear the view</HubButton>}
        </section>
      </PopoverContent>
    </Popover>
  );
}
