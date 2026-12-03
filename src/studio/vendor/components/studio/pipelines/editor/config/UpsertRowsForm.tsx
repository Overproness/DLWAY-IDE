"use client";
import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { UpsertRowsAdapterConfig } from "@/lib/pipelines/adapters/upsertRowsAdapter";
import { OutputDatasetSection } from "./OutputDatasetSection";

export function UpsertRowsForm({ config, upstreamDatasetId, update }: { config: UpsertRowsAdapterConfig; upstreamDatasetId: string | undefined; update: (config: UpsertRowsAdapterConfig) => void }) {
  const id = useId();
  // Kept as typed (a trailing comma, a half-finished name); the settings take the names as soon as they are readable.
  const [keys, setKeys] = useState(config.keyColumns.join(", "));

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Merges the connected rows into a table by key: a row whose key is already in the table replaces it, and a row with a new key is added. Everything else stays. Each change is a new
        version of the table, so its history is its versions. Put it after &ldquo;New Rows&rdquo; to keep a table up to date from data that arrives in pieces.
      </p>

      <div className="space-y-1">
        <Label htmlFor={`${id}-keys`} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Key columns
        </Label>
        <Input
          id={`${id}-keys`}
          value={keys}
          onChange={(e) => {
            setKeys(e.target.value);
            update({ ...config, keyColumns: e.target.value.split(",").map((c) => c.trim()).filter(Boolean) });
          }}
          placeholder="id"
          className="h-8 text-xs"
        />
        <p className="text-[10px] text-muted-foreground">
          Comma-separated columns that identify a row (a combination works). Required. A row with an empty key can&rsquo;t be matched, so the step fails rather than guess.
        </p>
        {config.keyColumns.length === 0 && <p className="text-[11px] text-destructive">Add at least one key column.</p>}
      </div>

      <p className="rounded-md border border-border bg-card/55 p-2.5 text-[10px] leading-snug text-muted-foreground">
        Merging the same rows again gives the same table, so a retry can&rsquo;t duplicate anything, and when nothing changes no new version is added. If the new rows repeat a key, the last one is used.
        Columns the table doesn&rsquo;t have yet are added. Unless you choose below, rows removed from the source are not removed from the table.
      </p>

      <div className="space-y-1.5">
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={!!config.history} onChange={(e) => update({ ...config, history: e.target.checked ? {} : undefined, deletes: e.target.checked ? undefined : config.deletes })} />
          Keep the history of a row that changes
        </label>
        {config.history && (
          <div className="grid grid-cols-2 gap-2 pl-6 text-[11px]">
            <p className="col-span-2 text-[10px] text-muted-foreground">
              When a tracked value changes, the current row is closed (valid_to is the day of the change, is_current is false) and a new row starts that day. Rows stay in the table; nothing is overwritten.
            </p>
            <label className="space-y-1"><span>Starts</span><Input className="h-7 text-xs" aria-label="Valid from column" value={config.history.validFromColumn ?? ""} placeholder="valid_from" onChange={(e) => update({ ...config, history: { ...config.history, validFromColumn: e.target.value || undefined } })} /></label>
            <label className="space-y-1"><span>Ends</span><Input className="h-7 text-xs" aria-label="Valid to column" value={config.history.validToColumn ?? ""} placeholder="valid_to" onChange={(e) => update({ ...config, history: { ...config.history, validToColumn: e.target.value || undefined } })} /></label>
            <label className="space-y-1"><span>Current?</span><Input className="h-7 text-xs" aria-label="Current column" value={config.history.currentColumn ?? ""} placeholder="is_current" onChange={(e) => update({ ...config, history: { ...config.history, currentColumn: e.target.value || undefined } })} /></label>
            <label className="space-y-1"><span>Only these columns count (empty: all)</span><Input className="h-7 text-xs" aria-label="Tracked columns" value={(config.history.trackColumns ?? []).join(", ")} onChange={(e) => update({ ...config, history: { ...config.history, trackColumns: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) } })} /></label>
            <label className="col-span-2 flex items-center gap-2"><input type="checkbox" checked={!!config.history.closeMissing} onChange={(e) => update({ ...config, history: { ...config.history, closeMissing: e.target.checked } })} /> Close the rows of keys that are no longer in the new rows</label>
          </div>
        )}
      </div>

      <div className="space-y-2" hidden={!!config.history}>
        <Label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">When a row is gone at the source</Label>
        <RadioGroup
          value={config.deletes?.mode ?? "keep"}
          onValueChange={(mode) => {
            if (mode === "flag") update({ ...config, deletes: { mode: "flag", column: config.deletes?.mode === "flag" ? config.deletes.column : "", value: config.deletes?.mode === "flag" ? config.deletes.value : "" } });
            else if (mode === "missing") update({ ...config, deletes: { mode: "missing" } });
            else update({ ...config, deletes: undefined });
          }}
        >
          <div className="flex items-start gap-2">
            <RadioGroupItem value="keep" id={`${id}-keep`} className="mt-0.5" />
            <Label htmlFor={`${id}-keep`} className="text-xs font-normal">
              Keep it in the table (the default)
            </Label>
          </div>
          <div className="flex items-start gap-2">
            <RadioGroupItem value="flag" id={`${id}-flag`} className="mt-0.5" />
            <Label htmlFor={`${id}-flag`} className="text-xs font-normal">
              Delete rows the source marks as deleted
            </Label>
          </div>
          <div className="flex items-start gap-2">
            <RadioGroupItem value="missing" id={`${id}-missing`} className="mt-0.5" />
            <Label htmlFor={`${id}-missing`} className="text-xs font-normal">
              Delete rows that are missing from a copy of the whole table
            </Label>
          </div>
        </RadioGroup>
        {config.deletes?.mode === "flag" && (
          <div className="grid grid-cols-2 gap-2 pl-6">
            <div className="space-y-1">
              <Label htmlFor={`${id}-flag-column`} className="text-[11px] text-muted-foreground">
                Column
              </Label>
              <Input id={`${id}-flag-column`} value={config.deletes.column} placeholder="is_deleted" onChange={(e) => update({ ...config, deletes: { mode: "flag", column: e.target.value.trim(), value: config.deletes?.mode === "flag" ? config.deletes.value : "" } })} className="h-8 text-xs" />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-flag-value`} className="text-[11px] text-muted-foreground">
                Marks a delete when it is
              </Label>
              <Input id={`${id}-flag-value`} value={config.deletes.value} placeholder="true" onChange={(e) => update({ ...config, deletes: { mode: "flag", column: config.deletes?.mode === "flag" ? config.deletes.column : "", value: e.target.value } })} className="h-8 text-xs" />
            </div>
            <p className="col-span-2 text-[10px] text-muted-foreground">
              A row coming in whose column reads as this value (ignoring case and spaces) removes the row with its key from the table, and is not added. It only does something to rows that are in the table.
              {(!config.deletes.column.trim() || !config.deletes.value.trim()) && <span className="text-destructive"> Name the column and the value.</span>}
            </p>
          </div>
        )}
        {config.deletes?.mode === "missing" && (
          <p className="rounded-md border border-hub-warn/40 bg-hub-warn/10 p-2 text-[10px] leading-snug text-muted-foreground">
            Only for rows that are the <strong>whole</strong> table every time: a row of the table that isn&rsquo;t among the rows coming in is removed. It refuses to run when the rows coming in may be only what changed (a database read set to
            &ldquo;only what changed&rdquo;), and when it would delete every row. Rows with an empty key are left alone. Deleted rows stay in the table&rsquo;s earlier versions.
          </p>
        )}
      </div>

      <OutputDatasetSection
        value={config.output}
        onChange={(output) => update({ ...config, output })}
        excludeDatasetIds={upstreamDatasetId ? [upstreamDatasetId] : []}
        defaultNameHint="<dataset> (table)"
      />
    </>
  );
}
