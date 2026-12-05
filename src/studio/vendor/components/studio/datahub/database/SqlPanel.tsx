"use client";

// The SQL panel of a database connection: a query in the database's own SQL with :named parameters (a box appears for each) and, optionally, session statements run first (a time zone, a search path); the rows come back as a table
// that can be kept as a dataset. The server decides what may be run (one read statement, in a read-only transaction where the database has one, with a time limit and a row cap); a refusal is shown as the sentence it is.
import { useMemo, useState } from "react";
import { NATIVE_ENGINES, parameterNames, type NativeEngine } from "@/lib/database/nativeSql";
import { foldToDatabase, tableReference, type DatabaseFold } from "@/lib/database/foldToDatabase";
import { listRecipesForProject, type TransformRecipeRecord } from "@/lib/dataHub/transform/recipeStore";
import { getActiveProjectId } from "@/lib/project-store";
import type { ColumnMeta, DatabaseConnectionPublic, TableRef } from "@/lib/database/types";
import { cn } from "@/lib/utils";
import { Callout, FieldLabel, HubButton, Spacer, hubInputClass, hubSelectClass } from "../ui/hub";

export interface SqlRequestBody {
  sql: string;
  params?: Record<string, string>;
  initSql?: string[];
  limit?: number;
}
export interface SqlResponse {
  headers: string[];
  rows: (string | number)[][];
  truncated: boolean;
  elapsedMs: number;
  limit: number;
  sent: string;
}

const SESSION_ENGINES = new Set<string>(["postgres", "redshift", "mysql"]);
const EXAMPLE: Record<string, string> = { postgres: "select * from orders\nwhere region = :region\nlimit 100", mysql: "select * from orders\nwhere region = :region\nlimit 100", sqlite: "select * from sqlite_master" };

