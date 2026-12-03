"use client";
import { ColumnSinglePicker } from "./ColumnSinglePicker";
import { useSchemaContext } from "../../schema/SchemaContext";
import { Plus, X } from "lucide-react";
import { Button } from "../../../ui/button";
import { Input } from "../../../ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../../ui/select";
import { useSchemaColumnNames } from "./useSchemaColumns";
import type {
  FilterOperator,
  FilterCondition,
} from "../../../../lib/ml/preprocessing/types";

export type { FilterOperator, FilterCondition };

const OPERATORS: { value: FilterOperator; label: string }[] = [
  { value: "eq", label: "=" },
  { value: "neq", label: "≠" },
  { value: "gt", label: ">" },
  { value: "lt", label: "<" },
  { value: "gte", label: "≥" },
  { value: "lte", label: "≤" },
  { value: "contains", label: "contains" },
  { value: "starts_with", label: "starts with" },
  { value: "ends_with", label: "ends with" },
  { value: "is_null", label: "is null" },
  { value: "is_not_null", label: "is not null" },
  { value: "in_list", label: "is one of (comma-separated)" },
  { value: "not_in_list", label: "is none of (comma-separated)" },
  { value: "between", label: "between" },
];

const NO_VALUE_OPS = new Set<FilterOperator>(["is_null", "is_not_null"]);

interface ConditionsFieldProps {
  value: FilterCondition[];
  onChange: (value: FilterCondition[]) => void;
}

export function ConditionsField({ value, onChange }: ConditionsFieldProps) {
  const { explicitChoices } = useSchemaContext();
  const columns = useSchemaColumnNames();
  const conditions = value ?? [];

  const update = (index: number, patch: Partial<FilterCondition>) => {
    onChange(conditions.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  };

  return (
    <div className="space-y-2">
      {conditions.map((cond, i) => (
        <div
          key={i}
          className="flex flex-wrap items-center gap-1.5 rounded border p-1.5"
        >
          <ColumnSinglePicker
            value={cond.column}
            onChange={(v) => update(i, { column: v })}
            label="Filter column"
            names={columns}
            className="w-[160px]"
          />
          <Select
            value={cond.operator}
            onValueChange={(v) => update(i, { operator: v as FilterOperator })}
          >
            <SelectTrigger className="h-8 w-[170px] text-xs">
              <SelectValue placeholder="Operator…" />
            </SelectTrigger>
            <SelectContent>
              {OPERATORS.map((op) => (
                <SelectItem key={op.value} value={op.value} className="text-xs">
                  {op.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!NO_VALUE_OPS.has(cond.operator) && (
            <Input
              className="h-8 flex-1 min-w-[100px] text-xs"
              // A value list picked from a column header is a real list: shown joined, and edited back into a list.
              value={cond.values ? cond.values.join(", ") : (cond.value ?? "")}
              onChange={(e) =>
                update(
                  i,
                  cond.values
                    ? {
                        values: e.target.value
                          .split(",")
                          .map((v) => v.trim())
                          .filter(Boolean),
                      }
                    : { value: e.target.value },
                )
              }
              placeholder={
                cond.operator === "in_list" || cond.operator === "not_in_list"
                  ? "a, b, c"
                  : "value"
              }
            />
          )}
          {cond.operator === "between" && (
            <Input
              className="h-8 flex-1 min-w-[100px] text-xs"
              value={cond.valueTo ?? ""}
              onChange={(e) => update(i, { valueTo: e.target.value })}
              placeholder="and…"
            />
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 flex-shrink-0"
            onClick={() => onChange(conditions.filter((_, idx) => idx !== i))}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5"
        onClick={() =>
          onChange([
            ...conditions,
            {
              column: explicitChoices ? "" : (columns[0] ?? ""),
              operator: "eq",
              value: "",
            },
          ])
        }
      >
        <Plus className="h-3.5 w-3.5" />
        Add condition
      </Button>
    </div>
  );
}
