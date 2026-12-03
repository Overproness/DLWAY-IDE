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

interface ColumnPairsFieldProps {
  /** Column name → what to give it. */
  value: Record<string, string> | undefined;
  onChange: (next: Record<string, string>) => void;
  /** What a column can be given, by plain name. Without them the value is typed. */
  choices?: { value: string | number; label: string }[];
  /** Said over the second box: "Type", "New name". */
  valueLabel?: string;
}

/** One row per column that is to be given something: a column picked from the data and a choice beside it ("tenure → Whole number"). The setting holds them as one record. */
export function ColumnPairsField({
  value,
  onChange,
  choices,
  valueLabel = "Value",
}: ColumnPairsFieldProps) {
  const { explicitChoices } = useSchemaContext();
  const columns = useSchemaColumnNames();
  const pairs = Object.entries(value ?? {});

  const rewrite = (index: number, next: [string, string]) =>
    onChange(Object.fromEntries(pairs.map((p, i) => (i === index ? next : p))));
  const remove = (index: number) =>
    onChange(Object.fromEntries(pairs.filter((_, i) => i !== index)));
  const taken = new Set(pairs.map(([c]) => c));
  const next = columns.find((c) => !taken.has(c));

  return (
    <div className="space-y-2">
      {pairs.map(([column, chosen], i) => (
        <div key={i} className="flex items-center gap-1.5">
          <ColumnSinglePicker
            value={column}
            onChange={(c) => rewrite(i, [c, chosen])}
            label="Column"
            names={columns}
            disabledNames={taken}
            className="flex-1"
          />
          <span className="text-xs text-muted-foreground">→</span>
          {choices ? (
            <Select
              value={chosen}
              onValueChange={(v) => rewrite(i, [column, v])}
            >
              <SelectTrigger
                className="h-8 flex-1 text-xs"
                aria-label={valueLabel}
              >
                <SelectValue placeholder={`${valueLabel}…`} />
              </SelectTrigger>
              <SelectContent>
                {choices.map((c) => (
                  <SelectItem
                    key={String(c.value)}
                    value={String(c.value)}
                    className="text-xs"
                  >
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              className="h-8 flex-1 text-xs"
              value={chosen}
              aria-label={valueLabel}
              onChange={(e) => rewrite(i, [column, e.target.value])}
            />
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 flex-shrink-0"
            aria-label={`Remove ${column}`}
            onClick={() => remove(i)}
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
        disabled={!next || (explicitChoices && taken.has(""))}
        onClick={() =>
          next &&
          onChange({
            ...(value ?? {}),
            [explicitChoices ? "" : next]: explicitChoices
              ? ""
              : choices
                ? String(choices[0]?.value ?? "")
                : "",
          })
        }
      >
        <Plus className="h-3.5 w-3.5" />
        Add a column
      </Button>
    </div>
  );
}
