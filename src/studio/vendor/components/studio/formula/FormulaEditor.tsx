"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FunctionSquare } from "lucide-react";
import { cn } from "@/lib/utils";
import { activeCallAt, applyCompletion, completionsAt, type ColumnInfo, type Completion } from "@/lib/formula/autocomplete";
import { signatureOf } from "@/lib/formula/catalog";
import { validateFormula } from "@/lib/formula/validate";
import { suggestFormulaFixes } from "@/lib/assist/fixes";
import { explainFormula } from "@/lib/assist/explain";
import { aggregateContextFor, evalNode, expressionFieldNames, parseExpression } from "@/components/studio/dashboard/calculatedFields";
import { FormulaBrowser } from "./FormulaBrowser";
import { fieldsFromDrag, insertFields, isFieldDrag } from "@/lib/formula/dragFields";

interface FormulaEditorProps {
  value: string;
  onChange: (value: string) => void;
  columns: ColumnInfo[];
  /** The measures saved on the dataset that this formula may name, like [Total Customers]: suggested beside the columns and not reported as missing columns. */
  measures?: readonly { name: string; expression: string }[];
  /** A few real rows, to show what the formula gives. */
  sampleRows?: Record<string, unknown>[];
  placeholder?: string;
  rows?: number;
  className?: string;
  /** Matches the labelled field it sits in. */
  id?: string;
  /** The name a screen reader gives the box, when the label beside it is not enough. */
  ariaLabel?: string;
}

const WHOLE_COLUMN_CALL = /\b(SUM|AVG|AVERAGE|MEAN|TOTAL|COUNT|COUNTA|COUNTROWS|COUNTBLANK|DISTINCTCOUNT|COUNTD|NUNIQUE|MEDIAN|MODE|STDEV|STD|STDDEV|STDEVP|VAR|VARP|PRODUCT|PERCENTILE|COUNTIF|SUMIF|AVERAGEIF|MINIF|MAXIF|DISTINCTCOUNTIF)\s*\(|\b(MIN|MAX)\s*\(\s*\[[^\]]*\]\s*\)/i;

/** The tallest the formula box grows to by itself, in pixels. */
const MAX_HEIGHT = 320;

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** Under the box when there is room, above it when there is not. `pointerEvents` is set because an open
 *  modal dialog turns pointer events off for everything drawn outside it. */
function listStyle(anchor: { left: number; top: number; bottom: number; width: number }): React.CSSProperties {
  const below = window.innerHeight - anchor.bottom - 8;
  const above = anchor.top - 8;
  const placeAbove = below < 200 && above > below;
  const maxHeight = Math.max(120, Math.min(256, placeAbove ? above : below));
  return {
    left: anchor.left,
    width: Math.max(anchor.width, 280),
    maxHeight,
    pointerEvents: "auto",
    ...(placeAbove ? { bottom: window.innerHeight - anchor.top + 4 } : { top: anchor.bottom + 4 }),
  };
}

function showValue(v: unknown): string {
  if (v === null || v === undefined || v === "") return "empty";
  if (typeof v === "number") return String(Number(v.toFixed(4)));
  return String(v);
}

/** What the formula gives for each sample row, or null when it cannot be shown. A formula that names a measure is not shown row by row: a measure is a number
 *  for all the rows, and a few sample rows would give a different number. */
function previewFor(text: string, rows: Record<string, unknown>[], measureNames: ReadonlySet<string>): string[] | null {
  if (!text.trim() || rows.length === 0 || WHOLE_COLUMN_CALL.test(text)) return null;
  if (measureNames.size > 0 && expressionFieldNames(text).some((name) => measureNames.has(name))) return null;
  try {
    const ast = parseExpression(text);
    const ctx = aggregateContextFor(rows);
    return rows.map((row) => showValue(evalNode(ast, row, ctx)));
  } catch {
    return null;
  }
}

/** A formula box that completes [column names] as you type, lists the functions available, shows
 *  the shape of the function you are inside, checks the formula as you go and opens a Formulas
 *  window for browsing functions. */