export function SqlPanel({ connection, table, columns, onRun, onSaveAsDataset, onOpenDataset }: { connection: DatabaseConnectionPublic; table?: TableRef | null; columns?: ColumnMeta[] | null; onRun: (body: SqlRequestBody) => Promise<SqlResponse>; onSaveAsDataset: (name: string, headers: string[], rows: (string | number)[][]) => Promise<string | null>; onOpenDataset: (datasetId: string) => void }) {
  // A SQLite file (DLWAY Desktop only) is read by the desktop; its SQL quotes the way Postgres's does. Recipes are not
  // written for it: the recipe SQL uses functions SQLite does not have (LEFT, RIGHT, POSITION).
  const sqlite = connection.engine === "sqlite";
  const supported = sqlite || (NATIVE_ENGINES as readonly string[]).includes(connection.engine);
  const engine = (sqlite ? "postgres" : connection.engine) as NativeEngine;
  const [sql, setSql] = useState(EXAMPLE[connection.engine] ?? "select 1");
  const [init, setInit] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [limit, setLimit] = useState(1000);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SqlResponse | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const names = useMemo(() => (supported ? parameterNames(sql, engine) : []), [sql, engine, supported]);
  // The SQL of a saved recipe on the table picked in the list: the steps the database reads the same way as the browser, one query, step by step.
  const [recipes, setRecipes] = useState<TransformRecipeRecord[] | null>(null);
  const [recipeId, setRecipeId] = useState("");
  const [fold, setFold] = useState<DatabaseFold | null>(null);
  const openRecipes = () => {
    const projectId = getActiveProjectId();
    if (!projectId) return setRecipes([]);
    void listRecipesForProject(projectId).then((all) => {
      const seen = new Set<string>();
      setRecipes(all.sort((a, b) => b.createdAt - a.createdAt).filter((r) => r.pipeline.steps.length > 0 && !seen.has(r.hash) && seen.add(r.hash)));
    }).catch(() => setRecipes([]));
  };

  if (!supported) return <div className="p-6 text-sm text-muted-foreground">SQL cannot be run on {connection.engine} connections.</div>;

  const run = async () => {
    setBusy(true);
    setProblem(null);
    setSaved(null);
    try {
      const initSql = init.split("\n").map((s) => s.trim()).filter(Boolean);
      setResult(await onRun({ sql, params: Object.fromEntries(names.map((n) => [n, values[n] ?? ""])), ...(initSql.length > 0 ? { initSql } : {}), limit }));
    } catch (err) {
      setResult(null);
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="sql-panel">
      <div className="flex flex-col gap-2 border-b border-border p-3">
        <textarea
          value={sql}
          onChange={(e) => setSql(e.target.value)}
          onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === "Enter" && !busy && void run()}
          rows={6}
          spellCheck={false}
          aria-label="SQL"
          className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs outline-none focus:border-primary/60"
        />
        {names.length > 0 && (
          <div className="flex flex-wrap items-end gap-3">
            {names.map((n) => (
              <label key={n} className="flex flex-col gap-1">
                <FieldLabel>:{n}</FieldLabel>
                <input value={values[n] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [n]: e.target.value }))} className={cn(hubInputClass, "w-36 bg-background py-1 text-xs")} />
              </label>
            ))}
          </div>
        )}
        {SESSION_ENGINES.has(connection.engine) ? (
          <details>
            <summary className="cursor-pointer text-[11.5px] text-muted-foreground">Session SQL: settings run first, one per line (SET TIME ZONE &apos;UTC&apos;, SET search_path TO sales)</summary>
            <textarea value={init} onChange={(e) => setInit(e.target.value)} rows={2} spellCheck={false} aria-label="Session SQL" className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs outline-none focus:border-primary/60" />
          </details>
        ) : (
          <span className="text-[11px] text-muted-foreground">{connection.engine} runs each query on its own: put any settings in the query.</span>
        )}
        {!sqlite && (
          <details onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && recipes === null && openRecipes()}>
            <summary className="cursor-pointer text-[11.5px] text-muted-foreground">Write the SQL from a recipe: the steps run in the database</summary>
            <div className="mt-1.5 flex flex-col gap-1.5 rounded-lg border border-border p-2.5 text-[11.5px]">
              {!table || !columns?.length ? (
                <span className="text-muted-foreground">Pick a table in the list first; its columns are needed to write the SQL.</span>
              ) : recipes === null ? (
                <span className="text-muted-foreground">Loading…</span>
              ) : recipes.length === 0 ? (
                <span className="text-muted-foreground">No recipes yet. Build one in the Transform window and choose Save as template.</span>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <select aria-label="Recipe" value={recipeId} onChange={(e) => { setRecipeId(e.target.value); setFold(null); }} className={cn(hubSelectClass, "py-0.5 text-[11.5px]")}>
                      <option value="">Pick a recipe…</option>
                      {recipes.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.pipeline.name} ({r.pipeline.steps.length} steps)
                        </option>
                      ))}
                    </select>
                    <HubButton
                      variant="outline"
                      size="sm"
                      disabled={!recipeId}
                      onClick={() => {
                        const record = recipes.find((r) => r.id === recipeId);
                        if (record) setFold(foldToDatabase(record.pipeline.steps, tableReference(table, engine), columns.map((c) => ({ name: c.name, type: c.type })), engine));
                      }}
                    >
                      Show the SQL
                    </HubButton>
                  </div>
                  {fold && (
                    <div className="flex flex-col gap-1.5" data-testid="fold-result">
                      <span>
                        {fold.foldedCount} step{fold.foldedCount === 1 ? "" : "s"} run in the database
                        {fold.blockedReason ? `; the rest run in the browser, because ${fold.blockedReason}` : ""}.
                      </span>
                      {fold.sql ? (
                        <>
                          {fold.steps.map((s, i) => (
                            <details key={s.stepId}>
                              <summary className="cursor-pointer text-muted-foreground">Step {i + 1}: the query so far</summary>
                              <pre className="whitespace-pre-wrap font-mono text-[11px]">{s.sql}</pre>
                            </details>
                          ))}
                          {fold.notes.map((n) => (
                            <span key={n} className="text-muted-foreground">
                              {n}
                            </span>
                          ))}
                          <HubButton variant="solid" size="sm" className="self-start" onClick={() => setSql(fold.sql!)}>
                            Put it in the editor
                          </HubButton>
                        </>
                      ) : null}
                    </div>
                  )}
                </>
              )}
            </div>
          </details>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <HubButton variant="gradient" size="sm" busy={busy} disabled={busy || sql.trim() === ""} onClick={() => void run()}>
            Run (Ctrl+Enter)
          </HubButton>
          <label className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
            up to
            <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} className={cn(hubSelectClass, "py-0.5 text-[11.5px]")}>
              {[100, 1000, 10000, 50000].map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString()} rows
                </option>
              ))}
            </select>
          </label>
          <span className="text-[11px] text-muted-foreground">Reads only, in a read-only transaction where the database has one.</span>
        </div>
        {problem && <Callout tone="danger">{problem}</Callout>}
      </div>
      {result && (
        <>
          <div className="flex flex-wrap items-center gap-2.5 border-b border-border px-4 py-2 text-[11.5px]">
            <span className="font-mono text-muted-foreground">
              {result.rows.length.toLocaleString()} rows · {result.headers.length} columns · {result.elapsedMs} ms
            </span>
            {result.truncated && <span className="text-hub-warn">There are more rows; only the first {result.limit.toLocaleString()} are shown.</span>}
            <Spacer />
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="dataset name" className={cn(hubInputClass, "w-40 bg-background py-0.5 text-xs")} aria-label="Dataset name" />
            {saved ? (
              <HubButton variant="solid" size="sm" onClick={() => onOpenDataset(saved)}>
                Open dataset →
              </HubButton>
            ) : (
              <HubButton variant="outline" size="sm" onClick={() => void onSaveAsDataset(name.trim() || "query result", result.headers, result.rows).then((id) => id && setSaved(id))}>
                Keep as a dataset
              </HubButton>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full border-collapse font-mono text-[11px]">
              <thead className="sticky top-0 z-10 bg-popover">
                <tr>
                  {result.headers.map((h) => (
                    <th key={h} className="whitespace-nowrap border-b border-border px-3 py-1.5 text-left font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.slice(0, 200).map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c} className="whitespace-nowrap border-b border-border/40 px-3 py-1">
                        {String(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {result.rows.length > 200 && <p className="px-4 py-2 text-[11px] text-muted-foreground">The first 200 rows are shown here; the dataset keeps all {result.rows.length.toLocaleString()}.</p>}
            <details className="px-4 py-2">
              <summary className="cursor-pointer text-[11px] text-muted-foreground">The SQL that was sent</summary>
              <pre className="mt-1 whitespace-pre-wrap font-mono text-[11px]">{result.sent}</pre>
            </details>
          </div>
        </>
      )}
    </div>
  );
}
