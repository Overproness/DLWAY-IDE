// dashboard/FieldGroupingEditor.tsx
// Group a field of a visual, as Excel's Group Field does: a date by years, quarters, months, weeks, days or hours; numbers into bins of a size; items picked from the list into named groups
// (East and West together as "Americas"). The result is a FieldGrouping on the field (fieldGrouping.ts); the visual then counts the groups.
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { GRAINS, binLabel, describeGrouping, grainLabel, isGrouped, type DateGrain, type FieldGrouping } from "./fieldGrouping";
import { checkItem, type CalculatedItem } from "./calculatedItems";

interface FieldGroupingEditorProps {
  value: FieldGrouping | undefined;
  /** Some of the values the field holds (the commonest first), to pick the items of a group from and to tell what kind of values it holds. */
  values: readonly (string | number)[];
  onChange: (next: FieldGrouping | undefined) => void;
  /** The calculated items of the field, and how they are changed (omit to hide the section). */
  items?: CalculatedItem[];
  onChangeItems?: (next: CalculatedItem[] | undefined) => void;
}

/** What the field holds: most of its values read as dates, or as numbers. A date written as a number of milliseconds is a date; a small number is a number. */
export function kindOfValues(values: readonly (string | number)[]): "date" | "number" | "text" {
  const filled = values.filter((v) => v !== "" && v !== null && v !== undefined);
  if (filled.length === 0) return "text";
  const dates = filled.filter((v) => grainLabel(v, "day") !== null).length;
  if (dates / filled.length >= 0.6 && filled.some((v) => typeof v === "string" ? /^\d{4}-\d{1,2}-\d{1,2}/.test(v) : Math.abs(v) >= 1e8)) return "date";
  const numbers = filled.filter((v) => binLabel(v, 1) !== null).length;
  return numbers / filled.length >= 0.6 ? "number" : "text";
}

const NONE = "none";

