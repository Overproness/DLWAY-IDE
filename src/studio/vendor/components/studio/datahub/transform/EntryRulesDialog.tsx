// EntryRulesDialog.tsx
// Rules for what may be typed in a cell: a list of choices (typed in, taken from a column, or depending on another column of the row), a number, date, time or text length in limits, or a formula;
// each with a message shown while the cell is edited and an alert — stop, warning or information — when the value is not allowed.
import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HubButton } from "../ui/hub";
import { dependentMapFromTable, describeEntry, type AlertStyle, type EntryOperator, type EntryRule } from "@/lib/dataHub/schema/entryRules";
import type { DataFrame } from "@/lib/ml/preprocessing/types";

const field = "h-7 w-full rounded border border-border bg-background px-1.5 text-xs";
const OPERATORS: { value: EntryOperator; label: string }[] = [
  { value: "between", label: "between" }, { value: "notBetween", label: "not between" }, { value: "eq", label: "equal to" }, { value: "neq", label: "not equal to" },
  { value: "gt", label: "more than" }, { value: "gte", label: "at least" }, { value: "lt", label: "less than" }, { value: "lte", label: "at most" },
];

interface Props {
  df: DataFrame;
  rules: EntryRule[];
  /** Rules that come from the dataset's constraints: shown, not edited here. */
  fixed: EntryRule[];
  onChange: (rules: EntryRule[]) => void;
  onClose: () => void;
  defaultColumn?: string;
}

