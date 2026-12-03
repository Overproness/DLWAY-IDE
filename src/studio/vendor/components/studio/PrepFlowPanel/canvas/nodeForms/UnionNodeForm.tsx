"use client";
import { StructuredSettingField } from "../../fields/StructuredSettingField";
import { useMemo } from "react";
import { Label } from "../../../../ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../../../ui/select";
import { RadioGroup, RadioGroupItem } from "../../../../ui/radio-group";
import { Input } from "../../../../ui/input";
import { unionShape } from "../../../../../lib/ml/preprocessing/transforms/combine/combineStats";
import type { NodeFormProps } from "./types";

type ColumnAlignment = "by_name" | "by_position";
type MismatchStrategy = "fill_null" | "error" | "coerce_type";

const UNMAPPED = "__unmapped__";

const ALIGNMENTS: {
  value: ColumnAlignment;
  label: string;
  sentence: string;
}[] = [
  {
    value: "by_name",
    label: "Match columns by name",
    sentence:
      "Columns with the same name line up. A column only one table has is left empty for the other table's rows.",
  },
  {
    value: "by_position",
    label: "Match columns by position",
    sentence:
      "The first column of each table lines up, then the second, and so on, whatever they are called. The first table's names are used.",
  },
];

const MISMATCH: { value: MismatchStrategy; label: string }[] = [
  { value: "fill_null", label: "Leave missing columns empty" },
  { value: "error", label: "Stop: the tables must have the same columns" },
  {
    value: "coerce_type",
    label: "Convert values to fit when the kinds differ",
  },
];

const n = (value: number) => value.toLocaleString();
const list = (names: string[], max = 6) =>
  `${names.slice(0, max).join(", ")}${names.length > max ? `, and ${n(names.length - max)} more` : ""}`;

/** Append (union) config (PLAN §4.3): every table with its size, how columns line up (by name or by position) as a sentence, the columns that only one
 *  table has and the ones that change kind, a per-input column-mapping table for matching by hand (only when names differ), and the schema-mismatch
 *  strategy. */
