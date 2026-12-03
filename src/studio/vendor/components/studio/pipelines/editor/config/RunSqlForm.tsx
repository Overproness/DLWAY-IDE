"use client";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { RunSqlAdapterConfig } from "@/lib/pipelines/adapters/runSqlAdapter";
import { DEFAULT_SQL_ROWS, MAX_SQL_ROWS, SQL_TABLES, sqlProblem } from "@/lib/pipelines/data/sqlStep";
import { OutputDatasetSection } from "./OutputDatasetSection";

const FIELD = "text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";

export function RunSqlForm({ config, upstreamDatasetId, update }: { config: RunSqlAdapterConfig; upstreamDatasetId: string | undefined; update: (config: RunSqlAdapterConfig) => void }) {
  const id = useId();
  const problem = config.sql.trim() ? sqlProblem(config.sql) : null;

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Runs one SQL query over the datasets connected to this step and publishes the result as the next version of a dataset, a view you can schedule. The query is saved in the pipeline, so each revision records exactly which SQL ran.
      </p>

      <div className="space-y-1">
        <Label htmlFor={`${id}-sql`} className={FIELD}>
          Query
        </Label>
        <textarea
          id={`${id}-sql`}
          value={config.sql}
          onChange={(e) => update({ ...config, sql: e.target.value })}
          spellCheck={false}
          rows={9}
          className="w-full rounded-md border border-input bg-transparent p-2 font-mono text-xs leading-snug"
          placeholder={"select region, sum(revenue) as total\nfrom data\ngroup by region"}
        />
        {problem && <p className="text-[11px] text-destructive">{problem}</p>}
        <p className="text-[10px] text-muted-foreground">
          The connected datasets are the tables <code>{SQL_TABLES[0]}</code> (the first input, required), <code>{SQL_TABLES[1]}</code> and <code>{SQL_TABLES[2]}</code> (optional, connect a dataset to use them, for a join). It runs in your browser with DuckDB&rsquo;s
          SQL. One read-only query only: no creating, changing or deleting, and no reading files or addresses. A query that uses <code>random()</code> or <code>now()</code> gives a different table each run.
        </p>
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${id}-rows`} className={FIELD}>
          Most rows
        </Label>
        <Input
          id={`${id}-rows`}
          type="number"
          min={1}
          max={MAX_SQL_ROWS}
          value={config.maxRows ?? DEFAULT_SQL_ROWS}
          onChange={(e) => {
            const n = Math.floor(Number(e.target.value));
            update({ ...config, maxRows: Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_SQL_ROWS) : undefined });
          }}
          className="h-8 text-xs"
        />
        <p className="text-[10px] text-muted-foreground">
          <label className="mb-1 flex items-center gap-1.5">
            <input type="checkbox" checked={!!config.allowEmpty} onChange={(e) => update({ ...config, allowEmpty: e.target.checked || undefined })} /> Keep a result with no rows
          </label>
          A result with more rows fails the step instead of publishing part of it, and so does one with no rows (unless kept). The rows stay inside the engine and are saved as a Parquet file, so a result can be far larger than a table the other steps hold in memory, up to {MAX_SQL_ROWS.toLocaleString()}, but very large
          ones depend on how much memory the browser gives the page.
        </p>
      </div>

      <OutputDatasetSection value={config.output} onChange={(output) => update({ ...config, output })} excludeDatasetIds={upstreamDatasetId ? [upstreamDatasetId] : []} defaultNameHint="<dataset> (query)" />
    </>
  );
}
