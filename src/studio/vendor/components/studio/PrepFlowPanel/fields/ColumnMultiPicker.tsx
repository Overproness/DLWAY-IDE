"use client";
import { useMemo, useState } from "react";
import type { ColumnType } from "../../../../lib/ml/preprocessing/types";
import { ColumnTypeIcon } from "../ColumnTypeIcon";

export interface PickerColumn {
  name: string;
  type: ColumnType;
  uniqueCount?: number;
  nullable?: boolean;
  sampleValues?: (string | number | null)[];
  missingCount?: number;
}

interface ColumnMultiPickerProps {
  explicit?: boolean;
  columns: PickerColumn[];
  value: string[];
  onChange: (next: string[]) => void;
  /** Types this setting works on. Other columns are still listed, marked, and left out of "Select all". */
  acceptedTypes?: ColumnType[];
  /** Said under the list when nothing is picked, e.g. "Nothing picked means every column." */
  emptyMeans?: string;
  /** A value that is no longer a column (one that was renamed or dropped upstream): shown so it can be removed. */
  keepUnknown?: boolean;
}

const GROUPS: { id: string; label: string; types: ColumnType[] }[] = [
  { id: "text", label: "All text", types: ["string", "text"] },
  { id: "number", label: "All numbers", types: ["float64", "int64"] },
  { id: "date", label: "All dates", types: ["datetime"] },
  { id: "boolean", label: "All true/false", types: ["boolean"] },
];

const SHOW_SEARCH_ABOVE = 8;

/** The one column checklist every tool uses. Beyond ticking columns one by one it has Select all, Clear and Invert, a count,
 *  shortcuts for a whole kind of column ("All numbers"), and a search box once the list is long. Select all and the shortcuts work on
 *  what the search currently shows. */
export function ColumnMultiPicker({
  columns,
  value,
  onChange,
  acceptedTypes,
  emptyMeans,
  keepUnknown = true,
  explicit = false,
}: ColumnMultiPickerProps) {
  const [search, setSearch] = useState("");
  const selected = useMemo(() => new Set(value), [value]);
  const known = useMemo(() => new Set(columns.map((c) => c.name)), [columns]);
  const compatible = (c: PickerColumn) =>
    !acceptedTypes?.length || acceptedTypes.includes(c.type);
  const needle = search.trim().toLowerCase();
  const shown = useMemo(
    () =>
      needle
        ? columns.filter((c) => c.name.toLowerCase().includes(needle))
        : columns,
    [columns, needle],
  );
  const presentGroups = GROUPS.filter((g) =>
    columns.some((c) => g.types.includes(c.type)),
  );
  const unknownSelected = keepUnknown
    ? value.filter((name) => !known.has(name))
    : [];

  const commit = (names: Set<string>) => {
    // Keep the dataset's own column order, then any value that no longer matches a column.
    onChange([
      ...columns.filter((c) => names.has(c.name)).map((c) => c.name),
      ...unknownSelected.filter((n) => names.has(n)),
    ]);
  };
  const selectable = shown.filter(compatible);
  const targets = explicit
    ? selectable
    : selectable.length > 0
      ? selectable
      : shown;

  const toggle = (name: string) => {
    const next = new Set(selected);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    commit(next);
  };
  const selectAll = () =>
    commit(new Set([...selected, ...targets.map((c) => c.name)]));
  const clear = () => {
    const shownNames = new Set(shown.map((c) => c.name));
    commit(new Set([...selected].filter((n) => !shownNames.has(n))));
  };
  const invert = () => {
    const next = new Set(selected);
    for (const c of targets) {
      if (next.has(c.name)) next.delete(c.name);
      else next.add(c.name);
    }
    commit(next);
  };
  const selectGroup = (types: ColumnType[]) =>
    commit(
      new Set([
        ...selected,
        ...shown
          .filter((c) => types.includes(c.type) && compatible(c))
          .map((c) => c.name),
      ]),
    );

  const bulk =
    "rounded px-1.5 py-0.5 text-[11px] text-primary hover:bg-primary/10 disabled:opacity-40 disabled:hover:bg-transparent";

  if (columns.length === 0)
    return (
      <div className="rounded-md border p-2 text-xs text-muted-foreground">
        Load a dataset to see columns
      </div>
    );

  return (
    <div
      className="flex flex-col gap-1.5 rounded-md border p-2"
      data-testid="column-multi-picker"
    >
      <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
        <span
          className="mr-1 text-[11px] tabular-nums text-muted-foreground"
          aria-live="polite"
        >
          {value.length} of {columns.length} selected
        </span>
        <button
          type="button"
          className={bulk}
          onClick={selectAll}
          disabled={
            targets.length === 0 || targets.every((c) => selected.has(c.name))
          }
        >
          {explicit ? "All compatible columns" : "Select all"}
        </button>
        <button
          type="button"
          className={bulk}
          onClick={clear}
          disabled={
            !shown.some((c) => selected.has(c.name)) &&
            unknownSelected.length === 0
          }
        >
          Clear
        </button>
        <button
          type="button"
          className={bulk}
          onClick={invert}
          disabled={targets.length === 0}
        >
          Invert
        </button>
        {presentGroups.length > 1 &&
          presentGroups.map((g) => (
            <button
              key={g.id}
              type="button"
              className={`${bulk} text-muted-foreground`}
              onClick={() => selectGroup(g.types)}
            >
              {g.label}
            </button>
          ))}
      </div>
      {columns.length > SHOW_SEARCH_ABOVE && (
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search columns…"
          aria-label="Search columns"
          className="h-7 w-full rounded-md border bg-background px-2 text-xs outline-none focus:border-primary/60"
        />
      )}
      <div className="flex max-h-44 flex-wrap gap-1 overflow-y-auto">
        {shown.map((col) => {
          const on = selected.has(col.name);
          const fits = compatible(col);
          return (
            <button
              key={col.name}
              type="button"
              aria-pressed={on}
              disabled={explicit && !fits && !on}
              onClick={() => toggle(col.name)}
              title={`${col.sampleValues?.length ? `Examples: ${col.sampleValues.map(String).join(", ")} · ` : ""}${col.missingCount !== undefined ? `${col.missingCount} missing · ` : ""}${col.type}${col.uniqueCount !== undefined ? ` · ${col.uniqueCount} unique` : ""}${col.nullable !== undefined ? ` · ${col.nullable ? "has empty cells" : "no empty cells"}` : ""}${fits ? "" : " · not a type this works on"}`}
              className={`inline-flex items-center gap-0.5 rounded border px-2 py-0.5 text-xs ${on ? "border-primary bg-primary text-primary-foreground" : fits ? "border-border" : "border-warning/40 text-warning"}`}
            >
              <ColumnTypeIcon type={col.type} />
              {col.name}
            </button>
          );
        })}
        {unknownSelected.map((name) => (
          <button
            key={`missing-${name}`}
            type="button"
            onClick={() => toggle(name)}
            title="This column isn't in the data any more. Click to remove it."
            className="inline-flex items-center rounded border border-destructive/50 px-2 py-0.5 text-xs text-destructive line-through"
          >
            {name}
          </button>
        ))}
        {shown.length === 0 && (
          <span className="text-xs text-muted-foreground">
            No column matches “{search}”.
          </span>
        )}
      </div>
      {value.length === 0 && emptyMeans && (
        <span className="text-[11px] text-muted-foreground">{emptyMeans}</span>
      )}
    </div>
  );
}
