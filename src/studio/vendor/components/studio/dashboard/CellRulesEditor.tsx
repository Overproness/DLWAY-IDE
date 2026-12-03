// dashboard/CellRulesEditor.tsx
// The rule manager of a table or matrix: the rules in the order they are read (the first wins where two set the same thing), each with its columns, a way to move it, turn it off or stop the list
// after it, and a form for a new rule — highlight cells, top or bottom, above average, dates, duplicates, a formula (for the whole row), data bars and icon sets.
import { useState } from "react";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ICON_SETS, describeRule, moveRule, type CellRule, type CellRuleKind, type DateOccurring } from "./cellRules";

const select = "h-7 w-full text-xs rounded border border-studio-border bg-studio-bg px-1";
const KINDS: { id: CellRuleKind; label: string }[] = [
  { id: "greater", label: "Greater than" }, { id: "less", label: "Less than" }, { id: "between", label: "Between" }, { id: "equals", label: "Equal to" }, { id: "notEquals", label: "Not equal to" },
  { id: "contains", label: "Text that contains" }, { id: "beginsWith", label: "Text that begins with" }, { id: "endsWith", label: "Text that ends with" },
  { id: "dateOccurring", label: "A date occurring" }, { id: "duplicate", label: "Duplicate values" }, { id: "unique", label: "Unique values" }, { id: "blank", label: "Blank cells" },
  { id: "top", label: "Top items" }, { id: "bottom", label: "Bottom items" }, { id: "aboveAverage", label: "Above average" }, { id: "belowAverage", label: "Below average" },
  { id: "dataBar", label: "Data bars" }, { id: "iconSet", label: "Icon set" }, { id: "formula", label: "A formula" },
];
const DATES: DateOccurring[] = ["yesterday", "today", "tomorrow", "last-7-days", "this-week", "last-week", "next-week", "this-month", "last-month", "next-month"];

