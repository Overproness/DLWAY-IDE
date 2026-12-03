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
import {
  useSchemaColumnNames,
  useSchemaRightColumnNames,
} from "./useSchemaColumns";
import type {
  Aggregation,
  AggregationFunction,
} from "../../../../lib/ml/preprocessing/types";

const FUNCTIONS: AggregationFunction[] = [
  "sum",
  "avg",
  "min",
  "max",
  "count",
  "count_all",
  "count_null",
  "count_distinct",
  "median",
  "mode",
  "std_dev",
  "std_dev_pop",
  "var",
  "var_pop",
  "product",
  "range",
  "percentile",
  "skewness",
  "kurtosis",
  "geo_mean",
  "harmonic_mean",
  "first",
  "last",
  "concat",
  "concat_distinct",
  "list",
  "list_distinct",
];

/** What each calculation is called for the person, not the id the step stores. */
const FUNCTION_LABELS: Record<AggregationFunction, string> = {
  sum: "Sum",
  avg: "Average",
  min: "Smallest",
  max: "Largest",
  count: "Count of values",
  count_all: "Count of rows",
  count_null: "Count of empty cells",
  count_distinct: "Count of different values",
  median: "Median",
  mode: "Most common value",
  std_dev: "Standard deviation",
  std_dev_pop: "Standard deviation (whole population)",
  var: "Variance",
  var_pop: "Variance (whole population)",
  product: "Product",
  range: "Range (largest minus smallest)",
  percentile: "Percentile",
  skewness: "Skewness",
  kurtosis: "Kurtosis",
  geo_mean: "Geometric mean",
  harmonic_mean: "Harmonic mean",
  first: "First",
  last: "Last",
  concat: "Join the values",
  concat_distinct: "Join the different values",
  list: "Collect the values into a list",
  list_distinct: "Collect the different values into a list",
};

/** The calculations that take one more setting, and what it asks for. */
const EXTRA_SETTING: Partial<
  Record<
    AggregationFunction,
    { placeholder: string; fallback: number | string }
  >
> = {
  percentile: { placeholder: "0 to 1", fallback: 0.9 },
  concat: { placeholder: "Separator", fallback: ", " },
  concat_distinct: { placeholder: "Separator", fallback: ", " },
};

interface AggregationsFieldProps {
  value: Aggregation[];
  onChange: (value: Aggregation[]) => void;
  /** Take the columns from the second table of a step that reads two. */
  source?: "right";
}

/** The name a calculation gets unless the person types another: "Sum of TotalCharges". */
export const autoOutputName = (
  fn: AggregationFunction,
  column: string,
): string => (column ? `${FUNCTION_LABELS[fn]} of ${column}` : "");

export function AggregationsField({
  value,
  onChange,
  source,
}: AggregationsFieldProps) {
  const own = useSchemaColumnNames();
  const second = useSchemaRightColumnNames();
  const { explicitChoices } = useSchemaContext();
  const columns = source === "right" ? second : own;
  const aggregations = value ?? [];

  const update = (index: number, patch: Partial<Aggregation>) => {
    onChange(
      aggregations.map((a, i) => {
        if (i !== index) return a;
        const next = { ...a, ...patch };
        // A name that is still the one made for the old column and calculation follows the new ones; one the person typed stays.
        const wasAuto =
          a.outputName === "" ||
          a.outputName === autoOutputName(a.function, a.column);
        // Moving to a calculation with its own setting gives it a starting value; moving to one without drops it.
        const setting =
          "function" in patch ? EXTRA_SETTING[next.function] : undefined;
        if ("function" in patch)
          next.arg = setting ? setting.fallback : undefined;
        return wasAuto && ("column" in patch || "function" in patch)
          ? { ...next, outputName: autoOutputName(next.function, next.column) }
          : next;
      }),
    );
  };

  return (
    <div className="space-y-2">
      {aggregations.map((a, i) => (
        <div
          key={i}
          className="flex flex-wrap items-center gap-1.5 rounded border p-1.5"
        >
          <ColumnSinglePicker
            value={a.column}
            onChange={(v) => update(i, { column: v })}
            label="Calculation column"
            names={columns}
            source={source}
            className="w-[160px]"
          />
          <Select
            value={a.function}
            onValueChange={(v) =>
              update(i, { function: v as AggregationFunction })
            }
          >
            <SelectTrigger className="h-8 w-[110px] text-xs">
              <SelectValue placeholder="Function…" />
            </SelectTrigger>
            <SelectContent>
              {FUNCTIONS.map((f) => (
                <SelectItem key={f} value={f} className="text-xs">
                  {FUNCTION_LABELS[f]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {EXTRA_SETTING[a.function] ? (
            <Input
              className="h-8 w-[80px] text-xs"
              value={a.arg === undefined ? "" : String(a.arg)}
              placeholder={EXTRA_SETTING[a.function]!.placeholder}
              onChange={(e) =>
                update(i, {
                  arg:
                    a.function === "percentile"
                      ? e.target.value === ""
                        ? undefined
                        : Number(e.target.value)
                      : e.target.value,
                })
              }
            />
          ) : null}
          <Input
            className="h-8 flex-1 min-w-[100px] text-xs"
            value={a.outputName}
            placeholder="Output name"
            onChange={(e) => update(i, { outputName: e.target.value })}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 flex-shrink-0"
            onClick={() => onChange(aggregations.filter((_, idx) => idx !== i))}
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
            ...aggregations,
            {
              column: explicitChoices ? "" : (columns[0] ?? ""),
              function: (explicitChoices ? "" : "sum") as AggregationFunction,
              outputName: explicitChoices
                ? ""
                : autoOutputName("sum", columns[0] ?? ""),
            },
          ])
        }
      >
        <Plus className="h-3.5 w-3.5" />
        Add aggregation
      </Button>
    </div>
  );
}