export function UnionNodeForm({
  draftParams,
  onChange,
  inputDfs,
  previewDf,
  inputLabels,
  inputTotals,
  explicitChoices = false,
}: NodeFormProps) {
  const params = draftParams as {
    columnAlignment?: ColumnAlignment;
    schemaMismatchStrategy?: MismatchStrategy;
    mixedTypes?: "text" | "stop";
    columnMappings?: Record<number, Record<string, string | null>>;
    sourceColumnName?: string;
    sourceLabels?: string;
  };
  const alignment =
    params.columnAlignment ?? (explicitChoices ? "" : "by_name");
  const set = (patch: Record<string, unknown>) =>
    onChange({ ...draftParams, ...patch });

  const targetNames = useMemo(() => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const df of inputDfs) {
      for (const col of df.columns) {
        if (!seen.has(col.name)) {
          seen.add(col.name);
          names.push(col.name);
        }
      }
    }
    return names;
  }, [inputDfs]);

  const shape = useMemo(() => unionShape(inputDfs), [inputDfs]);
  const hasMismatch =
    inputDfs.length >= 2 && shape.onlyIn.some((names) => names.length > 0);
  const name = (i: number) =>
    inputLabels?.[i] ?? `Input ${i}${i === 0 ? " (primary)" : ""}`;

  const setMapping = (
    inputIndex: number,
    sourceCol: string,
    target: string | null,
  ) => {
    const columnMappings = { ...(params.columnMappings ?? {}) };
    columnMappings[inputIndex] = {
      ...columnMappings[inputIndex],
      [sourceCol]: target,
    };
    set({ columnMappings });
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label className="text-xs font-medium">
          Tables to stack ({inputDfs.length})
        </Label>
        {inputDfs.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Connect 2 or more inputs.
          </p>
        ) : (
          <div className="space-y-1">
            {inputDfs.map((df, i) => (
              <div
                key={i}
                className="flex items-center justify-between gap-2 rounded border border-studio-border px-2 py-1 text-xs"
              >
                <span className="min-w-0 truncate font-medium" title={name(i)}>
                  {i === 0 ? "On top" : "Below"} · {name(i)}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {n(inputTotals?.[i] ?? df.rowCount)} rows ·{" "}
                  {df.columns.length} cols
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-xs font-medium">
          How the columns line up
        </legend>
        <RadioGroup
          value={alignment}
          onValueChange={(v) => set({ columnAlignment: v as ColumnAlignment })}
          className="grid gap-1.5"
          aria-label="How the columns line up"
        >
          {ALIGNMENTS.map((a) => (
            <label
              key={a.value}
              className={`flex cursor-pointer items-start gap-2 rounded border px-2 py-1.5 text-xs focus-within:ring-1 focus-within:ring-primary/50 ${alignment === a.value ? "border-primary bg-primary/[0.06]" : "border-studio-border hover:bg-muted/40"}`}
            >
              <RadioGroupItem value={a.value} className="mt-0.5" />
              <span className="min-w-0">
                <span className="block font-medium">{a.label}</span>
                <span className="block text-[11px] leading-snug text-muted-foreground">
                  {a.sentence}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>
      </fieldset>

      {inputDfs.length >= 2 && alignment === "by_name" && (
        <div className="space-y-1 rounded border border-studio-border bg-muted/30 px-2 py-1.5 text-[11.5px]">
          <p>
            <span className="font-medium">{n(shape.shared.length)}</span> column
            {shape.shared.length === 1 ? "" : "s"}{" "}
            {shape.shared.length === 1 ? "is" : "are"} in every table
            {shape.shared.length > 0 && (
              <span className="text-muted-foreground">
                : {list(shape.shared)}
              </span>
            )}
            .
          </p>
          {shape.onlyIn.map((names, i) =>
            names.length > 0 ? (
              <p key={i} className="text-warning">
                Only in {name(i)}: {list(names)}.{" "}
                {i === 0
                  ? "Rows from the other tables are left empty there."
                  : "The rows of the other tables are left empty there."}
              </p>
            ) : null,
          )}
          {shape.typeConflicts.length > 0 && (
            <p className="text-warning">
              Different kinds of value in the same column:{" "}
              {list(
                shape.typeConflicts.map(
                  (c) => `${c.name} (${c.types.join(" and ")})`,
                ),
              )}
              . They are turned into text together.
            </p>
          )}
          {shape.onlyIn.every((names) => names.length === 0) &&
            shape.typeConflicts.length === 0 && (
              <p className="text-muted-foreground">
                The columns match exactly.
              </p>
            )}
        </div>
      )}

      {inputDfs.length >= 2 && alignment === "by_position" && (
        <div className="space-y-1 rounded border border-studio-border bg-muted/30 px-2 py-1.5 text-[11.5px]">
          {shape.sameWidth ? (
            <p className="text-muted-foreground">
              Every table has {n(shape.tables[0]?.columns ?? 0)} columns, so
              each column lines up with the one in the same place.
            </p>
          ) : (
            shape.tables.slice(1).map((t, i) => {
              const first = shape.tables[0].columns;
              if (t.columns === first) return null;
              const gap = Math.abs(t.columns - first);
              return (
                <p key={i} className="text-warning">
                  {name(i + 1)} has {n(t.columns)} columns against the first
                  table&rsquo;s {n(first)}:{" "}
                  {t.columns > first
                    ? `its last ${n(gap)} column${gap === 1 ? " is" : "s are"} left out.`
                    : `its rows are left empty in the last ${n(gap)} column${gap === 1 ? "" : "s"}.`}
                </p>
              );
            })
          )}
        </div>
      )}

      <div className="space-y-1">
        <Label className="text-xs font-medium">
          If the tables do not have the same columns
        </Label>
        <Select
          value={
            params.schemaMismatchStrategy ??
            (explicitChoices ? "" : "fill_null")
          }
          onValueChange={(v) =>
            set({ schemaMismatchStrategy: v as MismatchStrategy })
          }
        >
          <SelectTrigger className="h-8 text-xs">
            <SelectValue placeholder="Choose an option…" />
          </SelectTrigger>
          <SelectContent>
            {MISMATCH.map((m) => (
              <SelectItem key={m.value} value={m.value} className="text-xs">
                {m.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1">
        <Label className="text-xs font-medium">
          If a column holds numbers in one table and words in another
        </Label>
        <Select
          value={params.mixedTypes ?? (explicitChoices ? "" : "text")}
          onValueChange={(v) =>
            set({ mixedTypes: v === "stop" ? "stop" : "text" })
          }
        >
          <SelectTrigger className="h-8 text-xs">
            <SelectValue placeholder="Choose an option…" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="text" className="text-xs">
              Keep every value and make the column text
            </SelectItem>
            <SelectItem value="stop" className="text-xs">
              Stop and say which columns
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      {alignment === "by_name" && hasMismatch && (
        <details
          className="space-y-2 rounded border border-studio-border p-2"
          open={Object.keys(params.columnMappings ?? {}).length > 0}
        >
          <summary className="cursor-pointer text-xs font-medium">
            Match columns by hand
          </summary>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Say which column a differently named one belongs with, or leave it
            out.
          </p>
          {inputDfs.map((df, i) => (
            <div
              key={i}
              className="mt-2 space-y-1 rounded border border-studio-border p-2"
            >
              <p
                className="truncate text-[11px] font-medium text-muted-foreground"
                title={name(i)}
              >
                {name(i)}
              </p>
              {df.columns.map((col) => {
                const mapped = params.columnMappings?.[i]?.[col.name];
                const value = mapped === null ? UNMAPPED : (mapped ?? col.name);
                return (
                  <div key={col.name} className="flex items-center gap-1.5">
                    <span
                      className="w-24 flex-shrink-0 truncate text-[11px]"
                      title={col.name}
                    >
                      {col.name}
                    </span>
                    <span className="text-[11px] text-muted-foreground">→</span>
                    <Select
                      value={value}
                      onValueChange={(v) =>
                        setMapping(i, col.name, v === UNMAPPED ? null : v)
                      }
                    >
                      <SelectTrigger className="h-7 flex-1 text-xs">
                        <SelectValue placeholder="Choose an option…" />
                      </SelectTrigger>
                      <SelectContent>
                        {targetNames.map((target) => (
                          <SelectItem
                            key={target}
                            value={target}
                            className="text-xs"
                          >
                            {target}
                          </SelectItem>
                        ))}
                        <SelectItem
                          value={UNMAPPED}
                          className="text-xs text-muted-foreground"
                        >
                          Leave out (empty)
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                );
              })}
            </div>
          ))}
        </details>
      )}

      <div className="space-y-1">
        <Label className="text-xs font-medium">
          A column that says which table a row came from
        </Label>
        <Input
          className="h-8 text-xs"
          placeholder="e.g. source_table (empty: none)"
          value={params.sourceColumnName ?? ""}
          onChange={(e) => set({ sourceColumnName: e.target.value })}
        />
        {(params.sourceColumnName ?? "").trim() !== "" && (
          <StructuredSettingField
            transformId="union"
            fieldKey="sourceLabels"
            value={params.sourceLabels}
            onChange={(sourceLabels) => set({ sourceLabels })}
          />
        )}
      </div>

      {previewDf && (
        <p className="rounded border border-studio-border bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground">
          Estimated result:{" "}
          <span className="font-medium text-foreground">
            {previewDf.rowCount.toLocaleString()} rows ·{" "}
            {previewDf.columns.length} columns
          </span>
        </p>
      )}
    </div>
  );
}