export function EntryRulesDialog({ df, rules, fixed, onChange, onClose, defaultColumn }: Props) {
  const names = df.columns.map((c) => c.name);
  const [column, setColumn] = useState(defaultColumn && names.includes(defaultColumn) ? defaultColumn : (names[0] ?? ""));
  const [kind, setKind] = useState<EntryRule["kind"]>("list");
  const [source, setSource] = useState<"typed" | "column" | "depends">("typed");
  const [typed, setTyped] = useState("");
  const [other, setOther] = useState(names[0] ?? "");
  const [operator, setOperator] = useState<EntryOperator>("between");
  const [min, setMin] = useState("");
  const [max, setMax] = useState("");
  const [whole, setWhole] = useState(false);
  const [formula, setFormula] = useState("");
  const [inputTitle, setInputTitle] = useState("");
  const [inputMessage, setInputMessage] = useState("");
  const [style, setStyle] = useState<AlertStyle>("stop");
  const [alertMessage, setAlertMessage] = useState("");
  const two = operator === "between" || operator === "notBetween";
  const ready = column !== "" && (kind === "custom" ? formula.trim() !== "" : kind === "list" ? (source === "typed" ? typed.trim() !== "" : other !== "" && other !== column) : min.trim() !== "" && (!two || max.trim() !== ""));
  const add = () => {
    const base: EntryRule = {
      id: crypto.randomUUID(), column, kind, ignoreBlank: true,
      ...(inputMessage.trim() ? { inputMessage: { ...(inputTitle.trim() ? { title: inputTitle.trim() } : {}), message: inputMessage.trim() } } : {}),
      alert: { style, ...(alertMessage.trim() ? { message: alertMessage.trim() } : {}) },
    };
    if (kind === "list") {
      if (source === "typed") base.values = typed.split(",").map((v) => v.trim()).filter(Boolean);
      else if (source === "column") base.fromColumn = other;
      else base.dependsOn = { column: other, map: dependentMapFromTable(df, other, column) };
    } else if (kind === "custom") base.formula = formula.trim();
    else {
      base.operator = operator;
      base.min = kind === "number" || kind === "length" ? Number(min) : min.trim();
      if (two) base.max = kind === "number" || kind === "length" ? Number(max) : max.trim();
      if (kind === "number") base.whole = whole;
    }
    onChange([...rules, base]);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl" data-testid="entry-rules">
        <DialogHeader>
          <DialogTitle>Entry rules</DialogTitle>
          <DialogDescription>What may be typed in a cell. The rules are kept in this browser; the lists, ranges and lengths set in the schema apply too.</DialogDescription>
        </DialogHeader>
        <ul className="max-h-36 space-y-1 overflow-auto text-xs">
          {[...fixed.map((r) => ({ r, fixed: true })), ...rules.map((r) => ({ r, fixed: false }))].map(({ r, fixed: isFixed }) => (
            <li key={r.id} className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1">
              <span className="min-w-0 truncate">{describeEntry(r)}{r.alert && r.alert.style !== "stop" ? ` (${r.alert.style})` : ""}{isFixed ? " · from the schema" : ""}</span>
              {!isFixed && <button type="button" onClick={() => onChange(rules.filter((x) => x.id !== r.id))} aria-label={`Remove the rule: ${describeEntry(r)}`}>Remove</button>}
            </li>
          ))}
          {rules.length + fixed.length === 0 && <li className="text-muted-foreground">No rules yet.</li>}
        </ul>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <label className="grid gap-0.5">Column<select className={field} aria-label="Column" value={column} onChange={(e) => setColumn(e.target.value)}>{names.map((n) => <option key={n}>{n}</option>)}</select></label>
          <label className="grid gap-0.5">Allow<select className={field} aria-label="Allow" value={kind} onChange={(e) => setKind(e.target.value as EntryRule["kind"])}>
            <option value="list">A list of choices</option><option value="number">A number</option><option value="date">A date</option><option value="time">A time</option><option value="length">A text length</option><option value="custom">A formula</option>
          </select></label>
          {kind === "list" && (
            <>
              <label className="grid gap-0.5">Choices from<select className={field} aria-label="Choices from" value={source} onChange={(e) => setSource(e.target.value as typeof source)}><option value="typed">Typed in</option><option value="column">The values of a column</option><option value="depends">Depending on another column of the row</option></select></label>
              {source === "typed" ? <label className="grid gap-0.5">The choices (separated by commas)<input className={field} aria-label="The choices" value={typed} onChange={(e) => setTyped(e.target.value)} /></label>
                : <label className="grid gap-0.5">{source === "column" ? "Column" : "Depends on"}<select className={field} aria-label="Other column" value={other} onChange={(e) => setOther(e.target.value)}>{names.filter((n) => n !== column).map((n) => <option key={n}>{n}</option>)}</select></label>}
            </>
          )}
          {(kind === "number" || kind === "date" || kind === "time" || kind === "length") && (
            <>
              <label className="grid gap-0.5">Is<select className={field} aria-label="Condition" value={operator} onChange={(e) => setOperator(e.target.value as EntryOperator)}>{OPERATORS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
              <label className="grid gap-0.5">{two ? "From" : "Value"}<input className={field} aria-label="Limit" type={kind === "date" ? "date" : kind === "time" ? "time" : "text"} value={min} onChange={(e) => setMin(e.target.value)} /></label>
              {two && <label className="grid gap-0.5">To<input className={field} aria-label="Upper limit" type={kind === "date" ? "date" : kind === "time" ? "time" : "text"} value={max} onChange={(e) => setMax(e.target.value)} /></label>}
              {kind === "number" && <label className="flex items-center gap-1.5"><input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} /> Whole numbers only</label>}
            </>
          )}
          {kind === "custom" && <label className="col-span-2 grid gap-0.5">The formula that must hold, over the columns of the row<input className={field} aria-label="Formula" placeholder="[qty] > 0" value={formula} onChange={(e) => setFormula(e.target.value)} /></label>}
          <label className="grid gap-0.5">Message while typing (title)<input className={field} aria-label="Input message title" value={inputTitle} onChange={(e) => setInputTitle(e.target.value)} /></label>
          <label className="grid gap-0.5">Message while typing<input className={field} aria-label="Input message" value={inputMessage} onChange={(e) => setInputMessage(e.target.value)} /></label>
          <label className="grid gap-0.5">When a value is not allowed<select className={field} aria-label="Alert" value={style} onChange={(e) => setStyle(e.target.value as AlertStyle)}><option value="stop">Stop: do not take it</option><option value="warning">Warning: ask first</option><option value="information">Information: take it, with a note</option></select></label>
          <label className="grid gap-0.5">Alert message<input className={field} aria-label="Alert message" value={alertMessage} onChange={(e) => setAlertMessage(e.target.value)} /></label>
        </div>
        <HubButton variant="outline" size="sm" disabled={!ready} onClick={add}>Add the rule</HubButton>
      </DialogContent>
    </Dialog>
  );
}
