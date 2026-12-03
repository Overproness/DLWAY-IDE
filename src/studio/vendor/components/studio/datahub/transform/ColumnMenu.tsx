"use client";

// The caret on every column header of the Transform grid — Excel's filter menu and Power Query's column menu in one: sort, filter by a
// condition that follows the column's type (text, numbers, dates), the full list of the column's values with how often each occurs (tick to keep, ✎ to rename a value
// everywhere; a date column shows a year → month → day tree instead), rename and remove the column, change its type. Every action becomes a step (see
// lib/dataHub/transform/columnActions.ts), so removing the step undoes it. A column that has a filter shows a funnel on its caret, and the menu offers to clear it.

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownAZ, ArrowUpZA, ChevronDown, ChevronRight, Filter, FilterX, Pencil, Trash2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { typeLabel } from "@/lib/ml/preprocessing/castAnalysis";
import type { CastTargetType } from "@/lib/ml/preprocessing/transforms/structural/castType";
import type { ColumnType, FilterCondition, FilterOperator } from "@/lib/ml/preprocessing/types";
import type { DistinctValues } from "@/lib/dataHub/transform/distinctValues";
import type { ValueSelection } from "@/lib/dataHub/transform/columnActions";
import { buildDateTree, daysOf, prefixesForTicked, type DateTreeNode, type DayCounts } from "@/lib/dataHub/transform/dateTree";
import { RELATIVE_RANGES, relativeRange } from "@/lib/ml/preprocessing/transforms/row/filterDates";
import { formatCompact } from "../ui/format";

export interface ColumnMenuActions {
  onSort: (direction: "asc" | "desc") => void;
  onKeep: (selection: ValueSelection) => void;
  onCondition: (condition: FilterCondition) => void;
  onReplace: (from: string[], to: string) => void;
  onRename: () => void;
  onRemove: () => void;
  onChangeType: (target: CastTargetType) => void;
  /** Take this column's filters out of the recipe. */
  onClearFilter?: () => void;
}

interface ColumnMenuProps extends ColumnMenuActions {
  columnName: string;
  columnType?: ColumnType;
  /** The recipe filters this column. */
  filtered?: boolean;
  /** The column's values, for the checklist. Called when the menu opens and as the search box changes. */
  loadValues: (search: string) => Promise<DistinctValues>;
  /** The days a date column holds, for the year → month → day tree. Called when the menu of a date column opens. */
  loadDays?: () => Promise<DayCounts>;
}

const CAST_TARGETS: CastTargetType[] = ["float64", "int64", "string", "boolean", "datetime"];

const TEXT_OPERATORS: { value: FilterOperator; label: string }[] = [
  { value: "contains", label: "contains" },
  { value: "not_contains", label: "does not contain" },
  { value: "eq", label: "equals" },
  { value: "neq", label: "does not equal" },
  { value: "starts_with", label: "begins with" },
  { value: "ends_with", label: "ends with" },
  { value: "is_null", label: "is empty" },
  { value: "is_not_null", label: "is not empty" },
];
const NUMBER_OPERATORS: { value: FilterOperator; label: string }[] = [
  { value: "eq", label: "equals" },
  { value: "neq", label: "does not equal" },
  { value: "gt", label: "is greater than" },
  { value: "gte", label: "is at least" },
  { value: "lt", label: "is less than" },
  { value: "lte", label: "is at most" },
  { value: "between", label: "is between" },
  { value: "top_n", label: "is in the top…" },
  { value: "bottom_n", label: "is in the bottom…" },
  { value: "above_average", label: "is above average" },
  { value: "below_average", label: "is below average" },
  { value: "is_null", label: "is empty" },
  { value: "is_not_null", label: "is not empty" },
];
const DATE_OPERATORS: { value: FilterOperator; label: string }[] = [
  { value: "date_before", label: "is before" },
  { value: "date_after", label: "is after" },
  { value: "date_between", label: "is between" },
  { value: "is_null", label: "is empty" },
  { value: "is_not_null", label: "is not empty" },
];
const NO_VALUE = new Set<FilterOperator>(["is_null", "is_not_null", "above_average", "below_average"]);
const TWO_VALUES = new Set<FilterOperator>(["between", "date_between"]);

const item = "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-primary/10";

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function treeLabel(node: DateTreeNode): string {
  if (node.kind === "year") return node.key;
  if (node.kind === "month") return MONTH_NAMES[Number(node.key.slice(5, 7)) - 1] ?? node.key;
  return String(Number(node.key.slice(8, 10)));
}