export function FieldGroupingEditor({ value, values, onChange, items: calculated = [], onChangeItems }: FieldGroupingEditorProps) {
  const kind = useMemo(() => kindOfValues(values), [values]);
  const grouping = value ?? {};
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [name, setName] = useState("");
  const set = (patch: Partial<FieldGrouping>) => {
    const next = { ...grouping, ...patch };
    for (const key of Object.keys(next) as (keyof FieldGrouping)[]) if (next[key] === undefined) delete next[key];
    onChange(isGrouped(next) ? next : undefined);
  };
  // the items to pick from are the values as the groups see them: the months of a date field when it is grouped by months
  const items = useMemo(() => {
    const seen = new Set<string>();
    for (const v of values) {
      if (v === "" || v === null || v === undefined) continue;
      seen.add(grouping.grain ? grainLabel(v, grouping.grain) ?? String(v) : (grouping.binSize ?? 0) > 0 ? binLabel(v, grouping.binSize!, grouping.binStart ?? 0) ?? String(v) : String(v));
    }
    const grouped = new Set((grouping.groups ?? []).flatMap((g) => g.members.map(String)));
    return [...seen].filter((v) => !grouped.has(v)).slice(0, 200);
  }, [values, grouping.grain, grouping.binSize, grouping.binStart, grouping.groups]);

  const [itemName, setItemName] = useState("");
  const [itemFormula, setItemFormula] = useState("");
  // the names a formula may use: the items of the field (as the groups see them) and the calculated items made before
  const known = useMemo(() => {
    const names = new Set<string>();
    for (const v of values) {
      if (v === "" || v === null || v === undefined) continue;
      let label = grouping.grain ? grainLabel(v, grouping.grain) ?? String(v) : (grouping.binSize ?? 0) > 0 ? binLabel(v, grouping.binSize!, grouping.binStart ?? 0) ?? String(v) : String(v);
      const group = (grouping.groups ?? []).find((g) => g.members.some((m) => String(m) === label));
      label = group ? group.name : label;
      names.add(label);
    }
    return [...names, ...calculated.map((c) => c.name)];
  }, [values, grouping, calculated]);
  const problem = itemName.trim() === "" && itemFormula.trim() === "" ? null : checkItem({ name: itemName.trim(), formula: itemFormula }, known);
  const addItem = () => {
    if (!onChangeItems || problem || itemName.trim() === "" || itemFormula.trim() === "") return;
    onChangeItems([...calculated, { id: `item-${Date.now().toString(36)}`, name: itemName.trim(), formula: itemFormula.trim() }]);
    setItemName("");
    setItemFormula("");
  };

  const addGroup = () => {
    const label = name.trim();
    if (!label || picked.size === 0) return;
    set({ groups: [...(grouping.groups ?? []), { name: label, members: [...picked] }] });
    setPicked(new Set());
    setName("");
  };

  return (
    <div className="space-y-2 text-[10px]" aria-label="Group this field">
      <p className="font-semibold uppercase text-muted-foreground">Group</p>
      {kind === "date" && (
        <label className="flex items-center justify-between gap-2">
          <span>Dates by</span>
          <Select value={grouping.grain ?? NONE} onValueChange={(v) => set({ grain: v === NONE ? undefined : (v as DateGrain) })}>
            <SelectTrigger className="h-7 w-40 text-xs" aria-label="Group dates by">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>Not grouped</SelectItem>
              {GRAINS.map((g) => (
                <SelectItem key={g.id} value={g.id}>
                  {g.label} ({g.example})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      )}
      {kind === "number" && (
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="group-bin-size">Bins of</label>
          <div className="flex items-center gap-1">
            <Input id="group-bin-size" type="number" min={0} className="h-7 w-20 text-xs" value={grouping.binSize ?? ""} placeholder="size" onChange={(e) => set({ binSize: e.target.value === "" || Number(e.target.value) <= 0 ? undefined : Number(e.target.value) })} />
            <Input type="number" className="h-7 w-20 text-xs" aria-label="Bins start at" value={grouping.binStart ?? ""} placeholder="start" onChange={(e) => set({ binStart: e.target.value === "" ? undefined : Number(e.target.value) })} />
          </div>
        </div>
      )}
      <div className="space-y-1">
        <p className="text-muted-foreground">Group items by hand: tick the items, name the group.</p>
        <div className="max-h-28 overflow-y-auto rounded border border-border/60 p-1">
          {items.length === 0 && <p className="px-1 italic text-muted-foreground/60">No items left to group.</p>}
          {items.map((item) => (
            <label key={item} className="flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 hover:bg-muted/50">
              <input
                type="checkbox"
                checked={picked.has(item)}
                onChange={() => setPicked((prev) => { const next = new Set(prev); next.has(item) ? next.delete(item) : next.add(item); return next; })}
              />
              <span className="truncate">{item}</span>
            </label>
          ))}
        </div>
        <div className="flex gap-1">
          <Input className="h-7 text-xs" value={name} placeholder="Group name" aria-label="Group name" onChange={(e) => setName(e.target.value)} />
          <Button size="sm" className="h-7 px-2 text-[10px]" disabled={picked.size === 0 || name.trim() === ""} onClick={addGroup}>
            Group {picked.size > 0 ? `(${picked.size})` : ""}
          </Button>
        </div>
      </div>
      {(grouping.groups ?? []).length > 0 && (
        <ul className="space-y-0.5">
          {(grouping.groups ?? []).map((g) => (
            <li key={g.name} className="flex items-center justify-between gap-2 rounded bg-muted/30 px-1.5 py-0.5">
              <span className="truncate" title={g.members.join(", ")}>
                <b>{g.name}</b>: {g.members.join(", ")}
              </span>
              <button className="shrink-0 text-muted-foreground hover:text-destructive" aria-label={`Ungroup ${g.name}`} onClick={() => set({ groups: (grouping.groups ?? []).filter((x) => x !== g) })}>
                ×
              </button>
            </li>
          ))}
          <li className="flex items-center gap-1">
            <span className="shrink-0">The rest are</span>
            <Input className="h-6 text-xs" value={grouping.rest ?? ""} placeholder="keep their names" aria-label="Name of the other items" onChange={(e) => set({ rest: e.target.value === "" ? undefined : e.target.value })} />
          </li>
        </ul>
      )}
      {onChangeItems && (
        <div className="space-y-1 border-t border-border/60 pt-2">
          <p className="font-semibold uppercase text-muted-foreground">Calculated items</p>
          {calculated.map((c) => (
            <div key={c.id} className="flex items-center justify-between gap-2 rounded bg-muted/30 px-1.5 py-0.5">
              <span className="truncate" title={c.formula}>
                <b>{c.name}</b> = {c.formula}
              </span>
              <button className="shrink-0 text-muted-foreground hover:text-destructive" aria-label={`Remove ${c.name}`} onClick={() => onChangeItems(calculated.filter((x) => x.id !== c.id).length > 0 ? calculated.filter((x) => x.id !== c.id) : undefined)}>
                ×
              </button>
            </div>
          ))}
          <Input className="h-7 text-xs" value={itemName} placeholder="Item name, such as Americas" aria-label="Calculated item name" onChange={(e) => setItemName(e.target.value)} />
          <Input className="h-7 text-xs" value={itemFormula} placeholder="[East] + [West]" aria-label="Calculated item formula" onChange={(e) => setItemFormula(e.target.value)} />
          {problem && <p className="text-destructive">{problem}</p>}
          <Button size="sm" className="h-7 px-2 text-[10px]" disabled={!!problem || itemName.trim() === "" || itemFormula.trim() === ""} onClick={addItem}>
            Add item
          </Button>
        </div>
      )}
      {isGrouped(value) && (
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">{describeGrouping(value)}</span>
          <Button size="sm" variant="ghost" className="h-6 px-2 text-[10px]" onClick={() => onChange(undefined)}>
            Ungroup all
          </Button>
        </div>
      )}
    </div>
  );
}
