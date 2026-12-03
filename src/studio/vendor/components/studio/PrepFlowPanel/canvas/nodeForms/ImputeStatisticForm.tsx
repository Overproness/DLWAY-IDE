"use client";
import { useState } from "react";
import { Search, Check } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatStat, isNumberType } from "@/lib/ml/preprocessing/columnStats";
import type { ImputeStrategy } from "@/lib/ml/preprocessing/transforms/cleaning/imputeStatistic";
import { ColumnTypeIcon } from "../../ColumnTypeIcon";
import type { NodeFormProps } from "./types";

const methods = [
  {
    value: "mean",
    label: "Mean",
    detail: "The average of the known numbers; extreme values affect it.",
  },
  {
    value: "median",
    label: "Median",
    detail:
      "The middle of the sorted known numbers; extremes have less influence.",
  },
  {
    value: "mode",
    label: "Most common",
    detail:
      "The most frequent value, including text and true/false. Ties use the first value encountered.",
  },
] as const;
const display = (value: unknown) =>
  value === undefined
    ? "—"
    : typeof value === "number"
      ? formatStat(value)
      : String(value);
export function ImputeStatisticForm({
  draftParams,
  onChange,
  profiles,
}: NodeFormProps) {
  const [search, setSearch] = useState("");
  const [bulk, setBulk] = useState<ImputeStrategy | "">("");
  const profile = profiles?.[0];
  const explicit = draftParams.columnStrategies as
    | Record<string, ImputeStrategy>
    | undefined;
  const legacy = explicit === undefined && !!draftParams.strategy;
  const selected = legacy
    ? Object.fromEntries(
        (profile?.columns ?? [])
          .filter(
            (c) =>
              (!Array.isArray(draftParams.columns) ||
                !draftParams.columns.length ||
                draftParams.columns.includes(c.name)) &&
              (draftParams.strategy === "mode" || isNumberType(c.type)),
          )
          .map((c) => [c.name, draftParams.strategy as ImputeStrategy]),
      )
    : (explicit ?? {});
  const set = (next: Record<string, ImputeStrategy>) =>
    onChange({ ...draftParams, columnStrategies: next });
  const rows =
    profile?.columns.filter((c) =>
      c.name.toLowerCase().includes(search.toLowerCase()),
    ) ?? [];
  const known = new Set(profile?.columns.map((c) => c.name));
  const filled =
    profile?.columns.reduce(
      (sum, c) =>
        sum +
        (selected[c.name] &&
        profile.fills[c.name]?.[selected[c.name]] !== undefined
          ? c.empty
          : 0),
      0,
    ) ?? 0;
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">
          Choose how to fill each column
        </h3>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          Compare the values below, then choose a method. Only columns with a
          chosen method will change.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {methods.map((method) => (
          <div key={method.value} className="space-y-1">
            <p className="text-sm font-medium">{method.label}</p>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {method.detail}
            </p>
          </div>
        ))}
      </div>
      {legacy && (
        <p className="rounded-md bg-primary/10 p-3 text-[13px]">
          This saved step uses {String(draftParams.strategy)} for{" "}
          {Array.isArray(draftParams.columns) && draftParams.columns.length
            ? "its selected columns"
            : "all eligible columns"}
          . Changing a method switches to an explicit list of columns.
        </p>
      )}
      <p className="text-[13px] text-muted-foreground">
        {profile?.trainCount !== undefined
          ? `Fill values are learned from ${profile.trainCount.toLocaleString()} training rows, then used for all ${profile.rows.toLocaleString()} input rows.`
          : `Fill values use all ${profile?.rows.toLocaleString() ?? "available"} input rows.`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-36 flex-1">
          <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
          <input
            aria-label="Search imputation columns"
            placeholder="Find a column…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-10 w-full rounded-md border bg-background pl-9 pr-3 text-sm"
          />
        </div>
        <Select
          value={bulk}
          onValueChange={(v) => setBulk(v as ImputeStrategy)}
        >
          <SelectTrigger
            className="h-10 w-44 text-sm"
            aria-label="Method to apply in bulk"
          >
            <SelectValue placeholder="Bulk method…" />
          </SelectTrigger>
          <SelectContent>
            {methods.map((m) => (
              <SelectItem key={m.value} value={m.value}>
                {m.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <button
          type="button"
          disabled={!bulk || !rows.length}
          onClick={() =>
            set({
              ...selected,
              ...Object.fromEntries(
                rows
                  .filter((c) =>
                    bulk === "mode"
                      ? ["string", "boolean", "float64", "int64"].includes(
                          c.type,
                        )
                      : isNumberType(c.type),
                  )
                  .map((c) => [c.name, bulk as ImputeStrategy]),
              ),
            })
          }
          className="h-10 rounded-md border px-3 text-sm hover:bg-muted disabled:opacity-40"
        >
          Use for shown columns
        </button>
        <button
          type="button"
          onClick={() => set({})}
          className="h-10 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted"
        >
          Clear
        </button>
      </div>
      {!profile ? (
        <p role="status" className="py-8 text-sm text-muted-foreground">
          Calculating exact values…
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[590px] text-left text-[13px]">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                {[
                  "Column",
                  "Missing",
                  "Mean",
                  "Median",
                  "Most common",
                  "Fill using",
                ].map((h) => (
                  <th key={h} className="px-3 py-3 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((c) => {
                const learned = profile.learned.find((p) => p.name === c.name);
                const method = selected[c.name];
                const value = method && profile.fills[c.name]?.[method];
                const tie =
                  learned?.mode &&
                  learned.top.filter((t) => t.count === learned.mode?.count)
                    .length > 1;
                return (
                  <tr
                    key={c.name}
                    className={method ? "bg-primary/[0.035]" : ""}
                  >
                    <td className="max-w-48 px-3 py-3">
                      <span className="flex items-center gap-1.5 font-medium">
                        <ColumnTypeIcon type={c.type} />
                        <span className="truncate" title={c.name}>
                          {c.name}
                        </span>
                      </span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {c.type}
                        {c.blank ? ` · ${c.blank} whitespace-only` : ""}
                      </span>
                    </td>
                    <td className="px-3 py-3 tabular-nums">
                      {c.empty.toLocaleString()}
                      <span className="block text-xs text-muted-foreground">
                        {c.rows ? ((100 * c.empty) / c.rows).toFixed(1) : 0}%
                      </span>
                    </td>
                    {["mean", "median", "mode"].map((m) => (
                      <td
                        key={m}
                        className="max-w-32 px-3 py-3 tabular-nums"
                        title={String(
                          profile.fills[c.name]?.[m as ImputeStrategy] ??
                            "No eligible known values",
                        )}
                      >
                        <span
                          className={
                            method === m ? "font-semibold text-primary" : ""
                          }
                        >
                          {display(
                            profile.fills[c.name]?.[m as ImputeStrategy],
                          )}
                        </span>
                        {m === "mode" && tie && (
                          <span className="block text-xs text-muted-foreground">
                            tied frequency
                          </span>
                        )}
                      </td>
                    ))}
                    <td className="px-3 py-3">
                      <Select
                        value={method ?? "__skip__"}
                        onValueChange={(v) => {
                          const next = { ...selected };
                          if (v === "__skip__") delete next[c.name];
                          else next[c.name] = v as ImputeStrategy;
                          set(next);
                        }}
                      >
                        <SelectTrigger
                          aria-label={`Fill method for ${c.name}`}
                          className="h-9 w-36 text-[13px]"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__skip__">
                            Leave unchanged
                          </SelectItem>
                          {methods.map((m) => (
                            <SelectItem
                              key={m.value}
                              value={m.value}
                              disabled={
                                m.value === "mode"
                                  ? ![
                                      "string",
                                      "boolean",
                                      "float64",
                                      "int64",
                                    ].includes(c.type)
                                  : !isNumberType(c.type)
                              }
                            >
                              {m.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {method && (
                        <p className="mt-1 max-w-40 text-xs text-muted-foreground">
                          {value === undefined
                            ? "No known values to learn from; nothing can be filled."
                            : `${c.empty.toLocaleString()} missing → ${display(value)}`}
                        </p>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!rows.length && (
            <p className="p-4 text-sm text-muted-foreground">
              No columns match your search.
            </p>
          )}
        </div>
      )}
      {Object.keys(selected)
        .filter((name) => profile && !known.has(name))
        .map((name) => (
          <p key={name} className="text-[13px] text-destructive">
            “{name}” is missing from the input.{" "}
            <button
              type="button"
              className="underline"
              onClick={() => {
                const next = { ...selected };
                delete next[name];
                set(next);
              }}
            >
              Remove it from this step
            </button>
          </p>
        ))}
      <div className="flex items-center gap-2 text-sm">
        <Check className="h-4 w-4 text-primary" />
        <span>
          {Object.keys(selected).length} columns selected ·{" "}
          {filled.toLocaleString()} missing cells will be filled
        </span>
      </div>
    </div>
  );
}
