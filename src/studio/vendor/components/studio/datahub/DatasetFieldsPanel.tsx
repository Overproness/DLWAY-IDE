"use client";

// "Fields on this dataset": the bins and groups saved beside the dataset's measures, and the order its values are listed in. A bin is a number column in equal-width steps (tenure in
// steps of 6: 0–5, 6–11, 12–17); a group puts picked values of a column under labels you choose (Basic and Starter under Entry). Each is a field every dashboard on the dataset and
// Profile can use, kept with the dataset (lib/formula/datasetFields.ts). The dialogs show what the result looks like on real rows as you type.

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DatasetBinField, DatasetField, DatasetGroupField } from "@/lib/dataHub/model/types";
import type { BinLabelStyle } from "@/lib/formula/binning";
import { binPreview, binsByCount, checkField, createFieldId, fieldExpression, inSavedOrder } from "@/lib/formula/datasetFields";
import { toNumber } from "@/lib/formula/values";
import { HubButton, SectionLabel } from "./ui/hub";

export interface PanelColumn {
  name: string;
  kind: "numeric" | "categorical" | "boolean" | "empty";
  /** Smallest and largest value of the whole column, for bins by number of bins. */
  min?: number;
  max?: number;
}

type Row = Record<string, unknown>;

const STYLES: { value: BinLabelStyle; label: string }[] = [
  { value: "auto", label: "0–5 (0 to <6 for decimals)" },
  { value: "to", label: "0 to <6" },
  { value: "start", label: "0 (where it starts)" },
];

/** The different values of a column in some rows, most common first, as text. */
function valuesOf(rows: readonly Row[], column: string, limit = 200): string[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const v = row[column];
    if (v === null || v === undefined || v === "") continue;
    const text = String(v);
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([text]) => text);
}

function Histogram({ bins, blanks }: { bins: { label: string; count: number }[]; blanks: number }) {
  const top = Math.max(1, ...bins.map((b) => b.count));
  if (bins.length === 0) return <p className="text-xs text-muted-foreground">Nothing to show yet: choose a column that holds numbers and a size above 0.</p>;
  return (
    <div className="flex flex-col gap-1" aria-label="What the bins look like on the rows loaded">
      <div className="flex h-16 items-end gap-px">
        {bins.map((b) => (
          <span key={b.label} title={`${b.label}: ${b.count.toLocaleString()}`} className="min-w-[3px] flex-1 rounded-t-[2px] bg-primary/55" style={{ height: `${Math.max(4, (b.count / top) * 100)}%` }} />
        ))}
      </div>
      <div className="flex justify-between font-mono text-[10px] text-muted-foreground">
        <span>{bins[0].label}</span>
        <span>
          {bins.length.toLocaleString()} bin{bins.length === 1 ? "" : "s"}
          {blanks > 0 ? ` · ${blanks.toLocaleString()} empty` : ""}
        </span>
        <span>{bins[bins.length - 1].label}</span>
      </div>
    </div>
  );
}

