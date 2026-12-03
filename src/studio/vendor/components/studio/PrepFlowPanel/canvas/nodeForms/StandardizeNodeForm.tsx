"use client";
import { useMemo, useState } from "react";
import { Label } from "../../../../ui/label";
import { Input } from "../../../../ui/input";
import { Button } from "../../../../ui/button";
import { Checkbox } from "../../../../ui/checkbox";
import { ScrollArea } from "../../../../ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../../../ui/select";
import { getDistinctValuesForColumn } from "../../../../../lib/ml/preprocessing/columnValues";
import { groupSimilarValues } from "../../../../../lib/ml/preprocessing/valueSimilarity";
import { MappingsField } from "../../fields/MappingsField";
import type { ValueMapping } from "../../../../../lib/ml/preprocessing/types";
import type { NodeFormProps } from "./types";

/** Standardize Values config (PLAN §4.4): column selector, the same paginated/searchable
 *  unique-value checklist as the grid header's Standardize dropdown (getDistinctValuesForColumn
 *  + groupSimilarValues), "Add Mapping" to accumulate mapping groups into the draft before
 *  Apply, existing groups editable/removable below (MappingsField), and unmapped-value
 *  behavior. */
export function StandardizeNodeForm({
  draftParams,
  onChange,
  inputDfs,
  explicitChoices = false,
}: NodeFormProps) {
  const params = draftParams as {
    column?: string;
    mappings?: ValueMapping[];
    unmappedBehavior?: "leave_as_is" | "set_null";
  };
  const df = inputDfs[0];
  const columns = df?.columns.map((c) => c.name) ?? [];
  const column = params.column ?? "";

  const [search, setSearch] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [renameTo, setRenameTo] = useState("");

  const set = (patch: Record<string, unknown>) =>
    onChange({ ...draftParams, ...patch });

  const result = useMemo(
    () =>
      df && column
        ? getDistinctValuesForColumn(df, column, { search, limit: 1000 })
        : null,
    [df, column, search],
  );
  const similarGroups = useMemo(
    () =>
      result ? groupSimilarValues(result.entries.map((e) => e.value)) : [],
    [result],
  );
  const groupedIndex = useMemo(() => {
    const map = new Map<number, number>();
    similarGroups.forEach((g, gi) =>
      g.memberIndices.forEach((mi) => map.set(mi, gi)),
    );
    return map;
  }, [similarGroups]);

  const toggleValue = (value: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  };

  const addMapping = () => {
    if (checked.size === 0 || !renameTo.trim()) return;
    const mappings = [
      ...(params.mappings ?? []),
      { fromValues: [...checked], toValue: renameTo.trim() },
    ];
    set({ mappings });
    setChecked(new Set());
    setRenameTo("");
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Label className="text-xs font-medium">Column *</Label>
        <Select
          value={column}
          onValueChange={(v) => {
            set({ column: v });
            setChecked(new Set());
          }}
        >
          <SelectTrigger className="h-8 text-xs">
            <SelectValue placeholder="Select column…" />
          </SelectTrigger>
          <SelectContent>
            {columns.map((c) => (
              <SelectItem key={c} value={c} className="text-xs">
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {column && result && (
        <div className="space-y-2">
          <Label className="text-xs font-medium">Unique values</Label>
          <Input
            className="h-7 text-xs"
            placeholder="Search values…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <ScrollArea className="h-[160px] rounded border">
            <div className="p-1">
              {result.entries.map((entry, i) => {
                const groupIndex = groupedIndex.get(i);
                const isFirstInGroup =
                  groupIndex != null &&
                  similarGroups[groupIndex].memberIndices[0] === i;
                return (
                  <div key={entry.value}>
                    {isFirstInGroup && i > 0 && (
                      <div
                        className="my-1 border-t border-dashed"
                        title="These look similar"
                      />
                    )}
                    <label className="flex items-center gap-1.5 rounded px-1 py-0.5 text-xs hover:bg-muted">
                      <Checkbox
                        checked={checked.has(entry.value)}
                        onCheckedChange={() => toggleValue(entry.value)}
                      />
                      <span className="flex-1 truncate">{entry.value}</span>
                      <span className="text-muted-foreground">
                        {entry.count}
                      </span>
                    </label>
                  </div>
                );
              })}
              {result.entries.length === 0 && (
                <p className="p-2 text-xs text-muted-foreground">
                  No values match.
                </p>
              )}
            </div>
          </ScrollArea>
          {result.limitHit && (
            <p className="text-[10px] text-warning">
              Limit of 1000 values reached, refine your search.
            </p>
          )}

          <div className="flex items-center gap-1.5">
            <Input
              className="h-7 flex-1 text-xs"
              placeholder="Rename selected to…"
              value={renameTo}
              onChange={(e) => setRenameTo(e.target.value)}
            />
            <Button
              size="sm"
              disabled={checked.size === 0 || !renameTo.trim()}
              onClick={addMapping}
            >
              Add mapping ({checked.size})
            </Button>
          </div>
        </div>
      )}

      <div className="space-y-1">
        <Label className="text-xs font-medium">
          Mapping groups
          {params.mappings?.length ? ` (${params.mappings.length})` : ""}
        </Label>
        <MappingsField
          value={params.mappings ?? []}
          onChange={(v) => set({ mappings: v })}
        />
      </div>

      <div className="space-y-1">
        <Label className="text-xs font-medium">
          Values not covered by any mapping
        </Label>
        <Select
          value={
            params.unmappedBehavior ?? (explicitChoices ? "" : "leave_as_is")
          }
          onValueChange={(v) =>
            set({ unmappedBehavior: v as "leave_as_is" | "set_null" })
          }
        >
          <SelectTrigger className="h-8 text-xs">
            <SelectValue placeholder="Choose an option…" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="leave_as_is" className="text-xs">
              Leave as-is
            </SelectItem>
            <SelectItem value="set_null" className="text-xs">
              Set to null
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
