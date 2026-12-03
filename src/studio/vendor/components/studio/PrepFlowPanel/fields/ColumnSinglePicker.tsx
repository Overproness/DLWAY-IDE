"use client";
import { useId, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { useSchemaContext } from "../../schema/SchemaContext";
import { ColumnTypeIcon } from "../ColumnTypeIcon";
import type { PickerColumn } from "./ColumnMultiPicker";

/** Searchable single-column choice. Reading a profile never changes the saved selection. */
export function ColumnSinglePicker({
  value,
  onChange,
  label = "Column",
  placeholder = "Choose a column…",
  columns,
  names,
  source = "left",
  allowNone = false,
  className = "",
  disabledNames,
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  placeholder?: string;
  columns?: PickerColumn[];
  names?: string[];
  source?: "left" | "right";
  allowNone?: boolean;
  className?: string;
  disabledNames?: ReadonlySet<string>;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const { inputSchema, inputSchemaRight } = useSchemaContext();
  const available =
    columns ??
    (source === "right" ? inputSchemaRight : inputSchema)?.columns ??
    [];
  const choices = names
    ? names.map((name) => available.find((c) => c.name === name) ?? { name })
    : available;
  const choose = (name: string) => {
    onChange(name);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-label={label}
          className={`flex h-10 min-w-0 items-center justify-between gap-2 rounded-md border bg-background px-3 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`}
        >
          <span
            className={`truncate ${value ? "" : "text-muted-foreground"}`}
            title={value}
          >
            {value || placeholder}
          </span>
          <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-[max(280px,var(--radix-popover-trigger-width))] max-w-[calc(100vw-2rem)] p-0"
        align="start"
      >
        <Command>
          <CommandInput
            aria-label={`Search ${label.toLowerCase()}`}
            placeholder="Search columns…"
          />
          <CommandList
            id={listId}
            className="max-h-[min(300px,var(--radix-popover-content-available-height))]"
          >
            <CommandEmpty>No matching columns.</CommandEmpty>
            {allowNone && (
              <CommandItem value="__no_column__" onSelect={() => choose("")}>
                No column
              </CommandItem>
            )}
            {choices.map((column) => {
              const meta =
                "type" in column ? (column as PickerColumn) : undefined;
              return (
                <CommandItem
                  key={column.name}
                  value={column.name}
                  disabled={
                    disabledNames?.has(column.name) && value !== column.name
                  }
                  onSelect={() => choose(column.name)}
                  className="gap-2 py-2.5 text-sm"
                >
                  {meta && <ColumnTypeIcon type={meta.type} />}
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium" title={column.name}>
                      {column.name}
                    </p>
                    {meta && (
                      <p
                        className="mt-0.5 truncate text-[13px] text-muted-foreground"
                        title={meta.sampleValues?.map(String).join(", ")}
                      >
                        {meta.type}
                        {meta.missingCount !== undefined
                          ? ` · ${meta.missingCount.toLocaleString()} missing`
                          : ""}
                        {meta.sampleValues?.length
                          ? ` · e.g. ${meta.sampleValues
                              .map((v) => (v === null ? "missing" : String(v)))
                              .slice(0, 2)
                              .join(", ")}`
                          : ""}
                      </p>
                    )}
                  </div>
                  {value === column.name && (
                    <Check className="h-4 w-4 shrink-0 text-primary" />
                  )}
                </CommandItem>
              );
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