export function CellRulesEditor({ rules, onChange }: { rules: CellRule[]; onChange: (rules: CellRule[]) => void }) {
  const [kind, setKind] = useState<CellRuleKind>("greater");
  const [value, setValue] = useState("");
  const [value2, setValue2] = useState("");
  const [n, setN] = useState("10");
  const [percent, setPercent] = useState(false);
  const [occurring, setOccurring] = useState<DateOccurring>("this-month");
  const [formula, setFormula] = useState("");
  const [wholeRow, setWholeRow] = useState(false);
  const [columns, setColumns] = useState("");
  const [background, setBackground] = useState("#fde68a");
  const [color, setColor] = useState("#111827");
  const [gradient, setGradient] = useState(false);
  const [iconSet, setIconSet] = useState<(typeof ICON_SETS)[number]["id"]>("arrows3");
  const styled = kind !== "dataBar" && kind !== "iconSet";
  const needsValue = ["greater", "less", "between", "equals", "notEquals", "contains", "beginsWith", "endsWith"].includes(kind);
  const ready = (!needsValue || value.trim() !== "") && (kind !== "between" || value2.trim() !== "") && (kind !== "formula" || formula.trim() !== "");
  const add = () => {
    const rule: CellRule = { id: crypto.randomUUID(), kind, ...(columns.trim() ? { columns: columns.split(",").map((c) => c.trim()).filter(Boolean) } : {}) };
    if (needsValue) {
      rule.value = ["greater", "less", "between"].includes(kind) || (["equals", "notEquals"].includes(kind) && Number.isFinite(Number(value))) ? Number(value) : value;
      if (kind === "between") rule.value2 = Number(value2);
    }
    if (kind === "top" || kind === "bottom") Object.assign(rule, { n: Number(n) || 10, percent });
    if (kind === "dateOccurring") rule.occurring = occurring;
    if (kind === "formula") Object.assign(rule, { formula: formula.trim(), wholeRow });
    if (kind === "dataBar") rule.bar = { color: "#3b82f6", negativeColor: "#dc2626", gradient };
    else if (kind === "iconSet") rule.icons = { set: iconSet };
    else rule.style = { background, color };
    onChange([...rules, rule]);
  };
  return (
    <div className="space-y-2" data-cell-rules="">
      <p className="text-[9px] text-muted-foreground/60">Read from the top: where two rules set the same colour, the higher one wins. “Stop” ends the list for a cell that meets the rule.</p>
      {rules.map((r, i) => (
        <div key={r.id} className="rounded border border-studio-border p-1.5 text-[11px]">
          <div className={`flex items-center gap-1 ${r.disabled ? "opacity-50" : ""}`}>
            {r.style?.background && <span className="inline-block h-3 w-3 shrink-0 rounded-sm border" style={{ background: r.style.background }} aria-hidden="true" />}
            <span className="min-w-0 flex-1 truncate">{describeRule(r)}</span>
            <button type="button" aria-label="Move the rule up" disabled={i === 0} onClick={() => onChange(moveRule(rules, r.id, -1))}><ArrowUp className="h-3 w-3" /></button>
            <button type="button" aria-label="Move the rule down" disabled={i === rules.length - 1} onClick={() => onChange(moveRule(rules, r.id, 1))}><ArrowDown className="h-3 w-3" /></button>
            <button type="button" aria-label="Delete the rule" onClick={() => onChange(rules.filter((x) => x.id !== r.id))}><Trash2 className="h-3 w-3" /></button>
          </div>
          <div className="mt-1 flex gap-3 text-[10px] text-muted-foreground">
            <label className="flex items-center gap-1"><input type="checkbox" checked={!r.disabled} onChange={(e) => onChange(rules.map((x) => (x.id === r.id ? { ...x, disabled: !e.target.checked || undefined } : x)))} /> On</label>
            <label className="flex items-center gap-1"><input type="checkbox" checked={!!r.stopIfTrue} onChange={(e) => onChange(rules.map((x) => (x.id === r.id ? { ...x, stopIfTrue: e.target.checked || undefined } : x)))} /> Stop if true</label>
          </div>
        </div>
      ))}
      <div className="space-y-1.5 border-t border-studio-border pt-2">
        <select className={select} aria-label="Kind of rule" value={kind} onChange={(e) => setKind(e.target.value as CellRuleKind)}>{KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</select>
        {needsValue && <Input className="h-7 text-xs" aria-label="Rule value" placeholder="Value" value={value} onChange={(e) => setValue(e.target.value)} />}
        {kind === "between" && <Input className="h-7 text-xs" aria-label="Rule upper value" placeholder="and" value={value2} onChange={(e) => setValue2(e.target.value)} />}
        {(kind === "top" || kind === "bottom") && (
          <div className="flex gap-1.5">
            <Input className="h-7 text-xs" type="number" min={1} aria-label="How many" value={n} onChange={(e) => setN(e.target.value)} />
            <label className="flex items-center gap-1 text-[11px]"><input type="checkbox" checked={percent} onChange={(e) => setPercent(e.target.checked)} /> percent</label>
          </div>
        )}
        {kind === "dateOccurring" && <select className={select} aria-label="Date occurring" value={occurring} onChange={(e) => setOccurring(e.target.value as DateOccurring)}>{DATES.map((d) => <option key={d} value={d}>{d.replace(/-/g, " ")}</option>)}</select>}
        {kind === "formula" && (
          <>
            <Input className="h-7 text-xs" aria-label="Rule formula" placeholder='[status] = "Cancelled"' value={formula} onChange={(e) => setFormula(e.target.value)} />
            <label className="flex items-center gap-1 text-[11px]"><input type="checkbox" checked={wholeRow} onChange={(e) => setWholeRow(e.target.checked)} /> Format the whole row</label>
          </>
        )}
        {kind === "dataBar" && <label className="flex items-center gap-1 text-[11px]"><input type="checkbox" checked={gradient} onChange={(e) => setGradient(e.target.checked)} /> Gradient fill</label>}
        {kind === "iconSet" && <select className={select} aria-label="Icon set" value={iconSet} onChange={(e) => setIconSet(e.target.value as typeof iconSet)}>{ICON_SETS.map((s) => <option key={s.id} value={s.id}>{s.icons.map((i) => i.glyph).join(" ")}</option>)}</select>}
        {styled && (
          <div className="flex items-center gap-2 text-[11px]">
            <label className="flex items-center gap-1">Fill <input type="color" aria-label="Fill colour" value={background} onChange={(e) => setBackground(e.target.value)} /></label>
            <label className="flex items-center gap-1">Text <input type="color" aria-label="Text colour" value={color} onChange={(e) => setColor(e.target.value)} /></label>
          </div>
        )}
        <Input className="h-7 text-xs" aria-label="Rule columns" placeholder="Columns it applies to (comma-separated; empty for all)" value={columns} onChange={(e) => setColumns(e.target.value)} />
        <Button size="sm" variant="outline" className="h-7 w-full text-xs" disabled={!ready} onClick={add}>Add the rule</Button>
      </div>
    </div>
  );
}