function BinDialog({ columns, rows, taken, initial, onSave, onClose }: { columns: PanelColumn[]; rows: Row[]; taken: string[]; initial?: DatasetBinField; onSave: (field: DatasetBinField) => void; onClose: () => void }) {
  const numeric = columns.filter((c) => c.kind === "numeric");
  const [source, setSource] = useState(initial?.source ?? numeric[0]?.name ?? "");
  const [name, setName] = useState(initial?.name ?? `${initial?.source ?? numeric[0]?.name ?? "field"} (bins)`);
  const [nameTouched, setNameTouched] = useState(!!initial);
  const [mode, setMode] = useState<"size" | "count">(initial?.last != null ? "count" : "size");
  const [sizeText, setSizeText] = useState(String(initial?.size ?? 10));
  const [countText, setCountText] = useState(initial?.last != null && initial.start != null ? String(Math.round((initial.last - initial.start) / initial.size)) : "6");
  const [startText, setStartText] = useState(initial?.start != null && initial.last == null ? String(initial.start) : "");
  const [style, setStyle] = useState<BinLabelStyle>(initial?.style ?? "auto");

  const column = columns.find((c) => c.name === source);
  const values = useMemo(() => rows.map((r) => r[source]), [rows, source]);
  const numbers = useMemo(() => values.map(toNumber).filter((v): v is number => v !== null), [values]);
  const min = column?.min ?? (numbers.length ? Math.min(...numbers) : undefined);
  const max = column?.max ?? (numbers.length ? Math.max(...numbers) : undefined);
  const byCount = mode === "count" && min !== undefined && max !== undefined ? binsByCount(min, max, Number(countText)) : null;
  const size = mode === "size" ? Number(sizeText) : (byCount?.size ?? Number.NaN);
  const start = mode === "size" ? (startText.trim() === "" ? null : Number(startText)) : (byCount?.start ?? null);
  const last = mode === "count" ? (byCount?.last ?? null) : null;
  const field: DatasetBinField = { id: initial?.id ?? createFieldId(), kind: "bin", name: name.trim(), source, size, start, style, last };
  const check = checkField(field, columns.map((c) => c.name), taken);
  const preview = useMemo(() => binPreview(values, size, start, style), [values, size, start, style]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{initial ? "Edit bins" : "New bins"}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3 text-sm">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">Column</span>
            <Select
              value={source}
              onValueChange={(v) => {
                setSource(v);
                if (!nameTouched) setName(`${v} (bins)`);
              }}
            >
              <SelectTrigger className="h-8 text-xs" aria-label="Column to put in bins">
                <SelectValue placeholder="Pick a number column" />
              </SelectTrigger>
              <SelectContent>
                {numeric.map((c) => (
                  <SelectItem key={c.name} value={c.name} className="text-xs">
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">Name of the new field</span>
            <Input value={name} onChange={(e) => (setNameTouched(true), setName(e.target.value))} aria-label="Field name" />
          </label>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium">Make bins by</span>
              <Select value={mode} onValueChange={(v) => setMode(v as "size" | "count")}>
                <SelectTrigger className="h-8 w-[150px] text-xs" aria-label="How to make the bins">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="size" className="text-xs">
                    Size of a bin
                  </SelectItem>
                  <SelectItem value="count" className="text-xs">
                    Number of bins
                  </SelectItem>
                </SelectContent>
              </Select>
            </label>
            {mode === "size" ? (
              <>
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium">Size</span>
                  <Input className="h-8 w-24" value={sizeText} onChange={(e) => setSizeText(e.target.value)} inputMode="decimal" aria-label="Size of a bin" />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium">Start (optional)</span>
                  <Input className="h-8 w-24" value={startText} onChange={(e) => setStartText(e.target.value)} inputMode="decimal" placeholder="0" aria-label="Where the first bin starts" />
                </label>
              </>
            ) : (
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium">How many</span>
                <Input className="h-8 w-24" value={countText} onChange={(e) => setCountText(e.target.value)} inputMode="numeric" aria-label="Number of bins" />
              </label>
            )}
            <label className="flex min-w-[10rem] flex-1 flex-col gap-1">
              <span className="text-xs font-medium">Labels</span>
              <Select value={style} onValueChange={(v) => setStyle(v as BinLabelStyle)}>
                <SelectTrigger className="h-8 text-xs" aria-label="How the bins are named">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STYLES.map((s) => (
                    <SelectItem key={s.value} value={s.value} className="text-xs">
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          </div>
          <Histogram bins={preview.bins} blanks={preview.blanks} />
          <p className="text-[11px] text-muted-foreground">
            {mode === "count" ? "Equal widths between the smallest and the largest value of the whole column, so the bins do not move when a slicer changes." : "Bins start at 0 and run in steps of the size, in both directions."} Empty cells are left without a bin.
          </p>
          {!check.ok && source !== "" && <p className="text-xs text-hub-danger">{check.message}</p>}
          <div className="flex justify-end gap-2">
            <HubButton variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </HubButton>
            <HubButton variant="solid" size="sm" disabled={!check.ok} onClick={() => onSave(field)}>
              Save field
            </HubButton>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function GroupDialog({ columns, rows, taken, initial, onSave, onClose }: { columns: PanelColumn[]; rows: Row[]; taken: string[]; initial?: DatasetGroupField; onSave: (field: DatasetGroupField) => void; onClose: () => void }) {
  const candidates = columns.filter((c) => c.kind !== "empty");
  const [source, setSource] = useState(initial?.source ?? candidates.find((c) => c.kind === "categorical")?.name ?? candidates[0]?.name ?? "");
  const [name, setName] = useState(initial?.name ?? `${initial?.source ?? source} (groups)`);
  const [nameTouched, setNameTouched] = useState(!!initial);
  const [groups, setGroups] = useState<{ label: string; values: string[] }[]>(initial?.groups ?? [{ label: "", values: [] }]);
  const [rest, setRest] = useState<"keep" | "other">(initial?.rest ?? "keep");
  const [otherLabel, setOtherLabel] = useState(initial?.otherLabel ?? "Other");
  const [active, setActive] = useState(0);

  const available = useMemo(() => valuesOf(rows, source), [rows, source]);
  const assigned = new Map<string, number>();
  groups.forEach((g, i) => g.values.forEach((v) => assigned.set(v, i)));
  const field: DatasetGroupField = { id: initial?.id ?? createFieldId(), kind: "group", name: name.trim(), source, groups: groups.map((g) => ({ label: g.label.trim(), values: g.values })), rest, ...(rest === "other" ? { otherLabel: otherLabel.trim() || "Other" } : {}) };
  const check = checkField(field, columns.map((c) => c.name), taken);

  const toggle = (value: string) =>
    setGroups((current) =>
      current.map((g, i) => {
        if (i !== active) return { ...g, values: g.values.filter((v) => v !== value) };
        return g.values.includes(value) ? { ...g, values: g.values.filter((v) => v !== value) } : { ...g, values: [...g.values, value] };
      }),
    );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{initial ? "Edit groups" : "New groups"}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3 text-sm">
          <div className="flex flex-wrap gap-2">
            <label className="flex min-w-[10rem] flex-1 flex-col gap-1">
              <span className="text-xs font-medium">Column</span>
              <Select
                value={source}
                onValueChange={(v) => {
                  setSource(v);
                  setGroups([{ label: "", values: [] }]);
                  setActive(0);
                  if (!nameTouched) setName(`${v} (groups)`);
                }}
              >
                <SelectTrigger className="h-8 text-xs" aria-label="Column to group">
                  <SelectValue placeholder="Pick a column" />
                </SelectTrigger>
                <SelectContent>
                  {candidates.map((c) => (
                    <SelectItem key={c.name} value={c.name} className="text-xs">
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label className="flex min-w-[10rem] flex-1 flex-col gap-1">
              <span className="text-xs font-medium">Name of the new field</span>
              <Input className="h-8" value={name} onChange={(e) => (setNameTouched(true), setName(e.target.value))} aria-label="Field name" />
            </label>
          </div>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(14rem,1fr))] gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium">Groups</span>
              {groups.map((g, i) => (
                <div key={i} onClick={() => setActive(i)} className={`flex flex-col gap-1 rounded-md border p-1.5 ${i === active ? "border-primary/60 bg-primary/[0.05]" : "border-border"}`}>
                  <div className="flex items-center gap-1">
                    <Input className="h-7 text-xs" value={g.label} placeholder="Name of the group" aria-label={`Name of group ${i + 1}`} onFocus={() => setActive(i)} onChange={(e) => setGroups((cur) => cur.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)))} />
                    <button type="button" aria-label={`Remove group ${i + 1}`} className="text-muted-foreground hover:text-hub-danger" onClick={() => (setGroups((cur) => (cur.length > 1 ? cur.filter((_, k) => k !== i) : cur)), setActive(0))}>
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="flex min-h-5 flex-wrap gap-1 text-[11px]">
                    {g.values.length === 0 ? <span className="text-muted-foreground">Tick values on the right</span> : g.values.map((v) => <span key={v} className="rounded bg-primary/15 px-1.5 py-px">{v}</span>)}
                  </div>
                </div>
              ))}
              <button type="button" className="flex items-center gap-1 self-start text-xs text-primary hover:underline" onClick={() => (setGroups((cur) => [...cur, { label: "", values: [] }]), setActive(groups.length))}>
                <Plus className="h-3 w-3" /> Add a group
              </button>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium">Values of {source || "the column"}{groups[active]?.label ? ` → ${groups[active].label}` : ""}</span>
              <div className="max-h-56 overflow-y-auto rounded-md border p-1" role="listbox" aria-label="Values to put in the group">
                {available.length === 0 && <p className="p-1 text-xs text-muted-foreground">No values loaded for this column.</p>}
                {available.map((v) => {
                  const owner = assigned.get(v);
                  return (
                    <label key={v} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-xs hover:bg-primary/10">
                      <input type="checkbox" checked={owner === active} onChange={() => toggle(v)} aria-label={v} />
                      <span className="min-w-0 flex-1 truncate" title={v}>
                        {v}
                      </span>
                      {owner !== undefined && owner !== active && <span className="shrink-0 text-[10px] text-muted-foreground">{groups[owner].label || `group ${owner + 1}`}</span>}
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="font-medium">Values in no group:</span>
            <label className="flex items-center gap-1">
              <input type="radio" name="rest" checked={rest === "keep"} onChange={() => setRest("keep")} /> Keep as they are
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" name="rest" checked={rest === "other"} onChange={() => setRest("other")} /> Put under
            </label>
            {rest === "other" && <Input className="h-7 w-32 text-xs" value={otherLabel} onChange={(e) => setOtherLabel(e.target.value)} aria-label="Label for the rest" />}
          </div>
          {!check.ok && source !== "" && groups.some((g) => g.label !== "" || g.values.length > 0) && <p className="text-xs text-hub-danger">{check.message}</p>}
          <div className="flex justify-end gap-2">
            <HubButton variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </HubButton>
            <HubButton variant="solid" size="sm" disabled={!check.ok} onClick={() => onSave(field)}>
              Save field
            </HubButton>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function OrderDialog({ columns, rows, orders, onSave, onClose }: { columns: PanelColumn[]; rows: Row[]; orders: Record<string, string[]>; onSave: (orders: Record<string, string[]>) => void; onClose: () => void }) {
  const candidates = columns.filter((c) => c.kind === "categorical" || c.kind === "boolean");
  const [column, setColumn] = useState(candidates[0]?.name ?? "");
  const [draft, setDraft] = useState<Record<string, string[]>>(orders);
  const present = useMemo(() => valuesOf(rows, column), [rows, column]);
  const list = useMemo(() => inSavedOrder(present, draft[column]), [present, draft, column]);

  const move = (index: number, to: number) => {
    if (to < 0 || to >= list.length) return;
    const next = [...list];
    const [item] = next.splice(index, 1);
    next.splice(to, 0, item);
    setDraft((cur) => ({ ...cur, [column]: next }));
  };
  const reset = () =>
    setDraft((cur) => {
      const { [column]: _removed, ...rest } = cur;
      void _removed;
      return rest;
    });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Order of values</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-xs text-muted-foreground">Charts list the values of a column in this order unless a chart sorts them itself: Low, Medium, High instead of A to Z.</p>
          <Select value={column} onValueChange={setColumn}>
            <SelectTrigger className="h-8 text-xs" aria-label="Column whose order to set">
              <SelectValue placeholder="Pick a column" />
            </SelectTrigger>
            <SelectContent>
              {candidates.map((c) => (
                <SelectItem key={c.name} value={c.name} className="text-xs">
                  {c.name}
                  {orders[c.name] ? "  ·  ordered" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ol className="max-h-64 overflow-y-auto rounded-md border p-1" aria-label="Values in order">
            {list.map((v, i) => (
              <li key={v} className="flex items-center gap-1.5 rounded px-1 py-0.5 text-xs hover:bg-primary/10">
                <span className="w-5 text-right tabular-nums text-muted-foreground">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate">{v}</span>
                <button type="button" aria-label={`Move ${v} up`} disabled={i === 0} onClick={() => move(i, i - 1)} className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30">
                  <ArrowUp className="h-3 w-3" />
                </button>
                <button type="button" aria-label={`Move ${v} down`} disabled={i === list.length - 1} onClick={() => move(i, i + 1)} className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30">
                  <ArrowDown className="h-3 w-3" />
                </button>
              </li>
            ))}
            {list.length === 0 && <li className="p-1 text-xs text-muted-foreground">No values loaded for this column.</li>}
          </ol>
          <div className="flex items-center justify-between">
            <button type="button" className="text-xs text-muted-foreground hover:text-foreground" disabled={!draft[column]} onClick={reset}>
              Back to A to Z
            </button>
            <div className="flex gap-2">
              <HubButton variant="ghost" size="sm" onClick={onClose}>
                Cancel
              </HubButton>
              <HubButton variant="solid" size="sm" onClick={() => onSave(draft)}>
                Save order
              </HubButton>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function DatasetFieldsPanel({ datasetId, columns, rows }: { datasetId: string; columns: PanelColumn[]; rows: Row[] }) {
  const dataset = useDatasetStore((s) => s.datasets[datasetId]);
  const setFields = useDatasetStore((s) => s.setFields);
  const setValueOrders = useDatasetStore((s) => s.setValueOrders);
  const fields: DatasetField[] = useMemo(() => dataset?.fields ?? [], [dataset?.fields]);
  const orders = useMemo(() => dataset?.valueOrders ?? {}, [dataset?.valueOrders]);
  const [dialog, setDialog] = useState<{ kind: "bin" | "group" | "order"; field?: DatasetField } | null>(null);
  const names = [...fields.map((f) => f.name), ...(dataset?.measures ?? []).map((m) => m.name)];

  const save = async (field: DatasetField) => {
    await setFields(datasetId, fields.some((f) => f.id === field.id) ? fields.map((f) => (f.id === field.id ? field : f)) : [...fields, field]);
    setDialog(null);
  };
  const takenBy = (field?: DatasetField) => names.filter((n) => n !== field?.name);
  const describe = (f: DatasetField): string => (f.kind === "bin" ? `${f.source} in ${f.last != null ? "equal-width bins" : `steps of ${f.size}`}` : `${f.source} in ${f.groups.length} group${f.groups.length === 1 ? "" : "s"}${f.rest === "other" ? `, the rest as ${f.otherLabel || "Other"}` : ""}`);

  return (
    <>
      <SectionLabel className="mt-1.5" right="saved on the dataset">
        Bins and groups
      </SectionLabel>
      <div className="flex flex-col gap-1.5" aria-label="Fields saved on this dataset">
        {fields.length === 0 && <span className="text-xs leading-normal text-muted-foreground">None yet. A bin puts a number column in equal steps; a group puts values of a column under labels you choose. Dashboards on this dataset can use them.</span>}
        {fields.map((f) => (
          <div key={f.id} className="flex items-center gap-2 rounded-[9px] border border-border px-3 py-1.5" aria-label={`Field ${f.name}`}>
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setDialog({ kind: f.kind, field: f })} title="Edit">
              <span className="block break-words text-[12px] font-semibold hover:text-primary">{f.name}</span>
              <span className="block break-words font-mono text-[10.5px] text-muted-foreground" title={fieldExpression(f)}>
                {describe(f)}
              </span>
            </button>
            <button type="button" aria-label={`Remove ${f.name}`} className="text-muted-foreground hover:text-hub-danger" onClick={() => void setFields(datasetId, fields.filter((x) => x.id !== f.id))}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
        {Object.keys(orders).length > 0 && (
          <span className="text-[11px] text-muted-foreground">
            Order saved for {Object.keys(orders).map((c) => c).join(", ")}.
          </span>
        )}
        <div className="flex flex-wrap gap-1.5">
          <HubButton variant="outline" size="sm" disabled={!columns.some((c) => c.kind === "numeric")} onClick={() => setDialog({ kind: "bin" })}>
            + Bins
          </HubButton>
          <HubButton variant="outline" size="sm" onClick={() => setDialog({ kind: "group" })}>
            + Groups
          </HubButton>
          <HubButton variant="outline" size="sm" disabled={!columns.some((c) => c.kind === "categorical" || c.kind === "boolean")} onClick={() => setDialog({ kind: "order" })}>
            Order of values…
          </HubButton>
        </div>
      </div>
      {dialog?.kind === "bin" && <BinDialog columns={columns} rows={rows} taken={takenBy(dialog.field)} initial={dialog.field as DatasetBinField | undefined} onSave={(f) => void save(f)} onClose={() => setDialog(null)} />}
      {dialog?.kind === "group" && <GroupDialog columns={columns} rows={rows} taken={takenBy(dialog.field)} initial={dialog.field as DatasetGroupField | undefined} onSave={(f) => void save(f)} onClose={() => setDialog(null)} />}
      {dialog?.kind === "order" && (
        <OrderDialog
          columns={columns}
          rows={rows}
          orders={orders}
          onSave={(next) => {
            void setValueOrders(datasetId, next);
            setDialog(null);
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}