/** A tick box that can be partly ticked (some of the days under a month or year). */
function TreeCheck({ state, label, onChange }: { state: boolean | "indeterminate"; label: string; onChange: () => void }) {
  return <Checkbox checked={state} onCheckedChange={onChange} aria-label={label} className="data-[state=indeterminate]:bg-primary/40" />;
}

export function ColumnMenu({ columnName, columnType, filtered, loadValues, loadDays, onSort, onKeep, onCondition, onReplace, onRename, onRemove, onChangeType, onClearFilter }: ColumnMenuProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [data, setData] = useState<DistinctValues | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [blankUnchecked, setBlankUnchecked] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [operator, setOperator] = useState<FilterOperator>("contains");
  const [operand, setOperand] = useState("");
  const [operandTo, setOperandTo] = useState("");
  // The year → month → day tree of a date column: the days it holds, the ones ticked, the branches opened.
  const [dayData, setDayData] = useState<DayCounts | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [blankTicked, setBlankTicked] = useState(true);
  const [opened, setOpened] = useState<Set<string>>(new Set());
  // The parent builds loadValues anew on every render; the effect below must not run again for that, only for open / search changes.
  const loadRef = useRef(loadValues);
  const loadDaysRef = useRef(loadDays);
  useEffect(() => {
    loadRef.current = loadValues;
    loadDaysRef.current = loadDays;
  }, [loadValues, loadDays]);

  const numeric = columnType === "float64" || columnType === "int64";
  const date = columnType === "datetime";
  const operators = numeric ? NUMBER_OPERATORS : date ? DATE_OPERATORS : TEXT_OPERATORS;
  const filterTitle = numeric ? "Number filters" : date ? "Date filters" : "Text filters";
  const sortLabels = numeric ? ["Smallest → Largest", "Largest → Smallest"] : date ? ["Oldest → Newest", "Newest → Oldest"] : ["A → Z", "Z → A"];
  const needsValue = !NO_VALUE.has(operator);
  const twoValues = TWO_VALUES.has(operator);

  const reset = () => {
    setSearch("");
    setData(null);
    setDayData(null);
    setError(null);
    setUnchecked(new Set());
    setBlankUnchecked(false);
    setTicked(new Set());
    setBlankTicked(true);
    setOpened(new Set());
    setRenaming(null);
    setOperator(numeric ? "eq" : date ? "date_after" : "contains");
    setOperand("");
    setOperandTo("");
  };

  // Read the values when the menu opens, and again (after a short pause for typing) as the search changes. A date column reads its days once, for the tree.
  useEffect(() => {
    if (!open) return;
    let live = true;
    if (date && loadDaysRef.current) {
      loadDaysRef.current().then(
        (result) => {
          if (!live) return;
          setDayData(result);
          setTicked(new Set(result.days.map((d) => d.day)));
          setError(null);
        },
        (err: unknown) => live && setError(err instanceof Error ? err.message : String(err)),
      );
      return () => {
        live = false;
      };
    }
    const timer = setTimeout(
      () => {
        loadRef.current(search).then(
          (result) => live && (setData(result), setError(null)),
          (err: unknown) => live && setError(err instanceof Error ? err.message : String(err)),
        );
      },
      search ? 250 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [open, search, date]);

  const searching = search.trim() !== "";
  const shown = useMemo(() => data?.values ?? [], [data]);
  const allShownChecked = shown.every((v) => !unchecked.has(v.value)) && (searching || !data || data.blanks === 0 || !blankUnchecked);
  const somethingChanged = unchecked.size > 0 || blankUnchecked;
  const tree = useMemo(() => (dayData ? buildDateTree(dayData.days) : []), [dayData]);
  const allDays = useMemo(() => (dayData ? dayData.days.map((d) => d.day) : []), [dayData]);
  const treeChanged = dayData !== null && (ticked.size !== allDays.length || (dayData.blanks > 0 && !blankTicked));

  const toggleAll = () => {
    if (allShownChecked) {
      setUnchecked(new Set(shown.map((v) => v.value)));
      setBlankUnchecked(true);
    } else {
      setUnchecked(new Set());
      setBlankUnchecked(false);
    }
  };
  const toggle = (value: string) =>
    setUnchecked((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  const stateOf = (node: DateTreeNode): boolean | "indeterminate" => {
    const days = daysOf(node);
    const on = days.filter((d) => ticked.has(d)).length;
    return on === 0 ? false : on === days.length ? true : "indeterminate";
  };
  const toggleNode = (node: DateTreeNode) =>
    setTicked((prev) => {
      const next = new Set(prev);
      const days = daysOf(node);
      if (days.every((d) => next.has(d))) days.forEach((d) => next.delete(d));
      else days.forEach((d) => next.add(d));
      return next;
    });
  const toggleOpen = (key: string) =>
    setOpened((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const close = () => setOpen(false);
  const apply = () => {
    if (!data) return;
    const checked = shown.filter((v) => !unchecked.has(v.value)).map((v) => v.value);
    // With a search typed, "OK" keeps the ticked results (Excel's "select all search results"). With the whole list showing it keeps what is
    // ticked; with a list too long to show whole it drops what was unticked, since the values nobody could see can't be named.
    if (searching) onKeep({ mode: "keep", values: checked, includeBlank: false });
    else if (data.limitHit) onKeep({ mode: "drop", values: [...unchecked] });
    else onKeep({ mode: "keep", values: checked, includeBlank: !blankUnchecked && data.blanks > 0 });
    close();
  };
  const applyTree = () => {
    if (!dayData) return;
    onCondition({ column: columnName, operator: "date_in", values: prefixesForTicked(tree, ticked), ...(blankTicked && dayData.blanks > 0 ? { includeBlank: true } : {}) });
    close();
  };
  const applyCondition = () => {
    const condition: FilterCondition = { column: columnName, operator, ...(needsValue ? { value: operand } : {}), ...(twoValues ? { valueTo: operandTo } : {}) };
    onCondition(condition);
    close();
  };
  const applyQuickRange = (id: (typeof RELATIVE_RANGES)[number]["id"]) => {
    const now = new Date();
    const { from, to } = relativeRange(id, { year: now.getFullYear(), month: now.getMonth() + 1, date: now.getDate() });
    onCondition({ column: columnName, operator: "date_between", value: from, valueTo: to });
    close();
  };
  const conditionReady = !needsValue || (operand.trim() !== "" && (!twoValues || operandTo.trim() !== ""));
  const dateInput = operator === "date_before" || operator === "date_after" || operator === "date_between";

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) reset();
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Menu for ${columnName}`}
          title={filtered ? "Filtered. Sort, filter and see the values" : "Sort, filter and see the values"}
          className={`ml-1 shrink-0 rounded p-0.5 hover:bg-foreground/10 hover:text-foreground ${filtered ? "text-primary" : "text-muted-foreground"}`}
        >
          {filtered ? <Filter className="h-3.5 w-3.5" data-testid="filter-funnel" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[340px] gap-0 p-0 font-sans text-foreground" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="flex flex-col p-1.5">
          <button type="button" className={item} onClick={() => (onSort("asc"), close())}>
            <ArrowDownAZ className="h-3.5 w-3.5 text-muted-foreground" />
            Sort {sortLabels[0]}
          </button>
          <button type="button" className={item} onClick={() => (onSort("desc"), close())}>
            <ArrowUpZA className="h-3.5 w-3.5 text-muted-foreground" />
            Sort {sortLabels[1]}
          </button>
          {filtered && onClearFilter && (
            <button type="button" className={item} onClick={() => (onClearFilter(), close())}>
              <FilterX className="h-3.5 w-3.5 text-muted-foreground" />
              Clear filter from “{columnName}”
            </button>
          )}
          <button type="button" className={item} onClick={() => (onRename(), close())}>
            <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
            Rename column
          </button>
          <button type="button" className={item} onClick={() => (onRemove(), close())}>
            <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
            Remove column
          </button>
        </div>

        <div className="border-t px-3 py-2">
          <div className="mb-1 text-[11px] font-medium text-muted-foreground">Change type</div>
          <Select value="" onValueChange={(v) => (onChangeType(v as CastTargetType), close())}>
            <SelectTrigger className="h-7 text-xs" aria-label={`Change the type of ${columnName}`}>
              <SelectValue placeholder={`Now: ${typeLabel(columnType)}`} />
            </SelectTrigger>
            <SelectContent>
              {CAST_TARGETS.map((t) => (
                <SelectItem key={t} value={t} className="text-xs">
                  {typeLabel(t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="border-t px-3 py-2">
          <div className="mb-1 text-[11px] font-medium text-muted-foreground">
            {filterTitle}: keep rows where {columnName}…
          </div>
          <div className="flex items-center gap-1.5">
            <Select
              value={operator}
              onValueChange={(v) => {
                setOperator(v as FilterOperator);
                if ((v === "top_n" || v === "bottom_n") && operand.trim() === "") setOperand("10");
              }}
            >
              <SelectTrigger className="h-7 w-[132px] shrink-0 text-xs" aria-label="Condition">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {operators.map((o) => (
                  <SelectItem key={o.value} value={o.value} className="text-xs">
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {needsValue && (
              <Input
                className="h-7 min-w-0 flex-1 text-xs"
                type={dateInput ? "date" : "text"}
                value={operand}
                onChange={(e) => setOperand(e.target.value)}
                placeholder={operator === "top_n" || operator === "bottom_n" ? "how many" : "value"}
                aria-label="Condition value"
                onKeyDown={(e) => e.key === "Enter" && conditionReady && applyCondition()}
              />
            )}
            {twoValues && <Input className="h-7 min-w-0 flex-1 text-xs" type={dateInput ? "date" : "text"} value={operandTo} onChange={(e) => setOperandTo(e.target.value)} placeholder="and" aria-label="Upper value" />}
            <button type="button" disabled={!conditionReady} onClick={applyCondition} className="h-7 shrink-0 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground disabled:opacity-40">
              Apply
            </button>
          </div>
          {date && (
            <div className="mt-1.5 flex flex-wrap gap-1" role="group" aria-label="Quick date ranges">
              {RELATIVE_RANGES.map((r) => (
                <button key={r.id} type="button" onClick={() => applyQuickRange(r.id)} className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:border-primary/50 hover:text-foreground">
                  {r.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {date && loadDays ? (
          <div className="border-t px-3 py-2">
            {error ? (
              <p className="py-3 text-xs text-hub-danger">{error}</p>
            ) : !dayData ? (
              <p className="py-3 text-xs text-muted-foreground">Reading the dates…</p>
            ) : dayData.limitHit ? (
              <p className="py-2 text-xs text-muted-foreground">This column holds too many different days to list. Use the date filters above.</p>
            ) : (
              <>
                <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-xs font-medium hover:bg-primary/10">
                  <TreeCheck state={ticked.size === allDays.length ? true : ticked.size === 0 ? false : "indeterminate"} label="Select all" onChange={() => setTicked(ticked.size === allDays.length ? new Set() : new Set(allDays))} />
                  (Select all)
                </label>
                <div className="max-h-52 overflow-y-auto" role="tree" aria-label={`Dates of ${columnName}`}>
                  {tree.map((year) => (
                    <div key={year.key}>
                      <TreeRow node={year} depth={0} state={stateOf(year)} open={opened.has(year.key)} onToggle={() => toggleNode(year)} onOpen={() => toggleOpen(year.key)} />
                      {opened.has(year.key) &&
                        year.children.map((month) => (
                          <div key={month.key}>
                            <TreeRow node={month} depth={1} state={stateOf(month)} open={opened.has(month.key)} onToggle={() => toggleNode(month)} onOpen={() => toggleOpen(month.key)} />
                            {opened.has(month.key) && month.children.map((day) => <TreeRow key={day.key} node={day} depth={2} state={stateOf(day)} open={false} onToggle={() => toggleNode(day)} />)}
                          </div>
                        ))}
                    </div>
                  ))}
                  {dayData.blanks > 0 && (
                    <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-xs hover:bg-primary/10">
                      <Checkbox checked={blankTicked} onCheckedChange={() => setBlankTicked((b) => !b)} aria-label="Blanks" />
                      <span className="flex-1 italic text-muted-foreground">(Blanks)</span>
                      <span className="tabular-nums text-muted-foreground">{formatCompact(dayData.blanks)}</span>
                    </label>
                  )}
                </div>
                <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">
                  {formatCompact(allDays.length)} different day{allDays.length === 1 ? "" : "s"}.{" "}
                  {dayData.source === "preview" ? `Counted over the ${formatCompact(dayData.rows)} rows of the preview.` : `Counted over all ${formatCompact(dayData.rows)} rows.`}
                </p>
                <div className="mt-2 flex justify-end gap-2">
                  <button type="button" onClick={close} className="h-7 rounded-md border px-3 text-xs hover:bg-foreground/5">
                    Cancel
                  </button>
                  <button type="button" disabled={!treeChanged || (ticked.size === 0 && !(blankTicked && dayData.blanks > 0))} onClick={applyTree} className="h-7 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-40">
                    OK
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="border-t px-3 py-2">
            <Input className="mb-1.5 h-7 text-xs" placeholder="Search values" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search values" />
            {error ? (
              <p className="py-3 text-xs text-hub-danger">{error}</p>
            ) : !data ? (
              <p className="py-3 text-xs text-muted-foreground">Reading the values…</p>
            ) : (
              <>
                <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-xs font-medium hover:bg-primary/10">
                  <Checkbox checked={allShownChecked} onCheckedChange={toggleAll} aria-label={searching ? "Select all search results" : "Select all"} />
                  {searching ? "(Select all search results)" : "(Select all)"}
                </label>
                <div className="max-h-52 overflow-y-auto" role="listbox" aria-label={`Values of ${columnName}`}>
                  {shown.map((v) => (
                    <div key={v.value} className="group flex items-center gap-2 rounded px-1 py-0.5 text-xs hover:bg-primary/10">
                      {renaming === v.value ? (
                        <input
                          autoFocus
                          defaultValue={v.value}
                          aria-label={`New value for ${v.value}`}
                          className="h-6 min-w-0 flex-1 rounded border border-primary/60 bg-background px-1 text-xs outline-none"
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              const next = e.currentTarget.value;
                              if (next !== v.value && next.trim() !== "") {
                                onReplace([v.value], next);
                                close();
                              } else setRenaming(null);
                            } else if (e.key === "Escape") setRenaming(null);
                          }}
                          onBlur={() => setRenaming(null)}
                        />
                      ) : (
                        <>
                          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-0.5">
                            <Checkbox checked={!unchecked.has(v.value)} onCheckedChange={() => toggle(v.value)} aria-label={v.value} />
                            <span className="truncate" title={v.value}>
                              {v.value}
                            </span>
                          </label>
                          <span className="shrink-0 tabular-nums text-muted-foreground">{formatCompact(v.count)}</span>
                          <button type="button" aria-label={`Rename ${v.value} everywhere`} title="Rename this value everywhere" onClick={() => setRenaming(v.value)} className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 hover:text-foreground focus:opacity-100 group-hover:opacity-100">
                            <Pencil className="h-3 w-3" />
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                  {!searching && data.blanks > 0 && (
                    <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-xs hover:bg-primary/10">
                      <Checkbox checked={!blankUnchecked} onCheckedChange={() => setBlankUnchecked((b) => !b)} aria-label="Blanks" />
                      <span className="flex-1 italic text-muted-foreground">(Blanks)</span>
                      <span className="tabular-nums text-muted-foreground">{formatCompact(data.blanks)}</span>
                    </label>
                  )}
                  {shown.length === 0 && <p className="py-2 text-xs text-muted-foreground">No value matches “{search}”.</p>}
                </div>
                <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">
                  {data.limitHit ? `Showing the ${formatCompact(shown.length)} most common of ${formatCompact(data.totalDistinct)} values. Search for others.` : `All ${formatCompact(data.totalDistinct)} value${data.totalDistinct === 1 ? "" : "s"} shown.`}{" "}
                  {data.source === "preview" ? `Counted over the ${formatCompact(data.rows)} rows of the preview.` : `Counted over all ${formatCompact(data.rows)} rows.`}
                </p>
                <div className="mt-2 flex justify-end gap-2">
                  <button type="button" onClick={close} className="h-7 rounded-md border px-3 text-xs hover:bg-foreground/5">
                    Cancel
                  </button>
                  <button type="button" disabled={!somethingChanged && !searching} onClick={apply} className="h-7 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-40">
                    OK
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** One year, month or day of the date tree: a tick box, an arrow to open what is under it, the name and how many rows. */
function TreeRow({ node, depth, state, open, onToggle, onOpen }: { node: DateTreeNode; depth: number; state: boolean | "indeterminate"; open: boolean; onToggle: () => void; onOpen?: () => void }) {
  return (
    <div className="flex items-center gap-1.5 rounded px-1 py-0.5 text-xs hover:bg-primary/10" style={{ paddingLeft: 4 + depth * 16 }} role="treeitem" aria-selected={state === true} aria-expanded={onOpen ? open : undefined}>
      {onOpen ? (
        <button type="button" aria-label={`${open ? "Collapse" : "Expand"} ${node.key}`} onClick={onOpen} className="grid h-4 w-4 shrink-0 place-items-center text-muted-foreground hover:text-foreground">
          <ChevronRight className={`h-3 w-3 transition-transform ${open ? "rotate-90" : ""}`} />
        </button>
      ) : (
        <span className="h-4 w-4 shrink-0" />
      )}
      <TreeCheck state={state} label={node.key} onChange={onToggle} />
      <span className="flex-1 truncate">{treeLabel(node)}</span>
      <span className="shrink-0 tabular-nums text-muted-foreground">{formatCompact(node.count)}</span>
    </div>
  );
}
