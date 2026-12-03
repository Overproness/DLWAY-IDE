"use client";
import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { NewRowsAdapterConfig } from "@/lib/pipelines/adapters/newRowsAdapter";
import { OutputDatasetSection } from "./OutputDatasetSection";

function FieldLabel({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
      {children}
    </Label>
  );
}

export function NewRowsForm({ config, upstreamDatasetId, update }: { config: NewRowsAdapterConfig; upstreamDatasetId: string | undefined; update: (config: NewRowsAdapterConfig) => void }) {
  const id = useId();
  // Kept as typed (a trailing comma, a half-finished name); the settings take the names as soon as they are readable.
  const [keys, setKeys] = useState(config.keyColumns.join(", "));
  const keyed = config.keyColumns.length > 0;

  return (
    <>
      <p className="text-xs text-muted-foreground">
        It remembers the exact version of the data it read, so a run that fails or is cancelled doesn&rsquo;t use up those rows. The next run reads them again. If nothing is new, the steps after it
        are skipped rather than failed.
      </p>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-keys`}>Key columns</FieldLabel>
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
          Comma-separated columns that identify a row (a combination works). Leave empty to compare whole rows: a row is new when that exact row wasn&rsquo;t there before.
        </p>
      </div>

      <label className={`flex items-start gap-2 text-xs ${keyed ? "" : "opacity-60"}`}>
        <input type="checkbox" className="mt-0.5" disabled={!keyed} checked={keyed && config.includeChanged} onChange={(e) => update({ ...config, includeChanged: e.target.checked })} />
        <span>
          Include rows that changed
          <span className="block text-[10px] text-muted-foreground">
            {keyed ? "A row whose key was already there but whose other values differ is passed on again." : "Needs key columns, without them a changed row is simply a new row."}
          </span>
        </span>
      </label>

      <div className="space-y-1 rounded-md border border-border bg-card/55 p-2.5 text-[10px] leading-snug text-muted-foreground">
        <p>
          The first run reads everything, and so does the next one after you change the key columns or the data this step is connected to. Rows that were removed are not passed on. Because a
          successful run moves the position forward, running the same pipeline again straight away finds nothing new. That includes a parameter sweep.
        </p>
        <button
          type="button"
          className="rounded-md border border-border px-2 py-1 text-xs text-foreground hover:bg-muted/50"
          onClick={() => update({ ...config, restartToken: (config.restartToken ?? 0) + 1 })}
        >
          Read everything again on the next run
        </button>
        {(config.restartToken ?? 0) > 0 && <span className="ml-2">Requested {config.restartToken} time{config.restartToken === 1 ? "" : "s"}, it takes effect on the next run.</span>}
      </div>

      <OutputDatasetSection
        value={config.output}
        onChange={(output) => update({ ...config, output })}
        excludeDatasetIds={upstreamDatasetId ? [upstreamDatasetId] : []}
        defaultNameHint="<dataset> (new rows)"
      />
    </>
  );
}
