"use client";
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { useSchemaContext } from "../../schema/SchemaContext";
import { FormulaInput } from "./FormulaInput";

const FIELDS: Record<string, "pairs" | "lists" | "formulas" | "words"> = {
  "melt.valueSets": "pairs",
  "melt.keyNames": "words",
  "aggregate-group-by.groupingSets": "lists",
  "aggregate-group-by.everyColumn": "pairs",
  "derive-columns.formulas": "formulas",
  "fill-series.lists": "lists",
  "remove-stopwords.customStopwords": "words",
  "text-tokens.customStopwords": "words",
  "tag-text.entityTypes": "words",
  "tag-text.dictionary": "formulas",
  "split-column.positions": "words",
  "union.sourceLabels": "words",
  "join.fuzzyTransformations": "formulas",
};
export const supportsStructuredSetting = (transformId: string, key: string) =>
  `${transformId}.${key}` in FIELDS;
export function StructuredSettingField({
  transformId,
  fieldKey,
  value,
  onChange,
}: {
  transformId: string;
  fieldKey: string;
  value: unknown;
  onChange: (value: string) => void;
}) {
  const { inputSchema } = useSchemaContext();
  const kind = FIELDS[`${transformId}.${fieldKey}`];
  const delimiter = kind === "words" ? "," : "\n";
  const [rows, setRows] = useState(() =>
    String(value ?? "")
      .split(delimiter)
      .map((v) => v.trim())
      .filter(Boolean),
  );
  const separator =
    fieldKey === "fuzzyTransformations"
      ? "=>"
      : kind === "formulas"
        ? "="
        : ":";
  const commit = (next: string[]) => {
    setRows(next);
    onChange(next.join(kind === "words" ? ", " : "\n"));
  };
  const update = (index: number, text: string) =>
    commit(rows.map((r, i) => (i === index ? text : r)));
  const columns = inputSchema?.columns ?? [];
  const add = () =>
    commit([...rows, kind === "pairs" || kind === "formulas" ? separator : ""]);
  return (
    <div className="space-y-3">
      {rows.map((row, i) => {
        const split = row.indexOf(separator);
        const name = split < 0 ? row : row.slice(0, split).trim();
        const expression =
          split < 0 ? "" : row.slice(split + separator.length).trim();
        return (
          <div key={i} className="flex items-start gap-2">
            {kind === "pairs" || kind === "formulas" ? (
              <>
                <input
                  aria-label={`Name for item ${i + 1}`}
                  value={name}
                  onChange={(e) =>
                    update(i, `${e.target.value} ${separator} ${expression}`)
                  }
                  className="h-10 w-36 min-w-0 rounded-md border bg-background px-3 text-sm"
                />
                <span className="pt-2 text-muted-foreground">{separator}</span>
                {transformId === "derive-columns" ? (
                  <div className="min-w-0 flex-1">
                    <FormulaInput
                      value={expression}
                      onChange={(v) => update(i, `${name} = ${v}`)}
                    />
                  </div>
                ) : (
                  <input
                    aria-label={`Values for item ${i + 1}`}
                    value={expression}
                    placeholder={
                      kind === "pairs"
                        ? `Columns or calculations${columns.length ? `, e.g. ${columns[0].name}` : ""}…`
                        : "Value or label…"
                    }
                    onChange={(e) =>
                      update(i, `${name} ${separator} ${e.target.value}`)
                    }
                    className="h-10 min-w-0 flex-1 rounded-md border bg-background px-3 text-sm"
                  />
                )}
              </>
            ) : (
              <input
                aria-label={`Item ${i + 1}`}
                value={row}
                onChange={(e) => update(i, e.target.value)}
                className="h-10 min-w-0 flex-1 rounded-md border bg-background px-3 text-sm"
              />
            )}
            <button
              type="button"
              aria-label={`Remove item ${i + 1}`}
              onClick={() => commit(rows.filter((_, j) => i !== j))}
              className="flex h-10 w-9 shrink-0 items-center justify-center rounded-md hover:bg-muted"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        onClick={add}
        className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted"
      >
        <Plus className="h-4 w-4" />
        Add{" "}
        {kind === "formulas"
          ? "expression"
          : kind === "pairs"
            ? "mapping"
            : "item"}
      </button>
      <p className="text-[13px] text-muted-foreground">
        The order shown is the order used by this step.
        {kind === "pairs" || kind === "lists"
          ? " Use commas between values within a row."
          : ""}
      </p>
    </div>
  );
}