export function FormulaEditor({ value, onChange, columns, measures, sampleRows = [], placeholder, rows = 3, className, id, ariaLabel }: FormulaEditorProps) {
  const listId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const [caret, setCaret] = useState(value.length);
  const [focused, setFocused] = useState(false);
  const [forced, setForced] = useState(false);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [anchor, setAnchor] = useState<{ left: number; top: number; bottom: number; width: number } | null>(null);

  // Where the box is on screen. The suggestion list is drawn on the page itself, not inside the panel,
  // so a panel that scrolls or clips cannot cut it off.
  const measure = useCallback(() => {
    const rect = field.current?.getBoundingClientRect();
    if (rect) setAnchor({ left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width });
  }, []);

  // Measures are named like columns, so they join the list the editor completes and checks against. A column of the same name keeps its place.
  const fields = useMemo<ColumnInfo[]>(() => {
    if (!measures || measures.length === 0) return columns;
    const taken = new Set(columns.map((c) => c.name));
    return [...columns, ...measures.filter((m) => !taken.has(m.name)).map((m): ColumnInfo => ({ name: m.name, kind: "measure", type: "measure", detail: m.expression }))];
  }, [columns, measures]);
  const measureNames = useMemo(() => new Set((measures ?? []).map((m) => m.name)), [measures]);
  const columnNames = useMemo(() => fields.map((c) => c.name), [fields]);
  const position = `${value}\u0000${caret}`;
  const completion = useMemo(
    () => (focused && dismissed !== position ? completionsAt(value, caret, fields, forced) : null),
    [focused, dismissed, position, value, caret, fields, forced],
  );
  const call = useMemo(() => activeCallAt(value, caret), [value, caret]);

  // Errors wait until typing pauses, so half a formula is not shouted at.
  const settled = useDebounced(value, 600);
  const issues = useMemo(() => validateFormula(settled, columnNames), [settled, columnNames]);
  const preview = useMemo(() => (issues.length === 0 && settled === value ? previewFor(settled, sampleRows.slice(0, 3), measureNames) : null), [issues, settled, value, sampleRows, measureNames]);

  // The box grows with the formula, so a long one is shown in full instead of hidden behind a fixed number of lines. It starts at `rows` lines,
  // stops growing at MAX_HEIGHT (then scrolls), and is still resizable by hand.
  const fit = useCallback(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    const borders = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + borders, MAX_HEIGHT)}px`;
  }, []);
  useLayoutEffect(() => fit(), [fit, value, rows]);
  // A panel that gets wider or narrower changes how many lines the same formula takes.
  useEffect(() => {
    const el = field.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fit]);

  // After an edit that moves the caret (picking a suggestion, inserting a function) put it back.
  useLayoutEffect(() => {
    if (pendingCaret.current !== null && field.current) {
      field.current.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  });

  const listOpen = !!completion;
  useEffect(() => {
    if (!listOpen) return;
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [listOpen, measure]);

  const accept = (item: Completion) => {
    if (!completion) return;
    const next = applyCompletion(value, completion, item);
    pendingCaret.current = next.caret;
    setCaret(next.caret);
    setForced(false);
    setActive(0);
    onChange(next.text);
    field.current?.focus();
  };

  const insertAtCaret = (text: string) => {
    const el = field.current;
    const from = el?.selectionStart ?? value.length;
    const to = el?.selectionEnd ?? value.length;
    const next = value.slice(0, from) + text + value.slice(to);
    // Land inside the brackets of an inserted call that has nothing in it yet.
    const empty = text.endsWith("()");
    const at = from + (empty ? text.length - 1 : text.length);
    pendingCaret.current = at;
    setCaret(at);
    onChange(next);
    requestAnimationFrame(() => field.current?.focus());
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.code === "Space") {
      e.preventDefault();
      setDismissed(null);
      setForced(true);
      return;
    }
    if (!completion) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (i + 1) % completion.items.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i - 1 + completion.items.length) % completion.items.length);
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      accept(completion.items[Math.min(active, completion.items.length - 1)]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setDismissed(position);
      setForced(false);
    }
  };

  const activeIndex = completion ? Math.min(active, completion.items.length - 1) : -1;
  const shownIssues = issues.slice(0, 2);
  // a correction for what is wrong (lib/assist/fixes.ts), and the formula said in words (lib/assist/explain.ts) on request
  const fixes = useMemo(() => (issues.some((i) => i.level === "error") ? suggestFormulaFixes(settled, columnNames).slice(0, 2) : []), [issues, settled, columnNames]);
  const [explaining, setExplaining] = useState(false);
  const explanation = useMemo(() => {
    if (!explaining || !value.trim() || issues.some((i) => i.level === "error")) return null;
    try {
      return explainFormula(value);
    } catch {
      return null;
    }
  }, [explaining, value, issues]);
  const argIndex = call ? Math.min(call.argIndex, call.fn.args.length - 1) : -1;
  const currentArg = call && argIndex >= 0 ? call.fn.args[argIndex] : null;

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="relative">
        <textarea
          ref={field}
          id={id}
          aria-label={ariaLabel}
          rows={rows}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          value={value}
          placeholder={placeholder}
          role="combobox"
          aria-expanded={!!completion}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={completion ? `${listId}-${activeIndex}` : undefined}
          aria-invalid={shownIssues.some((i) => i.level === "error") || undefined}
          className="block w-full resize-y rounded-md border border-input bg-background px-2.5 py-2 font-mono text-xs leading-relaxed outline-none placeholder:text-muted-foreground/70 focus-visible:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20"
          onDragOver={(e) => {
            // a field dragged in is accepted here (the box would otherwise take the text of it wherever the pointer is)
            if (!isFieldDrag(e.dataTransfer)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            if (!dropping) setDropping(true);
          }}
          onDragLeave={() => setDropping(false)}
          onDrop={(e) => {
            setDropping(false);
            const names = fieldsFromDrag(e.dataTransfer);
            if (!names) return;
            e.preventDefault();
            const el = field.current;
            const next = insertFields(value, el?.selectionStart ?? value.length, el?.selectionEnd ?? value.length, names);
            pendingCaret.current = next.caret;
            setCaret(next.caret);
            onChange(next.text);
            requestAnimationFrame(() => field.current?.focus());
          }}
          data-field-drop={dropping || undefined}
          onChange={(e) => {
            setCaret(e.target.selectionStart);
            setForced(false);
            setActive(0);
            measure();
            onChange(e.target.value);
          }}
          onSelect={(e) => {
            setCaret(e.currentTarget.selectionStart);
            measure();
          }}
          onKeyDown={onKeyDown}
          onFocus={() => {
            setFocused(true);
            measure();
          }}
          onBlur={() => {
            setFocused(false);
            setForced(false);
          }}
        />
        {completion && anchor && typeof document !== "undefined" &&
          createPortal(
            <ul
              id={listId}
              role="listbox"
              aria-label="Suggestions"
              className="fixed z-[100] overflow-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-lg"
              style={listStyle(anchor)}
            >
              {completion.items.map((item, i) => (
                <li
                  key={`${item.kind}:${item.label}`}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === activeIndex}
                  // Mouse down, not click: the editor keeps focus, so the list does not vanish before the pick lands.
                  onMouseDown={(e) => {
                    e.preventDefault();
                    accept(item);
                  }}
                  onMouseEnter={() => setActive(i)}
                  className={cn("flex cursor-pointer items-baseline gap-2 rounded px-2 py-1 text-xs", i === activeIndex && "bg-primary/10 text-primary")}
                >
                  <span className="w-14 shrink-0 text-[9.5px] font-medium uppercase tracking-wider text-muted-foreground">
                    {item.kind}
                  </span>
                  <span className="shrink-0 font-mono">{item.kind === "column" || item.kind === "measure" ? `[${item.label}]` : item.label}</span>
                  {item.detail && <span className="min-w-0 truncate text-[11px] text-muted-foreground">{item.detail}</span>}
                </li>
              ))}
            </ul>,
            document.body,
          )}
      </div>

      <div className="flex min-h-[18px] flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <div className="min-w-0 flex-1 basis-40 break-words text-[11px] leading-snug text-muted-foreground [overflow-wrap:anywhere]">
          {call ? (
            <span>
              <span className="font-mono text-foreground/80">{signatureOf(call.fn)}</span>
              {currentArg?.hint ? <span>{`  ${currentArg.hint}`}</span> : <span>{`  ${call.fn.summary}`}</span>}
            </span>
          ) : (
            <span>
              Type <span className="font-mono">[</span> for a column{measureNames.size > 0 ? " or a measure" : ""}, or a letter for a function. Press Ctrl+Space to list everything.
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setExplaining((v) => !v)}
          aria-pressed={explaining}
          className="flex shrink-0 items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
        >
          Explain
        </button>
        <button
          type="button"
          onClick={() => setBrowserOpen(true)}
          className="flex shrink-0 items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
        >
          <FunctionSquare className="h-3 w-3" aria-hidden="true" />
          Formulas
        </button>
      </div>

      {shownIssues.map((issue) => (
        <div key={issue.message} role={issue.level === "error" ? "alert" : "status"} className={cn("break-words text-[11px] leading-snug", issue.level === "error" ? "text-destructive" : "text-warning")}>
          {issue.message}
        </div>
      ))}
      {fixes.map((fix) => (
        <div key={fix.formula} className="flex flex-wrap items-center gap-1.5 text-[11px] leading-snug text-muted-foreground">
          <span className="break-words">{fix.change}</span>
          <button type="button" onClick={() => onChange(fix.formula)} className="rounded border border-border px-1.5 py-0.5 font-mono text-[10.5px] text-foreground transition-colors hover:border-primary/40" aria-label={`Use ${fix.formula}`}>
            Use {fix.formula.length > 48 ? `${fix.formula.slice(0, 47)}…` : fix.formula}
          </button>
        </div>
      ))}
      {explanation && (
        <div className="break-words text-[11px] leading-snug text-foreground/80" data-explain="formula">
          {explanation}
        </div>
      )}
      {preview && (
        <div className="break-words text-[11px] leading-snug text-muted-foreground">
          On sample rows: <span className="font-mono text-foreground/80">{preview.join(", ")}</span>
        </div>
      )}

      <FormulaBrowser open={browserOpen} onOpenChange={setBrowserOpen} columns={columns} sampleRows={sampleRows} onInsert={insertAtCaret} />
    </div>
  );
}
